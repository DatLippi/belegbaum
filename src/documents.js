'use strict';

const db = require('./db');
const { calculateTotals, nextNumber, token, round, emptyToNull, assertPeriodOpen, isDepositDeduction, log, businessToday } = require('./utils');
const archive = require('./archive');
const push = require('./push');
const { fillProductDefaults } = require('./pricing');
const { clientWithoutSecrets } = require('./redact');
const { translator } = require('./i18n');
const { MAX_SIGNER_NAME, MAX_SIGNATURE_LENGTH } = require('./signature');

const { httpError } = require('./errorHandler');
/** Marker für einen veralteten Stand (`expectedVersion`); die Route macht daraus 409 mit dem aktuellen Beleg. */
const staleVersion = () => Object.assign(new Error('Der Datensatz wurde inzwischen geändert.'), { status: 409, stale: true });

async function loadItems(q, table, fk, id) {
  return q.all(`SELECT * FROM ${table} WHERE ${fk} = ? ORDER BY sort_order, id`, id);
}

async function saveItems(q, table, fk, docId, items) {
  await q.run(`DELETE FROM ${table} WHERE ${fk} = ?`, docId);
  // Nur Rechnungspositionen kennen Anzahlungs-Abzugszeilen (`deposit_invoice_id`)
  const withDeposit = table === 'invoice_items';
  let order = 0;
  for (const it of items || []) {
    const values = [
      docId,
      it.product_id || null,
      it.description || '',
      Number(it.quantity) || 0,
      Number(it.unit_price) || 0,
      Number(it.tax_rate) || 0,
      Number(it.discount) || 0,
      Number(it.line_total) || 0,
      order++,
    ];
    if (withDeposit) values.push(it.deposit_invoice_id || null);
    await q.run(
      `INSERT INTO ${table} (${fk}, product_id, description, quantity, unit_price, tax_rate, discount, line_total, sort_order${
        withDeposit ? ', deposit_invoice_id' : ''
      }) VALUES (?,?,?,?,?,?,?,?,?${withDeposit ? ',?' : ''})`,
      values
    );
  }
}

/** Rechnung mit Positionen + Restbetrag laden. */
async function getInvoice(companyId, id, q = db) {
  const inv = await q.get('SELECT * FROM invoices WHERE id = ? AND company_id = ?', id, companyId);
  if (!inv) return null;
  inv.items = await loadItems(q, 'invoice_items', 'invoice_id', id);
  // Kunde nur aus derselben Firma laden (Mandantentrennung, auch bei Altdaten)
  inv.client = clientWithoutSecrets(await q.get('SELECT * FROM clients WHERE id = ? AND company_id = ?', inv.client_id, companyId)) || null;
  inv.balance = round(inv.total - inv.amount_paid);
  await attachDepositInfo(companyId, inv, q);
  return inv;
}

/**
 * Anzahlungs-Verweise lesbar machen: Nummer der Schlussrechnung bzw. des Angebots einer
 * Anzahlungsrechnung und die in einer Schlussrechnung angerechneten Anzahlungen.
 */
async function attachDepositInfo(companyId, inv, q = db) {
  if (inv.is_deposit) {
    const quote = inv.deposit_quote_id
      ? await q.get('SELECT number FROM quotes WHERE id=? AND company_id=?', inv.deposit_quote_id, companyId)
      : null;
    inv.deposit_quote_number = quote ? quote.number : null;
    const final = inv.deposit_applied_to
      ? await q.get('SELECT number FROM invoices WHERE id=? AND company_id=?', inv.deposit_applied_to, companyId)
      : null;
    inv.deposit_applied_to_number = final ? final.number : null;
  }
  inv.applied_deposits = (inv.items || []).some(isDepositDeduction)
    ? await q.all(
        `SELECT id, number, invoice_date, subtotal, discount_total, tax_total, total, status
           FROM invoices WHERE deposit_applied_to=? AND company_id=? ORDER BY invoice_date, id`,
        inv.id,
        companyId
      )
    : [];
  return inv;
}

/** Gutschrift: Nummer und Datum der gutgeschriebenen Rechnung (`credit_for`, für den Verweis in der E-Rechnung). */
async function attachCreditFor(companyId, inv, q = db) {
  if (inv && inv.invoice_type === 'credit' && inv.credit_for_invoice_id && !inv.credit_for) {
    inv.credit_for = (await q.get('SELECT number, invoice_date FROM invoices WHERE id=? AND company_id=?', inv.credit_for_invoice_id, companyId)) || null;
  }
  return inv;
}

/** Rechnung mit allem, was E-Rechnung und ZUGFeRD-PDF brauchen (Positionen, Kunde, Anzahlungen, Ursprungsrechnung). */
async function getInvoiceForEinvoice(companyId, id, q = db) {
  return attachCreditFor(companyId, await getInvoice(companyId, id, q), q);
}

async function getQuote(companyId, id, q = db) {
  const quote = await q.get('SELECT * FROM quotes WHERE id = ? AND company_id = ?', id, companyId);
  if (!quote) return null;
  quote.items = await loadItems(q, 'quote_items', 'quote_id', id);
  quote.client = clientWithoutSecrets(await q.get('SELECT * FROM clients WHERE id = ? AND company_id = ?', quote.client_id, companyId)) || null;
  return quote;
}

const ZERO_TAX_MODES = ['reverse_charge', 'intra_eu', 'export'];

/** Bestandsänderung durch Belegpositionen (direction -1 = Verbrauch, +1 = Rückgabe). */
async function stockMove(q, items, direction, companyId) {
  for (const it of items || []) {
    if (!it.product_id) continue;
    // Nur Produkte der eigenen Firma (Defense-in-Depth zusätzlich zu assertOwned in den Routen)
    const p = await q.get('SELECT id, track_stock FROM products WHERE id = ? AND company_id = ?', it.product_id, companyId);
    if (!p || !p.track_stock) continue;
    await q.run(
      'UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ? AND company_id = ?',
      direction * (Number(it.quantity) || 0),
      it.product_id,
      companyId
    );
  }
}

async function resolveTaxMode(t, company, data) {
  const client = data.client_id ? await t.get('SELECT tax_mode FROM clients WHERE id = ? AND company_id = ?', data.client_id, company.id) : null;
  return data.tax_mode || (client && client.tax_mode) || company.default_tax_mode || 'standard';
}

function applyTaxMode(items, taxMode) {
  if (!ZERO_TAX_MODES.includes(taxMode)) return items;
  return (items || []).map((it) => ({ ...it, tax_rate: 0 }));
}

/**
 * Positionen aus einer Anfrage übernehmen: Anzahlungs-Abzugszeilen (`deposit_invoice_id`)
 * dürfen nur serverseitig entstehen (Anrechnung), nie aus einem Request-Body.
 */
const stripDepositLines = (items) =>
  (items || []).filter((it) => !isDepositDeduction(it)).map((it) => ({ ...it, deposit_invoice_id: null }));

/**
 * Rechnung innerhalb einer Transaktion anlegen.
 * `opts.depositQuoteId` markiert sie als Anzahlungsrechnung zu diesem Angebot,
 * `opts.keepDepositLines` übernimmt Abzugszeilen (nur für serverseitig erzeugte Positionen).
 */
const badInput = (message) => Object.assign(new Error(message), { status: 400 });
const finiteOrMissing = (v) => v === undefined || v === null || v === '' || Number.isFinite(Number(v));
const inRange = (v, min, max) => v === undefined || v === null || v === '' || (Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max);

/**
 * Wertebereiche eines Belegs (Rechnung/Angebot) vor dem Speichern: Zahlen endlich, Prozentsätze 0–100, Belegrabatt nicht
 * negativ, Wechselkurs > 0. Negative Mengen/Preise bleiben erlaubt (Korrekturzeilen).
 */
function assertDocumentInput(data) {
  if (Array.isArray(data.items) && data.items.length > 1000) throw badInput('Höchstens 1000 Positionen je Beleg');
  for (const it of Array.isArray(data.items) ? data.items : []) {
    if (!it || typeof it !== 'object') throw badInput('Ungültige Position');
    if (!finiteOrMissing(it.quantity) || !finiteOrMissing(it.unit_price)) throw badInput('Menge und Preis müssen Zahlen sein.');
    if (!inRange(it.discount, 0, 100)) throw badInput('Der Positionsrabatt muss zwischen 0 und 100 % liegen.');
    if (!inRange(it.tax_rate, 0, 100)) throw badInput('Ungültiger Steuersatz');
  }
  if (data.is_amount_discount ? !inRange(data.discount, 0, Number.MAX_SAFE_INTEGER) : !inRange(data.discount, 0, 100)) {
    throw badInput('Ungültiger Belegrabatt');
  }
  if (data.currency !== undefined && data.currency !== null && data.currency !== '' && !/^[A-Za-z]{3}$/.test(String(data.currency))) {
    throw badInput('Ungültige Währung');
  }
  if (data.exchange_rate !== undefined && data.exchange_rate !== null && data.exchange_rate !== '' && !(Number(data.exchange_rate) > 0 && Number.isFinite(Number(data.exchange_rate)))) {
    throw badInput('Der Wechselkurs muss größer als 0 sein.');
  }
}

async function createInvoiceTx(t, company, data, opts = {}) {
  assertDocumentInput(data);
  const type = data.invoice_type || 'invoice';
  const kind = type === 'credit' ? 'credit' : type === 'proforma' ? 'proforma' : 'invoice';
  const taxMode = await resolveTaxMode(t, company, data);
  const items = await fillProductDefaults(t, company.id, data.client_id, opts.keepDepositLines ? data.items : stripDepositLines(data.items));
  const calc = calculateTotals(applyTaxMode(items, taxMode), data.discount, data.is_amount_discount);
  const number =
    data.number && data.number.trim() ? data.number.trim() : await nextNumber(company, kind, t);
  const info = await t.run(
    `INSERT INTO invoices (company_id, client_id, number, po_number, invoice_date, due_date, status,
      notes, terms, footer, discount, is_amount_discount, subtotal, discount_total, tax_total, total,
      amount_paid, balance, public_token, invoice_type, currency, exchange_rate, custom, credit_for_invoice_id, tax_mode,
      is_deposit, deposit_quote_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    company.id,
    data.client_id,
    number,
    data.po_number || '',
    data.invoice_date || businessToday(),
    emptyToNull(data.due_date),
    data.status || 'draft',
    data.notes || '',
    data.terms || company.invoice_terms || '',
    data.footer || company.invoice_footer || '',
    Number(data.discount) || 0,
    !!data.is_amount_discount,
    calc.subtotal,
    calc.discount_total,
    calc.tax_total,
    calc.total,
    0,
    calc.total,
    token(),
    type,
    data.currency || company.currency || 'EUR',
    Number(data.exchange_rate) || 1,
    JSON.stringify(data.custom || {}),
    data.credit_for_invoice_id || null,
    taxMode,
    !!opts.depositQuoteId,
    opts.depositQuoteId || null
  );
  await saveItems(t, 'invoice_items', 'invoice_id', info.lastInsertRowid, calc.items);
  if (kind === 'invoice') await stockMove(t, calc.items, -1, company.id);
  else if (kind === 'credit') await stockMove(t, calc.items, 1, company.id);
  return getInvoice(company.id, info.lastInsertRowid, t);
}

async function createInvoice(company, data, opts = {}) {
  assertPeriodOpen(company, data.invoice_date);
  return db.tx((t) => createInvoiceTx(t, company, data, opts));
}

/** Wirft 409, wenn die Rechnung eine bereits angerechnete Anzahlungsrechnung ist. */
async function assertDepositNotApplied(companyId, inv, q = db) {
  if (!inv || !inv.is_deposit || !inv.deposit_applied_to) return;
  const final = await q.get('SELECT number FROM invoices WHERE id=? AND company_id=?', inv.deposit_applied_to, companyId);
  throw httpError(
    409,
    `Die Anzahlungsrechnung ${inv.number} ist in der Schlussrechnung ${final ? final.number : '#' + inv.deposit_applied_to} ` +
      'angerechnet und kann nicht mehr geändert, storniert oder gelöscht werden.'
  );
}

/**
 * Rechnung ändern. Mit `expectedVersion` (der `updated_at`-Stand, den der Aufrufer geändert hat) prüft die Änderung unter der
 * Zeilensperre, ob der Stand noch stimmt; sonst wirft sie einen Fehler mit `stale: true` (die Route macht daraus 409).
 */
async function updateInvoice(company, id, data, { expectedVersion = null } = {}) {
  assertDocumentInput(data);
  return db.tx(async (t) => {
    // Zeile sperren: gleichzeitiges Anrechnen/Freigeben von Anzahlungen sieht sonst einen veralteten Stand
    const existing = await t.get('SELECT * FROM invoices WHERE id = ? AND company_id = ? FOR UPDATE', id, company.id);
    if (!existing) return null;
    if (expectedVersion && String(existing.updated_at) !== expectedVersion) throw staleVersion();
    assertPeriodOpen(company, existing.invoice_date);
    assertPeriodOpen(company, data.invoice_date);
    await assertDepositNotApplied(company.id, existing, t);
    // Die Nummer einer ausgestellten Rechnung ist festgeschrieben (GoBD: lückenlos, eindeutig)
    if (existing.status !== 'draft' && data.number && String(data.number).trim() !== existing.number) {
      throw badInput('Die Nummer einer ausgestellten Rechnung kann nicht geändert werden.');
    }
    const oldItems = await loadItems(t, 'invoice_items', 'invoice_id', id);
    const taxMode = data.tax_mode || existing.tax_mode || (await resolveTaxMode(t, company, data));
    // Anzahlungsabzüge bleiben erhalten und werden nur serverseitig geführt (nicht aus dem Body)
    const deductions = oldItems.filter(isDepositDeduction);
    if (
      deductions.length &&
      ((data.client_id && Number(data.client_id) !== Number(existing.client_id)) || (data.currency && data.currency !== existing.currency))
    ) {
      throw httpError(400, 'Kunde und Währung einer Schlussrechnung mit angerechneten Anzahlungen können nicht geändert werden.');
    }
    const items = (await fillProductDefaults(t, company.id, data.client_id || existing.client_id, stripDepositLines(data.items))).concat(deductions);
    const calc = calculateTotals(applyTaxMode(items, taxMode), data.discount, data.is_amount_discount);
    // Bestand der alten Positionen zurückbuchen
    if (existing.invoice_type === 'invoice') await stockMove(t, oldItems, 1, company.id);
    else if (existing.invoice_type === 'credit') await stockMove(t, oldItems, -1, company.id);
    // Neuer Empfänger → neuer öffentlicher Link: Wer den alten Link hat, sieht den Beleg des neuen Kunden nicht
    if (data.client_id && Number(data.client_id) !== Number(existing.client_id)) {
      await t.run('UPDATE invoices SET public_token=? WHERE id=? AND company_id=?', token(), existing.id, company.id);
    }
    await t.run(
      `UPDATE invoices SET client_id=?, number=?, po_number=?, invoice_date=?, due_date=?, status=?,
        notes=?, terms=?, footer=?, discount=?, is_amount_discount=?, subtotal=?, discount_total=?,
        tax_total=?, total=?, balance=?, currency=?, exchange_rate=?, custom=?, tax_mode=?, updated_at=now()
        WHERE id=? AND company_id=?`,
      data.client_id ?? existing.client_id,
      data.number || existing.number,
      data.po_number ?? existing.po_number,
      data.invoice_date || existing.invoice_date,
      emptyToNull(data.due_date ?? existing.due_date),
      data.status || existing.status,
      data.notes ?? existing.notes,
      data.terms ?? existing.terms,
      data.footer ?? existing.footer,
      Number(data.discount) || 0,
      !!data.is_amount_discount,
      calc.subtotal,
      calc.discount_total,
      calc.tax_total,
      calc.total,
      round(calc.total - existing.amount_paid),
      data.currency || existing.currency || company.currency || 'EUR',
      Number(data.exchange_rate) || existing.exchange_rate || 1,
      JSON.stringify(data.custom || existing.custom || {}),
      taxMode,
      id,
      company.id
    );
    await saveItems(t, 'invoice_items', 'invoice_id', id, calc.items);
    if (existing.invoice_type === 'invoice') await stockMove(t, calc.items, -1, company.id);
    else if (existing.invoice_type === 'credit') await stockMove(t, calc.items, 1, company.id);
    // Status aus Zahlungen/Fälligkeit neu ableiten (z.B. paid/partial erhalten)
    await recalcInvoicePayment(id, t);
    return getInvoice(company.id, id, t);
  });
}

async function recalcInvoicePayment(invoiceId, q = db) {
  const inv = await q.get('SELECT * FROM invoices WHERE id = ?', invoiceId);
  if (!inv) return;
  // Nur Zahlungen derselben Firma zählen – fremde Buchungen dürfen den Stand nie verändern
  const paid = (await q.get('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE invoice_id = ? AND company_id = ?', invoiceId, inv.company_id)).s;
  const balance = round(inv.total - paid);
  let status = inv.status;
  // Stornierte Rechnungen behalten ihren Status (eine spätere Zahlung „reaktiviert“ sie nicht)
  if (status === 'cancelled') {
    await q.run(`UPDATE invoices SET amount_paid=?, balance=?, updated_at=now() WHERE id=?`, round(paid), balance, invoiceId);
    return;
  }
  if (paid >= inv.total - 0.005 && inv.total > 0) {
    status = 'paid';
    await q.run(`UPDATE invoices SET paid_at = COALESCE(paid_at, now()) WHERE id = ?`, invoiceId);
  } else if (paid > 0) {
    status = 'partial';
  } else if (status === 'paid' || status === 'partial') {
    status = inv.due_date && String(inv.due_date).slice(0, 10) < businessToday() ? 'overdue' : 'sent';
  }
  await q.run(`UPDATE invoices SET amount_paid=?, balance=?, status=?, updated_at=now() WHERE id=?`, round(paid), balance, status, invoiceId);
}

/**
 * Bucht eine Zahlung auf eine Rechnung (Nummer aus dem Nummernkreis, Zahlung anlegen,
 * Rechnungsstand neu berechnen). Muss in einer Transaktion `t` laufen; die Periodensperre
 * prüft der Aufrufer vorher. Gemeinsam genutzt von der Zahlungsroute und vom CSV-Import.
 */
async function insertPayment(company, t, { client_id, invoice_id, date, amount, method, transaction_reference, notes }) {
  const number = await nextNumber(company, 'payment', t);
  const info = await t.run(
    `INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method, transaction_reference, notes)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    company.id,
    client_id,
    invoice_id,
    number,
    date,
    amount,
    method,
    transaction_reference || '',
    notes || ''
  );
  await recalcInvoicePayment(invoice_id, t);
  return { id: info.lastInsertRowid, number };
}

async function createQuote(company, data) {
  assertDocumentInput(data);
  assertPeriodOpen(company, data.quote_date);
  return db.tx(async (t) => {
    const taxMode = await resolveTaxMode(t, company, data);
    const items = applyTaxMode(await fillProductDefaults(t, company.id, data.client_id, data.items), taxMode);
    const calc = calculateTotals(items, data.discount, data.is_amount_discount);
    const number = data.number && data.number.trim() ? data.number.trim() : await nextNumber(company, 'quote', t);
    const info = await t.run(
      `INSERT INTO quotes (company_id, client_id, number, po_number, quote_date, valid_until, status,
        notes, terms, footer, discount, is_amount_discount, subtotal, discount_total, tax_total, total, public_token, currency, tax_mode)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      company.id,
      data.client_id,
      number,
      data.po_number || '',
      data.quote_date || businessToday(),
      emptyToNull(data.valid_until),
      data.status || 'draft',
      data.notes || '',
      data.terms || company.invoice_terms || '',
      data.footer || company.invoice_footer || '',
      Number(data.discount) || 0,
      !!data.is_amount_discount,
      calc.subtotal,
      calc.discount_total,
      calc.tax_total,
      calc.total,
      token(),
      data.currency || company.currency || 'EUR',
      taxMode
    );
    await saveItems(t, 'quote_items', 'quote_id', info.lastInsertRowid, calc.items);
    return getQuote(company.id, info.lastInsertRowid, t);
  });
}

/** Angebot ändern; `expectedVersion` wie bei [updateInvoice]. */
async function updateQuote(company, id, data, { expectedVersion = null } = {}) {
  assertDocumentInput(data);
  assertPeriodOpen(company, data.quote_date);
  return db.tx(async (t) => {
    const existing = await t.get('SELECT * FROM quotes WHERE id = ? AND company_id = ? FOR UPDATE', id, company.id);
    if (!existing) return null;
    if (expectedVersion && String(existing.updated_at) !== expectedVersion) throw staleVersion();
    const clientId = data.client_id || existing.client_id;
    // Altbestand ohne eigenen Steuermodus (NULL) bekommt beim Speichern den des Kunden
    const taxMode = data.tax_mode || existing.tax_mode || (await resolveTaxMode(t, company, { ...data, client_id: clientId }));
    const items = applyTaxMode(await fillProductDefaults(t, company.id, clientId, data.items), taxMode);
    const calc = calculateTotals(items, data.discount, data.is_amount_discount);
    assertPeriodOpen(company, existing.quote_date);
    // Angenommene bzw. umgewandelte Angebote sind Vertragsgrundlage → nicht mehr änderbar
    if (existing.status === 'approved' || existing.status === 'converted' || existing.converted_invoice_id) {
      throw badInput('Angenommene oder umgewandelte Angebote können nicht mehr geändert werden.');
    }
    if (existing.status !== 'draft' && data.number && String(data.number).trim() !== existing.number) {
      throw badInput('Die Nummer eines versendeten Angebots kann nicht geändert werden.');
    }
    // Mit Anzahlungsrechnungen: Kunde, Währung und Steuermodus bleiben, und die Angebotssumme (netto) darf nicht
    // unter die schon abgerechneten Anzahlungen fallen (sonst negative Schlussrechnung)
    const deposits = (await listQuoteDeposits(company.id, id, t)).filter((d) => d.status !== 'cancelled');
    if (deposits.length) {
      const changed = (a, b) => b !== undefined && b !== null && b !== '' && String(a) !== String(b);
      if (changed(existing.client_id, data.client_id) || changed(existing.currency, data.currency) || changed(existing.tax_mode, data.tax_mode)) {
        throw badInput('Zum Angebot gibt es Anzahlungsrechnungen – Kunde, Währung und Steuermodus sind nicht mehr änderbar.');
      }
      const depositNet = deposits.reduce((sum, d) => sum + (Number(d.subtotal) - Number(d.discount_total)), 0);
      if (round(calc.subtotal - calc.discount_total) < round(depositNet) - 0.005) {
        throw badInput('Die Angebotssumme darf nicht unter die bereits abgerechneten Anzahlungen fallen.');
      }
    }
    // Neuer Empfänger → neuer öffentlicher Link: Wer den alten Link hat, sieht den Beleg des neuen Kunden nicht
    if (data.client_id && Number(data.client_id) !== Number(existing.client_id)) {
      await t.run('UPDATE quotes SET public_token=? WHERE id=? AND company_id=?', token(), existing.id, company.id);
    }
    await t.run(
      `UPDATE quotes SET client_id=?, number=?, po_number=?, quote_date=?, valid_until=?, status=?,
        notes=?, terms=?, footer=?, discount=?, is_amount_discount=?, subtotal=?, discount_total=?,
        tax_total=?, total=?, currency=?, tax_mode=?, updated_at=now() WHERE id=? AND company_id=?`,
      data.client_id ?? existing.client_id,
      data.number || existing.number,
      data.po_number ?? existing.po_number,
      data.quote_date || existing.quote_date,
      emptyToNull(data.valid_until ?? existing.valid_until),
      data.status || existing.status,
      data.notes ?? existing.notes,
      data.terms ?? existing.terms,
      data.footer ?? existing.footer,
      Number(data.discount) || 0,
      !!data.is_amount_discount,
      calc.subtotal,
      calc.discount_total,
      calc.tax_total,
      calc.total,
      data.currency || existing.currency || company.currency || 'EUR',
      taxMode,
      id,
      company.id
    );
    await saveItems(t, 'quote_items', 'quote_id', id, calc.items);
    return getQuote(company.id, id, t);
  });
}

/* ------------------------------------------------------------------ *
 * Anzahlungs-/Abschlagsrechnungen
 * ------------------------------------------------------------------ */

/** Nettobetrag eines Belegs nach Belegrabatt. */
const netOf = (doc) => round((Number(doc.subtotal) || 0) - (Number(doc.discount_total) || 0));

/** Zahl im Format der Firmensprache (für Positionstexte). */
function fmtNum(company, n, digits = 2) {
  const locale = company && company.locale === 'en' ? 'en-US' : 'de-DE';
  return Number(n).toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: digits });
}
function fmtDocDate(company, d) {
  const [y, m, day] = String(d || '').slice(0, 10).split('-');
  if (!y || !m || !day) return String(d || '');
  return company && company.locale === 'en' ? `${m}/${day}/${y}` : `${day}.${m}.${y}`;
}

/** Nicht stornierte Anzahlungsrechnungen eines Angebots (inkl. Entwürfe). */
async function listQuoteDeposits(companyId, quoteId, q = db) {
  return q.all(
    `SELECT d.id, d.number, d.invoice_date, d.status, d.subtotal, d.discount_total, d.tax_total, d.total,
            d.amount_paid, d.deposit_applied_to, f.number AS deposit_applied_to_number
       FROM invoices d LEFT JOIN invoices f ON f.id = d.deposit_applied_to AND f.company_id = d.company_id
      WHERE d.company_id=? AND d.deposit_quote_id=? AND d.is_deposit ORDER BY d.invoice_date, d.id`,
    companyId,
    quoteId
  );
}

/**
 * Legt eine Anzahlungsrechnung zu einem Angebot an: `{ percent }` oder `{ amount }` (netto).
 * Bei mehreren Steuersätzen entsteht je Satz eine anteilige Position. Das Angebot bleibt unverändert.
 */
async function createDepositInvoice(company, quoteId, body = {}) {
  const hasPercent = body.percent !== undefined && body.percent !== null && body.percent !== '';
  const hasAmount = body.amount !== undefined && body.amount !== null && body.amount !== '';
  if (hasPercent === hasAmount) throw httpError(400, 'Bitte genau eines angeben: Prozentsatz (percent) oder Nettobetrag (amount).');
  const value = Number(hasPercent ? body.percent : body.amount);
  if (!Number.isFinite(value) || value <= 0) throw httpError(400, 'Der Anzahlungswert muss größer als 0 sein.');
  if (hasPercent && value > 100) throw httpError(400, 'Der Prozentsatz darf höchstens 100 % betragen.');
  const invoiceDate = businessToday();
  assertPeriodOpen(company, invoiceDate);

  return db.tx(async (t) => {
    // Angebot sperren, damit parallele Anzahlungen die Obergrenze nicht gemeinsam überschreiten
    const quote = await t.get('SELECT * FROM quotes WHERE id=? AND company_id=? FOR UPDATE', quoteId, company.id);
    if (!quote) throw httpError(404, 'Angebot nicht gefunden');
    if (quote.status === 'converted' || quote.converted_invoice_id) {
      throw httpError(400, 'Das Angebot wurde bereits in eine Rechnung umgewandelt.');
    }
    const items = await loadItems(t, 'quote_items', 'quote_id', quote.id);
    const calc = calculateTotals(items, quote.discount, quote.is_amount_discount);
    const quoteNet = round(calc.subtotal - calc.discount_total);
    if (quoteNet <= 0) throw httpError(400, 'Das Angebot hat keinen positiven Nettobetrag.');

    const existing = (await listQuoteDeposits(company.id, quote.id, t)).filter((d) => d.status !== 'cancelled');
    const already = round(existing.reduce((sum, d) => sum + netOf(d), 0));
    const remaining = round(quoteNet - already);
    const net = hasPercent ? round((quoteNet * value) / 100) : round(value);
    if (net <= 0) throw httpError(400, 'Der Anzahlungsbetrag ist zu klein.');
    if (net > remaining + 0.005) {
      throw httpError(
        400,
        `Die Anzahlung (${fmtNum(company, net)}) übersteigt den offenen Angebotsbetrag abzüglich bestehender Anzahlungen (${fmtNum(company, Math.max(0, remaining))}).`
      );
    }

    // Anteile je Steuersatz; Rundungsrest auf den letzten Satz
    const groups = calc.tax_breakdown.filter((g) => g.net !== 0);
    const tr = translator(company.locale);
    const percent = hasPercent ? value : round((net / quoteNet) * 10000) / 100;
    const label = tr('deposit_line', { percent: fmtNum(company, percent), quote: quote.number });
    let rest = net;
    const lines = groups.map((g, i) => {
      const share = i === groups.length - 1 ? round(rest) : round((net * g.net) / quoteNet);
      rest = round(rest - share);
      return {
        description: groups.length > 1 ? label + tr('deposit_rate_suffix', { rate: fmtNum(company, g.rate, 3) }) : label,
        quantity: 1,
        unit_price: share,
        tax_rate: g.rate,
        discount: 0,
      };
    });

    return createInvoiceTx(
      t,
      company,
      {
        client_id: quote.client_id,
        po_number: quote.po_number,
        invoice_date: invoiceDate,
        status: 'draft',
        // Währung/Steuermodus des Angebots; Altbestand ohne Modus (NULL) → Modus des Kunden
        currency: quote.currency || company.currency || 'EUR',
        tax_mode: quote.tax_mode || undefined,
        notes: body.notes || '',
        terms: quote.terms,
        footer: quote.footer,
        items: lines,
      },
      { depositQuoteId: quote.id }
    );
  });
}

/** Abzugszeilen (negative Menge, positiver Preis – EN16931 BR-27) für eine Anzahlungsrechnung. */
async function depositDeductionLines(t, company, deposit) {
  const items = await loadItems(t, 'invoice_items', 'invoice_id', deposit.id);
  const calc = calculateTotals(items, deposit.discount, deposit.is_amount_discount);
  const groups = calc.tax_breakdown.filter((g) => g.net !== 0);
  const tr = translator(company.locale);
  const label = tr('deposit_deduction', { number: deposit.number, date: fmtDocDate(company, deposit.invoice_date) });
  return groups.map((g) => ({
    description: groups.length > 1 ? label + tr('deposit_rate_suffix', { rate: fmtNum(company, g.rate, 3) }) : label,
    quantity: g.net > 0 ? -1 : 1,
    unit_price: Math.abs(g.net),
    tax_rate: g.rate,
    discount: 0,
    deposit_invoice_id: deposit.id,
  }));
}

/** Prüft, ob eine (gesperrte) Anzahlungsrechnung angerechnet werden darf; liefert die Fehlermeldung oder null. */
function depositApplyError(deposit, final) {
  if (!deposit.is_deposit) return `${deposit.number} ist keine Anzahlungsrechnung.`;
  if (deposit.deposit_applied_to) return `Die Anzahlung ${deposit.number} wurde bereits angerechnet.`;
  if (deposit.status === 'draft') return `Die Anzahlung ${deposit.number} ist noch ein Entwurf und kann nicht angerechnet werden.`;
  if (deposit.status === 'cancelled') return `Die Anzahlung ${deposit.number} ist storniert.`;
  if (Number(deposit.client_id) !== Number(final.client_id)) return `Die Anzahlung ${deposit.number} gehört zu einem anderen Kunden.`;
  if ((deposit.currency || 'EUR') !== (final.currency || 'EUR')) return `Die Anzahlung ${deposit.number} hat eine andere Währung.`;
  return null;
}

/** Angebot in eine Rechnung umwandeln; offene, versendete Anzahlungen des Angebots werden angerechnet. */
async function convertQuoteToInvoice(company, quoteId) {
  const invoiceDate = businessToday();
  assertPeriodOpen(company, invoiceDate);
  return db.tx(async (t) => {
    const quote = await t.get('SELECT * FROM quotes WHERE id=? AND company_id=? FOR UPDATE', quoteId, company.id);
    if (!quote) return null;
    if (quote.converted_invoice_id) throw httpError(400, 'Angebot wurde bereits umgewandelt');
    const q = await getQuote(company.id, quoteId, t);
    const deposits = await t.all(
      `SELECT * FROM invoices WHERE company_id=? AND deposit_quote_id=? AND is_deposit
         AND deposit_applied_to IS NULL AND status NOT IN ('draft','cancelled') ORDER BY invoice_date, id FOR UPDATE`,
      company.id,
      quoteId
    );
    const currency = q.currency || company.currency || 'EUR';
    const draftInvoice = { client_id: q.client_id, currency };
    const applicable = deposits.filter((d) => !depositApplyError(d, draftInvoice));
    const deductions = [];
    for (const d of applicable) deductions.push(...(await depositDeductionLines(t, company, d)));
    const inv = await createInvoiceTx(
      t,
      company,
      {
        client_id: q.client_id,
        po_number: q.po_number,
        invoice_date: invoiceDate,
        due_date: '',
        status: 'draft',
        currency,
        tax_mode: q.tax_mode || undefined,
        notes: q.notes,
        terms: q.terms,
        footer: q.footer,
        discount: q.discount,
        is_amount_discount: q.is_amount_discount,
        items: q.items
          .map((it) => ({
            product_id: it.product_id,
            description: it.description,
            quantity: it.quantity,
            unit_price: it.unit_price,
            tax_rate: it.tax_rate,
            discount: it.discount,
          }))
          .concat(deductions),
      },
      { keepDepositLines: true }
    );
    for (const d of applicable) {
      await t.run('UPDATE invoices SET deposit_applied_to=?, updated_at=now() WHERE id=? AND company_id=?', inv.id, d.id, company.id);
    }
    await t.run(`UPDATE quotes SET status='converted', converted_invoice_id=? WHERE id=? AND company_id=?`, inv.id, quoteId, company.id);
    return getInvoice(company.id, inv.id, t);
  });
}

/**
 * Rechnet Anzahlungsrechnungen in einer bestehenden Entwurfs-Schlussrechnung an.
 * Liefert die aktualisierte Rechnung; Fehler (400/404/423) werden geworfen.
 */
async function applyDeposits(company, invoiceId, depositIds) {
  const ids = Array.isArray(depositIds)
    ? [...new Set(depositIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (!ids.length) throw httpError(400, 'Keine Anzahlungsrechnungen ausgewählt (deposit_ids).');
  return db.tx(async (t) => {
    const final = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', invoiceId, company.id);
    if (!final) throw httpError(404, 'Rechnung nicht gefunden');
    assertPeriodOpen(company, final.invoice_date);
    if (final.invoice_type !== 'invoice' || final.is_deposit) {
      throw httpError(400, 'Anzahlungen können nur in einer regulären Rechnung (Schlussrechnung) angerechnet werden.');
    }
    if (final.status !== 'draft') throw httpError(400, 'Anzahlungen können nur in einem Rechnungsentwurf angerechnet werden.');
    const deductions = [];
    for (const id of ids) {
      const d = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', id, company.id);
      if (!d) throw httpError(400, 'Anzahlungsrechnung nicht gefunden.');
      const err = depositApplyError(d, final);
      if (err) throw httpError(400, err);
      deductions.push(...(await depositDeductionLines(t, company, d)));
    }
    const items = (await loadItems(t, 'invoice_items', 'invoice_id', final.id)).concat(deductions);
    const calc = calculateTotals(applyTaxMode(items, final.tax_mode), final.discount, final.is_amount_discount);
    await t.run(
      `UPDATE invoices SET subtotal=?, discount_total=?, tax_total=?, total=?, balance=?, updated_at=now() WHERE id=? AND company_id=?`,
      calc.subtotal,
      calc.discount_total,
      calc.tax_total,
      calc.total,
      round(calc.total - (Number(final.amount_paid) || 0)),
      final.id,
      company.id
    );
    await saveItems(t, 'invoice_items', 'invoice_id', final.id, calc.items);
    for (const id of ids) {
      await t.run('UPDATE invoices SET deposit_applied_to=?, updated_at=now() WHERE id=? AND company_id=?', final.id, id, company.id);
    }
    await recalcInvoicePayment(final.id, t);
    return getInvoice(company.id, final.id, t);
  });
}

/**
 * Hebt die Anrechnung aller in einer Schlussrechnung angerechneten Anzahlungen auf
 * (z. B. beim Stornieren oder Löschen der Schlussrechnung). Liefert die IDs der Anzahlungen.
 */
async function releaseDeposits(companyId, finalId, q = db) {
  const rows = await q.all('SELECT id FROM invoices WHERE deposit_applied_to=? AND company_id=?', finalId, companyId);
  if (rows.length) {
    await q.run('UPDATE invoices SET deposit_applied_to=NULL, updated_at=now() WHERE deposit_applied_to=? AND company_id=?', finalId, companyId);
  }
  return rows.map((r) => r.id);
}

/**
 * Prüft einen Statuswechsel auf Anzahlungsregeln: Angerechnete Anzahlungen dürfen weder storniert
 * noch zurück in den Entwurf; eine stornierte Schlussrechnung mit Abzugszeilen bleibt storniert.
 */
async function assertDepositStatusChange(companyId, inv, status) {
  if (['cancelled', 'draft'].includes(status) && status !== inv.status) await assertDepositNotApplied(companyId, inv);
  if (inv.status === 'cancelled' && status !== 'cancelled') {
    const has = await db.get('SELECT 1 AS x FROM invoice_items WHERE invoice_id=? AND deposit_invoice_id IS NOT NULL LIMIT 1', inv.id);
    if (has) {
      throw httpError(
        409,
        'Eine stornierte Schlussrechnung mit Anzahlungsabzügen kann nicht reaktiviert werden – bitte eine neue Schlussrechnung erstellen.'
      );
    }
  }
}

/**
 * GoBD: Anzahlungsrechnungen, deren Anrechnung sich geändert hat, protokollieren und als neue
 * Archivversion ablegen (der Verweis `deposit_applied_to` ist Teil des Belegs).
 */
async function recordDepositChange(company, userId, depositIds, message) {
  for (const id of depositIds || []) {
    const dep = await getInvoice(company.id, id);
    if (!dep) continue;
    await log(company.id, userId, 'invoice', id, 'deposit', message(dep));
    await archive.archiveDocument(company, 'invoice', dep, userId).catch((e) => console.error('GoBD-Archivierung:', e.message));
  }
}

/** Anrechenbare Anzahlungen für eine Entwurfs-Schlussrechnung (gleicher Kunde und Währung). */
async function availableDeposits(companyId, inv) {
  if (!inv || inv.invoice_type !== 'invoice' || inv.is_deposit || inv.status !== 'draft') return [];
  return db.all(
    `SELECT d.id, d.number, d.invoice_date, d.status, d.subtotal, d.discount_total, d.tax_total, d.total,
            d.deposit_quote_id, q.number AS deposit_quote_number
       FROM invoices d LEFT JOIN quotes q ON q.id = d.deposit_quote_id AND q.company_id = d.company_id
      WHERE d.company_id=? AND d.is_deposit AND d.deposit_applied_to IS NULL AND d.id <> ?
        AND d.client_id=? AND d.currency=? AND d.status NOT IN ('draft','cancelled')
      ORDER BY d.invoice_date, d.id`,
    companyId,
    inv.id,
    inv.client_id,
    inv.currency || 'EUR'
  );
}

/** Stati, aus denen der Kunde ein Angebot annehmen kann (Entwürfe: „Link kopieren“ funktioniert auch dort). */
const ACCEPTABLE_QUOTE_STATUS = ['draft', 'sent', 'viewed'];

/**
 * Warum kann der Kunde das Angebot nicht (mehr) annehmen? Liefert die Meldung oder `null`.
 * @param {any} quote
 * @param {string} [today] YYYY-MM-DD
 */
function quoteAcceptanceError(quote, today = businessToday()) {
  if (quote.converted_invoice_id || quote.status === 'converted') return 'Das Angebot wurde bereits in eine Rechnung umgewandelt.';
  if (quote.status === 'approved') return 'Das Angebot wurde bereits angenommen.';
  if (!ACCEPTABLE_QUOTE_STATUS.includes(quote.status)) return 'Das Angebot kann nicht mehr angenommen werden.';
  const until = quote.valid_until ? String(quote.valid_until).slice(0, 10) : '';
  if (until && until < today) return 'Das Angebot ist abgelaufen.';
  return null;
}

/**
 * Nimmt ein Angebot im Namen des Kunden an (öffentlicher Link, Kundenportal, Unterschrift vor Ort). Genau einmal: Das
 * bedingte UPDATE lässt auch gleichzeitige Aufrufe nur einmal durch, erst danach wird die Unterschrift gespeichert.
 * Periodensperre wie bei Statuswechseln, danach Protokoll und GoBD-Snapshot.
 * `source` = 'online' (Link/Portal, Standard) oder 'onsite' (vor Ort am Gerät eines Mitarbeiters); bei 'onsite' ist
 * `recordedByUserId` der Mitarbeiter, der die Unterschrift erfasst hat – er steht in der Unterschrift und im Protokoll.
 * @param {any} quote Angebotszeile
 * @param {{ signerName?: string, signerEmail?: string, signatureData?: string, ip?: string, action: string, message: string,
 *   source?: 'online'|'onsite', recordedByUserId?: number|null }} opts
 */
async function acceptQuote(
  quote,
  { signerName = '', signerEmail = '', signatureData = '', ip = '', action, message, source = 'online', recordedByUserId = null }
) {
  const today = businessToday();
  const reason = quoteAcceptanceError(quote, today);
  if (reason) throw httpError(400, reason);
  const company = await db.get('SELECT * FROM companies WHERE id=?', quote.company_id);
  assertPeriodOpen(company, quote.quote_date);
  const accepted = await db.tx(async (t) => {
    const row = await t.get(
      `UPDATE quotes SET status='approved', updated_at=now()
       WHERE id=? AND status IN ('draft','sent','viewed') AND converted_invoice_id IS NULL
         AND (valid_until IS NULL OR valid_until >= ?)
       RETURNING id`,
      quote.id,
      today
    );
    if (!row) return false;
    if (signerName || signatureData) {
      await t.run(
        `INSERT INTO signatures (company_id, entity, entity_id, signer_name, signer_email, signature_data, ip, source, recorded_by_user_id)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        quote.company_id,
        'quote',
        quote.id,
        String(signerName).slice(0, MAX_SIGNER_NAME),
        String(signerEmail).slice(0, 200),
        String(signatureData).slice(0, MAX_SIGNATURE_LENGTH),
        ip,
        source,
        recordedByUserId
      );
    }
    return true;
  });
  if (!accepted) throw httpError(400, 'Das Angebot kann nicht mehr angenommen werden.');
  await log(company.id, recordedByUserId, 'quote', quote.id, action, message);
  const fresh = await getQuote(company.id, quote.id);
  await archive.archiveDocument(company, 'quote', fresh, recordedByUserId).catch((e) => console.error('GoBD-Archivierung:', e.message));
  push.notifyAsync(company.id, 'quote_accepted', { entity: 'quote', id: quote.id });
  return fresh;
}

module.exports = {
  getInvoice,
  getInvoiceForEinvoice,
  attachCreditFor,
  getQuote,
  quoteAcceptanceError,
  acceptQuote,
  createInvoice,
  createInvoiceTx,
  updateInvoice,
  createQuote,
  updateQuote,
  convertQuoteToInvoice,
  createDepositInvoice,
  applyDeposits,
  releaseDeposits,
  listQuoteDeposits,
  availableDeposits,
  assertDepositNotApplied,
  assertDepositStatusChange,
  recordDepositChange,
  recalcInvoicePayment,
  insertPayment,
  loadItems,
  saveItems,
  assertPeriodOpen,
};
