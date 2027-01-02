'use strict';

const db = require('./db');
const { calculateTotals, taxGroups, nextNumber, token, round, openAmount, emptyToNull, assertPeriodOpen, isDepositDeduction, log, businessToday, lineTotal, billedPrice, asBilled, withBilledPrices } = require('./utils');
const archive = require('./archive');
const cashBook = require('./cashBook');
const stock = require('./stock');
const push = require('./push');
const { fillProductDefaults } = require('./pricing');
const { clientWithoutSecrets } = require('./redact');
const { translator } = require('./i18n');
const { readServiceDates } = require('./serviceDate');
const { DOCUMENT_TAX_MODES, ZERO_TAX_MODES, decisiveDate, defaultTaxMode } = require('./taxMode');
const { assertDiscountAllowed, discountOffer, excludesDiscount, feeTotal, readTerms, withoutFees } = require('./cashDiscount');
const { addInvoice, isDunningFee, splitAmount } = require('./taxReport');
const { MAX_SIGNER_NAME, MAX_SIGNATURE_LENGTH } = require('./signature');

const { assertEditable } = require('./legacyInvoices');
const { httpError } = require('./errorHandler');
/** Marker for an outdated state (`expectedVersion`); the route turns it into 409 with the current document. */
const staleVersion = () => Object.assign(new Error('The record has been changed in the meantime.'), { status: 409, stale: true });

async function loadItems(q, table, fk, id) {
  return q.all(`SELECT * FROM ${table} WHERE ${fk} = ? ORDER BY sort_order, id`, id);
}

async function saveItems(q, table, fk, docId, items) {
  await q.run(`DELETE FROM ${table} WHERE ${fk} = ?`, docId);
  // Only invoice items know deposit deduction lines (`deposit_invoice_id`) and lines without the document discount
  const isInvoice = table === 'invoice_items';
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
    if (isInvoice) values.push(it.deposit_invoice_id || null, it.discount_exempt === true);
    await q.run(
      `INSERT INTO ${table} (${fk}, product_id, description, quantity, unit_price, tax_rate, discount, line_total, sort_order${
        isInvoice ? ', deposit_invoice_id, discount_exempt' : ''
      }) VALUES (?,?,?,?,?,?,?,?,?${isInvoice ? ',?,?' : ''})`,
      values
    );
  }
}

/** Load an invoice with items + open balance. */
async function getInvoice(companyId, id, q = db) {
  const inv = await q.get('SELECT * FROM invoices WHERE id = ? AND company_id = ?', id, companyId);
  if (!inv) return null;
  inv.items = await loadItems(q, 'invoice_items', 'invoice_id', id);
  // Load the client only from the same company (tenant separation, also for old data)
  inv.client = clientWithoutSecrets(await q.get('SELECT * FROM clients WHERE id = ? AND company_id = ?', inv.client_id, companyId)) || null;
  inv.balance = openAmount(inv);
  inv.cash_discount = discountOffer(inv);
  await attachDepositInfo(companyId, inv, q);
  return inv;
}

/**
 * Make deposit references readable: number of the final invoice or of the quote of a
 * deposit invoice, and the deposits applied in a final invoice.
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

/** Credit note: number and date of the credited invoice (`credit_for`, for the reference in the e-invoice). */
async function attachCreditFor(companyId, inv, q = db) {
  if (inv && inv.invoice_type === 'credit' && inv.credit_for_invoice_id && !inv.credit_for) {
    inv.credit_for = (await q.get('SELECT number, invoice_date FROM invoices WHERE id=? AND company_id=?', inv.credit_for_invoice_id, companyId)) || null;
  }
  // The open amount does not include credit notes: a credited invoice must not ask for a transfer (src/girocode.js)
  if (inv && (inv.invoice_type || 'invoice') === 'invoice') {
    inv.credited = !!(await q.get("SELECT 1 AS found FROM invoices WHERE company_id=? AND credit_for_invoice_id=? AND status <> 'cancelled' LIMIT 1", companyId, inv.id));
  }
  return inv;
}

/** Invoice with everything that the e-invoice and the ZUGFeRD PDF need (items, client, deposits, original invoice). */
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

/** Tax mode of a document: its own, otherwise from client and company on the date of supply. */
async function resolveTaxMode(t, company, data) {
  if (data.tax_mode) return data.tax_mode;
  const client = data.client_id
    ? await t.get('SELECT tax_mode, country, vat_number FROM clients WHERE id = ? AND company_id = ?', data.client_id, company.id)
    : null;
  return defaultTaxMode(company, client, decisiveDate(data));
}

/**
 * Tax mode of a stored document. An older quote has none (NULL): it is from before the exemption for small
 * businesses existed here, so the mode comes from client and company without it, and saving never removes the VAT.
 */
async function storedTaxMode(t, company, record, clientId = record.client_id) {
  return record.tax_mode || resolveTaxMode(t, { ...company, small_business: false }, { client_id: clientId });
}

function applyTaxMode(items, taxMode) {
  if (!ZERO_TAX_MODES.includes(taxMode)) return items;
  return (items || []).map((it) => ({ ...it, tax_rate: 0 }));
}

/**
 * Take over items from a request: deposit deduction lines (`deposit_invoice_id`)
 * may only be created on the server (application of a deposit), never from a request body.
 */
const stripDepositLines = (items) =>
  (items || []).filter((it) => !isDepositDeduction(it)).map((it) => ({ ...it, deposit_invoice_id: null }));

/**
 * Clients that do not know `discount_exempt` leave it out: the dunning fee with the same description keeps it.
 * An explicit `false` removes it.
 */
const keepExemption = (items, oldItems) => {
  const exempt = new Set(oldItems.filter((it) => it.discount_exempt).map((it) => it.description));
  return items.map((it) => ({ ...it, discount_exempt: it.discount_exempt ?? exempt.has(it.description) }));
};

/**
 * An item that comes back unchanged keeps its billed amount, also where the stored price does not give it (`billedPrice()`). Otherwise
 * correcting a note would change the total of an older document. With `price_as_given` the stored price counts as typed in: the editor
 * shows the billed price, so somebody who enters the stored one there means it.
 */
const keepBilledPrices = (items, oldItems) => {
  const key = (it, price = it.unit_price) => [it.quantity, price, it.discount].map((n) => Number(n) || 0).join('|');
  const find = (it) => {
    // Without a price the product decides (`fillProductDefaults()`)
    if (it.unit_price === undefined || it.unit_price === null || it.unit_price === '') return -1;
    return left.findIndex((old) => key(old, billedPrice(old)) === key(it) || (it.price_as_given !== true && key(old) === key(it)));
  };
  const left = oldItems.filter((old) => old.line_total !== lineTotal(old));
  return items.map((it) => {
    const i = find(it);
    return i < 0 ? it : asBilled(it, left.splice(i, 1)[0]);
  });
};

/** Quote items do not store `discount_exempt`; a value from the body would only change the total. */
const withoutExemption = (items) => (items || []).map((it) => ({ ...it, discount_exempt: false }));

/**
 * Create an invoice within a transaction.
 * `opts.depositQuoteId` marks it as a deposit invoice for this quote,
 * `opts.keepDepositLines` takes over deduction lines (only for items created on the server).
 */
const badInput = (message) => Object.assign(new Error(message), { status: 400 });
const finiteOrMissing = (v) => v === undefined || v === null || v === '' || Number.isFinite(Number(v));
const inRange = (v, min, max) => v === undefined || v === null || v === '' || (Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max);

/**
 * Value ranges of a document (invoice/quote) before saving: numbers finite, percentages 0–100, document discount not
 * negative, exchange rate > 0. Negative quantities/prices stay allowed (correction lines).
 */
function assertDocumentInput(data) {
  if (Array.isArray(data.items) && data.items.length > 1000) throw badInput('At most 1000 line items per document');
  for (const it of Array.isArray(data.items) ? data.items : []) {
    if (!it || typeof it !== 'object') throw badInput('Invalid line item');
    if (!finiteOrMissing(it.quantity) || !finiteOrMissing(it.unit_price)) throw badInput('Quantity and price must be numbers.');
    if (!inRange(it.discount, 0, 100)) throw badInput('The line discount must be between 0 and 100 %.');
    if (!inRange(it.tax_rate, 0, 100)) throw badInput('Invalid tax rate');
  }
  if (data.is_amount_discount ? !inRange(data.discount, 0, Number.MAX_SAFE_INTEGER) : !inRange(data.discount, 0, 100)) {
    throw badInput('Invalid document discount');
  }
  if (data.currency !== undefined && data.currency !== null && data.currency !== '' && !/^[A-Za-z]{3}$/.test(String(data.currency))) {
    throw badInput('Invalid currency');
  }
  if (data.tax_mode && !DOCUMENT_TAX_MODES.includes(data.tax_mode)) {
    throw badInput('Invalid tax mode');
  }
  if (data.exchange_rate !== undefined && data.exchange_rate !== null && data.exchange_rate !== '' && !(Number(data.exchange_rate) > 0 && Number.isFinite(Number(data.exchange_rate)))) {
    throw badInput('The exchange rate must be greater than 0.');
  }
}

/** The credit note for an invoice, or null. A draft counts: it can be issued at any time. */
async function creditNoteFor(q, companyId, id) {
  return (await q.get("SELECT * FROM invoices WHERE company_id=? AND credit_for_invoice_id=? AND status <> 'cancelled' ORDER BY id LIMIT 1", companyId, id)) || null;
}

/** Under the lock of the invoice: nobody can cancel, credit or apply it (deposit) at the same moment. */
async function assertCreditable(t, companyId, id) {
  const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', id, companyId);
  if (!inv || ['draft', 'cancelled'].includes(inv.status)) throw badInput('A credit note is only possible for an issued invoice.');
  const prior = await creditNoteFor(t, companyId, id);
  if (prior) throw httpError(409, `Credit note ${prior.number} already exists for this invoice.`);
  await assertDepositNotApplied(companyId, inv, t);
}

/** An issued credit note counts; a draft or a cancelled one does not. */
const inForce = (status) => !['draft', 'cancelled'].includes(status);

/**
 * Before the amount of a credit note changes, or a status change puts it into force or out of it: the final invoice has deducted what was
 * left of the deposit, so nothing may change afterwards. A deposit has one credit note at most, also when a cancelled one is reactivated.
 */
async function assertCreditChange(t, companyId, credit, status = null) {
  if (credit.invoice_type !== 'credit' || !credit.credit_for_invoice_id) return;
  if (status && inForce(status) === inForce(credit.status)) return;
  if (!status && !inForce(credit.status)) return;
  // The quote first, in the same order as `convertQuoteToInvoice()`: `assertDepositsFitQuote()` needs it afterwards
  await t.get(
    'SELECT q.id FROM quotes q JOIN invoices d ON d.deposit_quote_id=q.id AND d.company_id=q.company_id WHERE d.id=? AND d.company_id=? FOR UPDATE OF q',
    credit.credit_for_invoice_id,
    companyId
  );
  const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', credit.credit_for_invoice_id, companyId);
  if (!inv || !inv.is_deposit) return;
  await assertDepositNotApplied(companyId, inv, t);
  const other = credit.status === 'cancelled' && (await creditNoteFor(t, companyId, inv.id));
  if (other) throw httpError(409, `Credit note ${other.number} already exists for this invoice.`);
}

async function createInvoiceTx(t, company, data, opts = {}) {
  assertDocumentInput(data);
  const service = readServiceDates(data);
  if (data.credit_for_invoice_id) await assertCreditable(t, company.id, data.credit_for_invoice_id);
  const type = data.invoice_type || 'invoice';
  const kind = type === 'credit' ? 'credit' : type === 'proforma' ? 'proforma' : 'invoice';
  const taxMode = await resolveTaxMode(t, company, { ...data, service_from: service.from, service_to: service.to });
  const items = await fillProductDefaults(t, company.id, data.client_id, opts.keepDepositLines ? data.items : stripDepositLines(data.items));
  const calc = calculateTotals(applyTaxMode(items, taxMode), data.discount, data.is_amount_discount);
  const terms = readTerms(company, data, { invoice: { invoice_type: type, is_deposit: !!opts.depositQuoteId } });
  const number =
    data.number && data.number.trim() ? data.number.trim() : await nextNumber(company, kind, t);
  const info = await t.run(
    `INSERT INTO invoices (company_id, client_id, number, po_number, invoice_date, due_date, status,
      notes, terms, footer, discount, is_amount_discount, subtotal, discount_total, tax_total, total,
      amount_paid, balance, public_token, invoice_type, currency, exchange_rate, custom, credit_for_invoice_id, tax_mode,
      is_deposit, deposit_quote_id, service_from, service_to, cash_discount_percent, cash_discount_days, cash_discount_exempt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    company.id,
    data.client_id,
    number,
    data.po_number || '',
    data.invoice_date || businessToday(),
    emptyToNull(data.due_date),
    data.status || 'draft',
    data.notes || '',
    // Terms left empty because of the discount must not come back as "without deduction"
    data.terms || (terms && excludesDiscount(company.invoice_terms) ? '' : company.invoice_terms) || '',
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
    opts.depositQuoteId || null,
    service.from,
    service.to,
    terms && terms.percent,
    terms && terms.days,
    feeTotal(calc.items)
  );
  await saveItems(t, 'invoice_items', 'invoice_id', info.lastInsertRowid, calc.items);
  await stock.bookItems(t, { id: info.lastInsertRowid, company_id: company.id, invoice_type: kind }, calc.items);
  return getInvoice(company.id, info.lastInsertRowid, t);
}

async function createInvoice(company, data, opts = {}) {
  assertPeriodOpen(company, data.invoice_date);
  return db.tx((t) => createInvoiceTx(t, company, data, opts));
}

/** Throws 409 if the invoice is a deposit invoice that has already been applied. */
async function assertDepositNotApplied(companyId, inv, q = db) {
  if (!inv || !inv.is_deposit || !inv.deposit_applied_to) return;
  const final = await q.get('SELECT number FROM invoices WHERE id=? AND company_id=?', inv.deposit_applied_to, companyId);
  throw httpError(
    409,
    `Deposit invoice ${inv.number} is applied in final invoice ${final ? final.number : '#' + inv.deposit_applied_to} ` +
      'and can no longer be changed, cancelled or deleted.'
  );
}

/**
 * Change an invoice. With `expectedVersion` (the `updated_at` state that the caller changed) the change checks under
 * the
 * row lock whether the state still matches; otherwise it throws an error with `stale: true` (the route turns it into
 * 409). `rateChanged` receives the IDs of linked documents that got the new exchange rate, for the archive.
 */
async function updateInvoice(company, id, data, { expectedVersion = null, userId = null, rateChanged = [] } = {}) {
  assertDocumentInput(data);
  return db.tx(async (t) => {
    // Lock the row: otherwise simultaneous application/release of deposits sees an outdated state
    const existing = await t.get('SELECT * FROM invoices WHERE id = ? AND company_id = ? FOR UPDATE', id, company.id);
    if (!existing) return null;
    assertEditable(existing);
    if (expectedVersion && String(existing.updated_at) !== expectedVersion) throw staleVersion();
    // Checked again under the lock: a cancellation at the same moment must not be overwritten
    if (data.status && data.status !== existing.status) throw badInput('Please change the status via the status action.');
    assertPeriodOpen(company, existing.invoice_date);
    assertPeriodOpen(company, data.invoice_date);
    await assertDepositNotApplied(company.id, existing, t);
    await assertCreditChange(t, company.id, existing);
    const service = readServiceDates(data, existing);
    const terms = readTerms(company, data, { invoice: existing, existing: true });
    // The number of an issued invoice is fixed (GoBD: without gaps, unique)
    if (existing.status !== 'draft' && data.number && String(data.number).trim() !== existing.number) {
      throw badInput('The number of an issued invoice cannot be changed.');
    }
    const oldItems = await loadItems(t, 'invoice_items', 'invoice_id', id);
    const taxMode = data.tax_mode || (await storedTaxMode(t, company, existing, data.client_id || existing.client_id));
    // The final invoice takes over the tax mode of the quote: a deposit with another one could never be applied
    if (existing.deposit_quote_id && taxMode !== (existing.tax_mode || 'standard')) {
      const quote = await t.get('SELECT * FROM quotes WHERE id=? AND company_id=?', existing.deposit_quote_id, company.id);
      if (quote && taxMode !== (await storedTaxMode(t, company, quote))) {
        throw httpError(400, 'A deposit invoice keeps the tax mode of its quote. Please delete the draft, change the tax mode in the quote or write a new quote, and create the deposit again.');
      }
    }
    // Deposit deductions are kept and are maintained only on the server (not from the body)
    const deductions = oldItems.filter(isDepositDeduction);
    const editable = oldItems.filter((it) => !isDepositDeduction(it));
    if (
      deductions.length &&
      ((data.client_id && Number(data.client_id) !== Number(existing.client_id)) || (data.currency && data.currency !== existing.currency))
    ) {
      throw httpError(400, 'Client and currency of a final invoice with applied deposits cannot be changed.');
    }
    // The deduction is the net amount of the deposit: with another tax mode it no longer matches what was paid
    if (deductions.length && taxMode !== (existing.tax_mode || 'standard')) {
      throw httpError(400, 'The tax mode of a final invoice with applied deposits cannot be changed.');
    }
    const items = (await fillProductDefaults(t, company.id, data.client_id || existing.client_id, keepExemption(keepBilledPrices(stripDepositLines(data.items), editable), oldItems))).concat(deductions);
    const calc = calculateTotals(applyTaxMode(items, taxMode), data.discount, data.is_amount_discount);
    keepIssuedTotal(calc, existing, oldItems);
    assertCoversPayments(existing, calc.total);
    const currencyChanged = !!data.currency && String(data.currency).toUpperCase() !== String(existing.currency || '').toUpperCase();
    // The stored rate belongs to the stored currency: after a change without a new rate it would convert wrongly
    const rate = storedDecimals(Number(data.exchange_rate) || (currencyChanged ? 1 : existing.exchange_rate) || 1);
    if (existing.status !== 'draft' && rate !== Number(existing.exchange_rate)) {
      await assertRateOpen(t, company, existing);
      if (!currencyChanged) rateChanged.push(...(await setExchangeRate(t, company, existing, rate, userId, { linkedOnly: true })));
    }
    // New recipient → new public link: whoever has the old link does not see the new client's document
    if (data.client_id && Number(data.client_id) !== Number(existing.client_id)) {
      await t.run('UPDATE invoices SET public_token=? WHERE id=? AND company_id=?', token(), existing.id, company.id);
    }
    await t.run(
      `UPDATE invoices SET client_id=?, number=?, po_number=?, invoice_date=?, due_date=?, status=?,
        notes=?, terms=?, footer=?, discount=?, is_amount_discount=?, subtotal=?, discount_total=?,
        tax_total=?, total=?, balance=?, currency=?, exchange_rate=?, custom=?, tax_mode=?, service_from=?,
        service_to=?, cash_discount_percent=?, cash_discount_days=?, cash_discount_exempt=?, updated_at=now()
        WHERE id=? AND company_id=?`,
      data.client_id ?? existing.client_id,
      data.number || existing.number,
      data.po_number ?? existing.po_number,
      data.invoice_date || existing.invoice_date,
      emptyToNull(data.due_date ?? existing.due_date),
      existing.status,
      data.notes ?? existing.notes,
      data.terms ?? existing.terms,
      data.footer ?? existing.footer,
      Number(data.discount) || 0,
      !!data.is_amount_discount,
      calc.subtotal,
      calc.discount_total,
      calc.tax_total,
      calc.total,
      openAmount({ ...existing, total: calc.total }),
      data.currency || existing.currency || company.currency || 'EUR',
      rate,
      JSON.stringify(data.custom || existing.custom || {}),
      taxMode,
      service.from,
      service.to,
      terms && terms.percent,
      terms && terms.days,
      feeTotal(calc.items),
      id,
      company.id
    );
    await saveItems(t, 'invoice_items', 'invoice_id', id, calc.items);
    // In another currency or tax mode the credit note frees nothing any more (`creditMismatch()`)
    const freesLess = netOf(calc) < netOf(existing) || currencyChanged || taxMode !== (existing.tax_mode || 'standard');
    if (existing.invoice_type === 'credit' && inForce(existing.status) && freesLess) await assertDepositsFitQuote(t, company.id, existing);
    // A cancelled invoice holds no stock
    if (existing.status !== 'cancelled') await stock.bookItems(t, existing, calc.items, oldItems);
    // Derive the status again from payments/due date (e.g. keep paid/partial)
    await recalcInvoicePayment(id, t);
    // Cash payments on it are in the cash book, which knows only one currency
    if (data.currency && data.currency !== existing.currency) await cashBook.syncInvoice(t, company.id, userId, id);
    return getInvoice(company.id, id, t);
  });
}

/** An exchange rate as the column stores it, with six decimals. */
const storedDecimals = (rate) => Number(Number(rate).toFixed(6));

/** The exchange rate changes the reports on the day of the invoice, of the supply and of every payment: all of them must be open. */
async function assertRateOpen(t, company, inv) {
  const paid = await t.all('SELECT payment_date FROM payments WHERE invoice_id=? AND company_id=?', inv.id, company.id);
  for (const date of [inv.invoice_date, inv.service_to || inv.service_from, ...paid.map((p) => p.payment_date)]) assertPeriodOpen(company, date);
}

/**
 * Give an invoice and its credit note the same exchange rate, whichever of them is `inv`: with different ones they would not cancel
 * out in the company currency. Returns the IDs of the changed documents. `linkedOnly`: the caller writes `inv` itself.
 */
async function setExchangeRate(t, company, inv, rate, userId, { linkedOnly = false } = {}) {
  const root = inv.credit_for_invoice_id || inv.id;
  const group = await t.all(
    `SELECT * FROM invoices WHERE company_id=? AND (id=? OR credit_for_invoice_id=?) AND (status <> 'cancelled' OR amount_paid <> legacy_paid) AND upper(currency)=upper(?)
     ORDER BY id FOR UPDATE`,
    company.id, root, root, inv.currency
  );
  const changed = group.filter((d) => Number(d.exchange_rate) !== rate && !(linkedOnly && d.id === inv.id));
  for (const doc of changed) {
    await assertRateOpen(t, company, doc);
    await t.run('UPDATE invoices SET exchange_rate=?, updated_at=now() WHERE id=? AND company_id=?', rate, doc.id, company.id);
    await log(company.id, userId, 'invoice', doc.id, 'updated', `Wechselkurs der Rechnung ${doc.number}: ${Number(doc.exchange_rate)} → ${rate}`, t);
  }
  return changed.map((d) => d.id);
}

/**
 * An issued document is not reduced below what has been paid on it: the money to be paid back could not be recorded anywhere, a refund
 * needs a credit note. A pro forma invoice is no claim and has no credit note.
 */
function assertCoversPayments(existing, total) {
  const settled = round(Number(existing.amount_paid) + Number(existing.cash_discount_taken));
  if (['draft', 'cancelled'].includes(existing.status) || existing.invoice_type === 'proforma' || !(settled > 0)) return;
  if (total >= settled || total >= Number(existing.total)) return;
  throw httpError(409, existing.invoice_type === 'credit'
    ? `${settled.toFixed(2)} ${existing.currency} have already been paid out on credit note ${existing.number}, so its total cannot be lower. If a payment was recorded by mistake, delete it first.`
    : `${settled.toFixed(2)} ${existing.currency} have already been paid on invoice ${existing.number}, so its total cannot be lower. Write a credit note for the difference instead. If a payment was recorded by mistake, delete it first.`);
}

/**
 * Invoices up to version 0.13.1 with several tax rates may have a total that is a cent off (see `calculateTotals()`). Saving one with
 * the same amounts, for example after correcting a note, keeps its stored total: a paid invoice must not become open again.
 */
function keepIssuedTotal(calc, existing, oldItems) {
  if (existing.status === 'draft' || Math.abs(round(calc.total - existing.total)) > 0.01) return;
  const old = calculateTotals(withBilledPrices(oldItems), existing.discount, existing.is_amount_discount);
  const amounts = (c) => JSON.stringify([c.subtotal, c.discount_total, c.tax_breakdown]);
  if (amounts(calc) === amounts(old)) Object.assign(calc, { tax_total: existing.tax_total, total: existing.total });
}

async function recalcInvoicePayment(invoiceId, q = db) {
  const inv = await q.get('SELECT * FROM invoices WHERE id = ?', invoiceId);
  if (!inv) return;
  // Count only payments of the same company – foreign bookings must never change the state
  const { received, discount } = await q.get(
    'SELECT COALESCE(SUM(amount),0) AS received, COALESCE(SUM(cash_discount),0) AS discount FROM payments WHERE invoice_id = ? AND company_id = ?',
    invoiceId,
    inv.company_id
  );
  // What was paid on a legacy invoice before the take-over is no payment here
  const paid = round(Number(received) + Number(inv.legacy_paid));
  const taken = round(discount);
  const balance = openAmount({ total: inv.total, amount_paid: paid, cash_discount_taken: taken });
  let status = inv.status;
  // Cancelled invoices keep their status (a later payment does not "reactivate" them)
  if (status === 'cancelled') {
    await q.run(`UPDATE invoices SET amount_paid=?, cash_discount_taken=?, balance=?, updated_at=now() WHERE id=?`, round(paid), taken, balance, invoiceId);
    return;
  }
  if (balance <= 0 && inv.total > 0) {
    status = 'paid';
    await q.run(`UPDATE invoices SET paid_at = COALESCE(paid_at, now()) WHERE id = ?`, invoiceId);
  } else if (paid > 0) {
    status = 'partial';
  } else if (status === 'paid' || status === 'partial') {
    status = inv.due_date && String(inv.due_date).slice(0, 10) < businessToday() ? 'overdue' : 'sent';
  }
  await q.run(`UPDATE invoices SET amount_paid=?, cash_discount_taken=?, balance=?, status=?, updated_at=now() WHERE id=?`, round(paid), taken, balance, status, invoiceId);
}

/**
 * Books a payment on an invoice (number from the number range, create the payment,
 * recalculate the invoice state). Must run in a transaction `t`; the caller checks the
 * period lock beforehand. Shared by the payment route, the bank matching and the CSV import.
 * A cash payment also goes into the cash book, `user_id` names who recorded it.
 * Without `invoice_id` it is money received that fits no invoice yet.
 * `cash_discount` is what the client deducted on top of `amount`; together they must not exceed the open amount.
 */
async function insertPayment(company, t, { client_id, invoice_id, date, amount, method, transaction_reference, notes, cash_discount = 0, user_id = null }) {
  if (cash_discount > 0) {
    const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', invoice_id, company.id);
    assertDiscountAllowed(company, inv, cash_discount);
    await assertDiscountFitsCredit(t, inv, cash_discount);
    // The caller has checked the amount; here only a payment booked in the meantime can still get in the way
    if (round(amount + cash_discount) > openAmount(inv)) throw httpError(409, 'Payment and cash discount exceed the open amount of the invoice.');
  }
  const number = await nextNumber(company, 'payment', t);
  const info = await t.run(
    `INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method, transaction_reference, notes, cash_discount)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    company.id,
    client_id,
    invoice_id,
    number,
    date,
    amount,
    method,
    transaction_reference || '',
    notes || '',
    cash_discount
  );
  if (invoice_id) await recalcInvoicePayment(invoice_id, t);
  await cashBook.syncPayment(t, company.id, user_id, info.lastInsertRowid);
  return { id: info.lastInsertRowid, number };
}

async function createQuote(company, data) {
  assertDocumentInput(data);
  assertPeriodOpen(company, data.quote_date);
  return db.tx(async (t) => {
    const taxMode = await resolveTaxMode(t, company, data);
    const items = applyTaxMode(await fillProductDefaults(t, company.id, data.client_id, withoutExemption(data.items)), taxMode);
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

/** Change a quote; `expectedVersion` as in [updateInvoice]. */
async function updateQuote(company, id, data, { expectedVersion = null } = {}) {
  assertDocumentInput(data);
  assertPeriodOpen(company, data.quote_date);
  return db.tx(async (t) => {
    const existing = await t.get('SELECT * FROM quotes WHERE id = ? AND company_id = ? FOR UPDATE', id, company.id);
    if (!existing) return null;
    if (expectedVersion && String(existing.updated_at) !== expectedVersion) throw staleVersion();
    const clientId = data.client_id || existing.client_id;
    const taxMode = data.tax_mode || (await storedTaxMode(t, company, existing, clientId));
    const sent = keepBilledPrices(withoutExemption(data.items), await loadItems(t, 'quote_items', 'quote_id', id));
    const items = applyTaxMode(await fillProductDefaults(t, company.id, clientId, sent), taxMode);
    const calc = calculateTotals(items, data.discount, data.is_amount_discount);
    assertPeriodOpen(company, existing.quote_date);
    // Accepted or converted quotes are the basis of a contract → can no longer be changed
    if (existing.status === 'approved' || existing.status === 'converted' || existing.converted_invoice_id) {
      throw badInput('Accepted or converted quotes can no longer be changed.');
    }
    if (existing.status !== 'draft' && data.number && String(data.number).trim() !== existing.number) {
      throw badInput('The number of a sent quote cannot be changed.');
    }
    // With deposit invoices: client, currency and tax mode stay, and the quote total (net) must not fall below
    // the deposits already invoiced (otherwise a negative final invoice)
    const deposits = await quoteDeposits(t, company.id, id);
    if (deposits.count) {
      const changed = (a, b) => b !== undefined && b !== null && b !== '' && String(a) !== String(b);
      if (changed(existing.client_id, data.client_id) || changed(existing.currency, data.currency) || changed(existing.tax_mode, data.tax_mode)) {
        throw badInput('The quote has deposit invoices – client, currency and tax mode can no longer be changed.');
      }
      if (round(calc.subtotal - calc.discount_total) < deposits.net - 0.005) {
        throw badInput('The quote total must not fall below the deposits already invoiced.');
      }
    }
    // New recipient → new public link: whoever has the old link does not see the new client's document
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
 * Deposit/progress invoices
 * ------------------------------------------------------------------ */

/** Net amount of a document after the document discount. */
const netOf = (doc) => round((Number(doc.subtotal) || 0) - (Number(doc.discount_total) || 0));

/** Number in the format of the company language (for item texts). */
function fmtNum(company, n, digits = 2) {
  const locale = company && company.locale === 'en' ? 'en-US' : 'de-DE';
  return Number(n).toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: digits });
}
function fmtDocDate(company, d) {
  const [y, m, day] = String(d || '').slice(0, 10).split('-');
  if (!y || !m || !day) return String(d || '');
  return company && company.locale === 'en' ? `${m}/${day}/${y}` : `${day}.${m}.${y}`;
}

/** Deposit invoices of a quote that are not cancelled (including drafts). */
async function listQuoteDeposits(companyId, quoteId, q = db) {
  return q.all(
    `SELECT d.id, d.number, d.invoice_date, d.status, d.subtotal, d.discount_total, d.tax_total, d.total,
            d.amount_paid, d.deposit_applied_to, f.number AS deposit_applied_to_number,
            (SELECT MIN(cn.number) FROM invoices cn WHERE cn.company_id=d.company_id AND cn.credit_for_invoice_id=d.id AND cn.status <> 'cancelled') AS credit_note_number
       FROM invoices d LEFT JOIN invoices f ON f.id = d.deposit_applied_to AND f.company_id = d.company_id
      WHERE d.company_id=? AND d.deposit_quote_id=? AND d.is_deposit ORDER BY d.invoice_date, d.id`,
    companyId,
    quoteId
  );
}

/**
 * How much of a quote its deposits take up: their number without cancelled ones, and their net amount (`net`, and `perRate` by tax rate)
 * without dunning fees and without what an issued credit note has given back. A credit note in draft frees nothing yet, nor does one whose amounts cannot be compared
 * (`creditMismatch()`).
 */
async function quoteDeposits(q, companyId, quoteId) {
  const rows = await q.all("SELECT * FROM invoices WHERE company_id=? AND deposit_quote_id=? AND is_deposit AND status <> 'cancelled' ORDER BY id", companyId, quoteId);
  const perRate = new Map();
  for (const d of rows) {
    const credit = await creditNoteFor(q, companyId, d.id);
    const counts = credit && credit.status !== 'draft' && !creditMismatch(d, credit);
    for (const g of await depositRest(q, d, counts ? credit : null)) perRate.set(g.rate, round((perRate.get(g.rate) || 0) + g.net));
  }
  return { count: rows.length, net: round([...perRate.values()].reduce((s, n) => s + n, 0)), perRate };
}

/** Net amount of a quote that is still available for deposits. */
const depositRemaining = async (companyId, quote, q = db) => round(Math.max(0, netOf(quote) - (await quoteDeposits(q, companyId, quote.id)).net));

/**
 * After a credit note for a deposit was cancelled or lowered, or a cancelled deposit reactivated: the deposits must still fit into the
 * quote, because the amount may have been used for another deposit in the meantime. Otherwise the final invoice would be negative.
 * @param {any} t transaction in which the document has been changed
 * @param {number} companyId
 * @param {any} doc the deposit or its credit note
 */
async function assertDepositsFitQuote(t, companyId, doc) {
  const deposit = doc.credit_for_invoice_id ? await t.get('SELECT * FROM invoices WHERE id=? AND company_id=?', doc.credit_for_invoice_id, companyId) : doc;
  if (!deposit || !deposit.is_deposit || !deposit.deposit_quote_id) return;
  const quote = await t.get('SELECT * FROM quotes WHERE id=? AND company_id=? FOR UPDATE', deposit.deposit_quote_id, companyId);
  if (!quote || quote.converted_invoice_id) return;
  if ((await quoteDeposits(t, companyId, quote.id)).net <= netOf(quote) + 0.005) return;
  throw httpError(409, `The deposits for quote ${quote.number} would then exceed its net amount. Cancel or credit another deposit first.`);
}

/**
 * Splits a deposit over the tax rates of the quote in proportion to what is still open of each. A credit note can give back one rate only;
 * in the proportions of the whole quote, the other rate would then be billed beyond its amount and the final invoice could be negative.
 * The rounding remainder goes to the last rate.
 * @param {number} net
 * @param {{ rate: number, net: number }[]} groups amounts of the quote per rate
 * @param {Map<number, number>} used amounts per rate taken up by other deposits
 */
function splitDeposit(net, groups, used) {
  const open = groups
    .map((g) => ({ rate: g.rate, net: round(g.net - (used.get(g.rate) || 0)), sign: Math.sign(g.net) }))
    .filter((g) => Math.sign(g.net) === g.sign && g.net !== 0);
  const sum = round(open.reduce((s, g) => s + g.net, 0));
  // An edited deposit can have used up a rate in a way that leaves no proportions: then those of the quote
  const weights = sum >= net - 0.005 ? open : groups.filter((g) => g.net !== 0);
  const total = weights.reduce((s, g) => s + g.net, 0);
  let rest = net;
  return weights
    .map((g, i) => {
      const share = i === weights.length - 1 ? round(rest) : round((net * g.net) / total);
      rest = round(rest - share);
      return { rate: g.rate, net: share };
    })
    .filter((g) => g.net !== 0);
}

/**
 * Creates a deposit invoice for a quote: `{ percent }` or `{ amount }` (net).
 * With several tax rates there is one item per rate (`splitDeposit()`). The quote stays unchanged.
 */
async function createDepositInvoice(company, quoteId, body = {}) {
  const hasPercent = body.percent !== undefined && body.percent !== null && body.percent !== '';
  const hasAmount = body.amount !== undefined && body.amount !== null && body.amount !== '';
  if (hasPercent === hasAmount) throw httpError(400, 'Please give exactly one: percentage (percent) or net amount (amount).');
  const value = Number(hasPercent ? body.percent : body.amount);
  if (!Number.isFinite(value) || value <= 0) throw httpError(400, 'The deposit value must be greater than 0.');
  if (hasPercent && value > 100) throw httpError(400, 'The percentage must not exceed 100 %.');
  const invoiceDate = businessToday();
  assertPeriodOpen(company, invoiceDate);

  return db.tx(async (t) => {
    // Lock the quote so that parallel deposits do not exceed the upper limit together
    const quote = await t.get('SELECT * FROM quotes WHERE id=? AND company_id=? FOR UPDATE', quoteId, company.id);
    if (!quote) throw httpError(404, 'Quote not found');
    if (quote.status === 'converted' || quote.converted_invoice_id) {
      throw httpError(400, 'The quote has already been converted into an invoice.');
    }
    const items = withBilledPrices(await loadItems(t, 'quote_items', 'quote_id', quote.id));
    const calc = calculateTotals(items, quote.discount, quote.is_amount_discount);
    const quoteNet = round(calc.subtotal - calc.discount_total);
    if (quoteNet <= 0) throw httpError(400, 'The quote has no positive net amount.');

    const used = await quoteDeposits(t, company.id, quote.id);
    const remaining = round(quoteNet - used.net);
    const net = hasPercent ? round((quoteNet * value) / 100) : round(value);
    if (net <= 0) throw httpError(400, 'The deposit amount is too small.');
    if (net > remaining + 0.005) {
      throw httpError(
        400,
        `The deposit (${fmtNum(company, net)}) exceeds the open quote amount less existing deposits (${fmtNum(company, Math.max(0, remaining))}).`
      );
    }

    const groups = splitDeposit(net, calc.tax_breakdown, used.perRate);
    const tr = translator(company.locale);
    const percent = hasPercent ? value : round((net / quoteNet) * 10000) / 100;
    const label = tr('deposit_line', { percent: fmtNum(company, percent), quote: quote.number });
    const lines = groups.map((g) => ({
      description: groups.length > 1 ? label + tr('deposit_rate_suffix', { rate: fmtNum(company, g.rate, 3) }) : label,
      quantity: 1,
      unit_price: g.net,
      tax_rate: g.rate,
      discount: 0,
    }));

    const earlier = await t.get(
      "SELECT tax_mode FROM invoices WHERE company_id=? AND deposit_quote_id=? AND is_deposit AND status <> 'cancelled' ORDER BY id LIMIT 1",
      company.id,
      quote.id
    );
    return createInvoiceTx(
      t,
      company,
      {
        client_id: quote.client_id,
        po_number: quote.po_number,
        invoice_date: invoiceDate,
        status: 'draft',
        // Currency/tax mode of the quote; without a mode (NULL) that of its earlier deposits
        currency: quote.currency || company.currency || 'EUR',
        tax_mode: quote.tax_mode || (earlier && earlier.tax_mode) || (await storedTaxMode(t, company, quote)),
        notes: body.notes || '',
        terms: quote.terms,
        footer: quote.footer,
        items: lines,
      },
      { depositQuoteId: quote.id }
    );
  });
}

/**
 * Net amounts per tax rate of a deposit or of its credit note, without a dunning fee: it is no advance payment for the supply. From the
 * stored line totals, as billed: the unit price of an older document can give another amount (`billedPrice()`).
 */
async function supplyPerRate(q, doc) {
  const supplies = (await loadItems(q, 'invoice_items', 'invoice_id', doc.id)).filter((it) => !isDunningFee(it));
  return taxGroups(supplies, Number(doc.discount_total) || 0)
    .sort((a, b) => b.rate - a.rate)
    .map((g) => ({ rate: g.rate, net: g.taxable }));
}

/** What is left of a deposit after its credit note, per tax rate; empty if nothing is. */
async function depositRest(q, deposit, credit) {
  const rest = new Map((await supplyPerRate(q, deposit)).map((g) => [g.rate, g.net]));
  if (credit) for (const g of await supplyPerRate(q, credit)) rest.set(g.rate, round((rest.get(g.rate) || 0) - g.net));
  const groups = [...rest].map(([rate, net]) => ({ rate, net })).filter((g) => g.net !== 0);
  return credit && round(groups.reduce((s, g) => s + g.net, 0)) <= 0 ? [] : groups;
}

/**
 * Deduction lines (negative quantity, positive price – EN16931 BR-27) for a deposit invoice, less what its credit note has given back
 * already. Deducting a dunning fee would give it back to the client as well.
 */
async function depositDeductionLines(t, company, deposit, credit) {
  const groups = await depositRest(t, deposit, credit);
  const tr = translator(company.locale);
  const label = tr('deposit_deduction', { number: deposit.number, date: fmtDocDate(company, deposit.invoice_date) }) +
    (credit ? tr('deposit_credit_suffix', { number: credit.number }) : '');
  return groups.map((g) => ({
    description: groups.length > 1 ? label + tr('deposit_rate_suffix', { rate: fmtNum(company, g.rate, 3) }) : label,
    quantity: g.net > 0 ? -1 : 1,
    unit_price: Math.abs(g.net),
    tax_rate: g.rate,
    discount: 0,
    deposit_invoice_id: deposit.id,
  }));
}

/**
 * Discount and credit note together must not exceed the invoice, otherwise its VAT would be corrected twice. `added` is the
 * discount on top of what is stored. The cent of tolerance is the rounding of `discountCreditLines()`.
 */
async function assertDiscountFitsCredit(t, invoice, added) {
  if (!(added > 0)) return;
  const credit = await t.get(
    "SELECT COALESCE(SUM(total),0) AS total, MIN(number) AS number FROM invoices WHERE company_id=? AND credit_for_invoice_id=? AND status <> 'cancelled'",
    invoice.company_id,
    invoice.id
  );
  if (!credit.number || round(credit.total + Number(invoice.cash_discount_taken) + added) <= round(Number(invoice.total) + 0.01)) return;
  throw httpError(409, `Credit note ${credit.number} already covers this invoice. Cancel it before you enter a cash discount.`);
}

/**
 * Lines for the credit note of an invoice that was paid with a cash discount: the VAT on the discount is corrected already
 * (§ 17 (1) UStG), so the credit note must not take it back a second time. The VAT of the credit note is calculated from its
 * net amounts, so the net is shifted by a cent where needed to credit exactly what the client paid. For a few amounts no net
 * gives that total; the credit note then differs by one cent.
 */
function discountCreditLines(company, invoice) {
  if (!(Number(invoice.cash_discount_taken) > 0)) return [];
  const groups = new Map();
  const items = withBilledPrices(withoutFees(invoice.items));
  addInvoice(groups, { ...invoice, exchange_rate: 1 }, items);
  const split = splitAmount(groups, 1, invoice.cash_discount_taken).filter((p) => p.net);
  const target = round(invoice.total - invoice.cash_discount_taken - feeTotal(invoice.items));
  const totalWith = (parts) => calculateTotals(
    items.concat(parts.map((p) => ({ quantity: -1, unit_price: p.net, tax_rate: p.rate || 0, discount: 0, discount_exempt: true }))),
    invoice.discount,
    invoice.is_amount_discount
  ).total;
  const shifted = [0, 0.01, -0.01, 0.02, -0.02].flatMap((d) => split.map((_, i) => split.map((p, j) => (i === j ? { ...p, net: round(p.net + d) } : p))));
  const parts = (shifted.find((candidate) => totalWith(candidate) === target) || split).filter((p) => p.net);
  const tr = translator(company.locale);
  const label = tr('cash_discount_deduction', { number: invoice.number });
  return parts.map((p) => ({
    description: parts.length > 1 ? label + tr('deposit_rate_suffix', { rate: fmtNum(company, p.rate, 3) }) : label,
    quantity: p.net > 0 ? -1 : 1,
    unit_price: Math.abs(p.net),
    tax_rate: p.rate || 0,
    discount: 0,
    discount_exempt: true,
  }));
}

/** A credit note can be changed on its own: in another currency or tax mode its amounts cannot be taken off the deposit. */
function creditMismatch(deposit, credit) {
  if (!credit) return null;
  const same = (credit.currency || 'EUR') === (deposit.currency || 'EUR') && (credit.tax_mode || 'standard') === (deposit.tax_mode || 'standard');
  return same ? null : `Credit note ${credit.number} has a different currency or tax mode than deposit ${deposit.number}, so the rest of the deposit cannot be calculated.`;
}

/** Why the credit note of a deposit prevents applying it: still a draft, so its amount is open, or nothing is left. Otherwise null. */
async function depositCreditError(q, deposit, credit) {
  if (!credit) return null;
  if (credit.status === 'draft') return `Deposit ${deposit.number} has credit note ${credit.number}, which is still a draft. Issue or delete it first.`;
  const mismatch = creditMismatch(deposit, credit);
  if (mismatch) return mismatch;
  if (!(await depositRest(q, deposit, credit)).length) return `Deposit ${deposit.number} has been credited in full with credit note ${credit.number} and cannot be applied.`;
  return null;
}

/** Checks whether a (locked) deposit invoice may be applied; returns the error message or null. */
function depositApplyError(deposit, final) {
  if (!deposit.is_deposit) return `${deposit.number} is not a deposit invoice.`;
  if (deposit.deposit_applied_to) return `Deposit ${deposit.number} has already been applied.`;
  if (deposit.status === 'draft') return `Deposit ${deposit.number} is still a draft and cannot be applied.`;
  if (deposit.status === 'cancelled') return `Deposit ${deposit.number} is cancelled.`;
  if (Number(deposit.client_id) !== Number(final.client_id)) return `Deposit ${deposit.number} belongs to a different client.`;
  if ((deposit.currency || 'EUR') !== (final.currency || 'EUR')) return `Deposit ${deposit.number} has a different currency.`;
  if ((deposit.tax_mode || 'standard') !== (final.tax_mode || 'standard')) return `Deposit ${deposit.number} has a different tax mode.`;
  return null;
}

/** Convert a quote into an invoice; open, sent deposits of the quote are applied, less what was credited. */
async function convertQuoteToInvoice(company, quoteId) {
  const invoiceDate = businessToday();
  assertPeriodOpen(company, invoiceDate);
  return db.tx(async (t) => {
    const quote = await t.get('SELECT * FROM quotes WHERE id=? AND company_id=? FOR UPDATE', quoteId, company.id);
    if (!quote) return null;
    if (quote.converted_invoice_id) throw httpError(400, 'Quote has already been converted');
    const q = await getQuote(company.id, quoteId, t);
    const sent = await t.all(
      `SELECT * FROM invoices WHERE company_id=? AND deposit_quote_id=? AND is_deposit
         AND deposit_applied_to IS NULL AND status NOT IN ('draft','cancelled') ORDER BY invoice_date, id FOR UPDATE`,
      company.id,
      quoteId
    );
    // Read after the lock: an older snapshot would miss a credit note written in between
    const deposits = [];
    const credits = new Map();
    for (const d of sent) {
      const credit = await creditNoteFor(t, company.id, d.id);
      // Leaving such a deposit out silently would bill its rest twice
      const mismatch = credit && credit.status !== 'draft' && creditMismatch(d, credit);
      if (mismatch) throw httpError(409, mismatch);
      if (await depositCreditError(t, d, credit)) continue;
      deposits.push(d);
      credits.set(d.id, credit);
    }
    const currency = q.currency || company.currency || 'EUR';
    // An old quote without a tax mode follows its deposits
    const taxMode = q.tax_mode || (deposits[0] && deposits[0].tax_mode) || (await storedTaxMode(t, company, q));
    // Leaving such a deposit out silently would bill it twice
    const other = deposits.find((d) => (d.tax_mode || 'standard') !== taxMode);
    if (other) throw httpError(409, `Deposit ${other.number} has a different tax mode.`);
    const draftInvoice = { client_id: q.client_id, currency, tax_mode: taxMode };
    const applicable = deposits.filter((d) => !depositApplyError(d, draftInvoice));
    const deductions = [];
    for (const d of applicable) deductions.push(...(await depositDeductionLines(t, company, d, credits.get(d.id))));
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
        tax_mode: taxMode,
        notes: q.notes,
        terms: q.terms,
        footer: q.footer,
        discount: q.discount,
        is_amount_discount: q.is_amount_discount,
        items: withBilledPrices(q.items.map((it) => ({
          product_id: it.product_id,
          description: it.description,
          quantity: it.quantity,
          unit_price: it.unit_price,
          tax_rate: it.tax_rate,
          discount: it.discount,
          line_total: it.line_total,
        }))).concat(deductions),
      },
      { keepDepositLines: true }
    );
    for (const d of applicable) {
      await t.run('UPDATE invoices SET deposit_applied_to=?, updated_at=now() WHERE id=? AND company_id=?', inv.id, d.id, company.id);
    }
    await t.run(`UPDATE quotes SET status='converted', converted_invoice_id=? WHERE id=? AND company_id=?`, inv.id, quoteId, company.id);
    // Deliveries made from the quote belong to the invoice too, even if the quote is deleted later
    await t.run('UPDATE order_documents SET invoice_id=? WHERE quote_id=? AND company_id=?', inv.id, quoteId, company.id);
    return getInvoice(company.id, inv.id, t);
  });
}

/**
 * Applies deposit invoices in an existing draft final invoice.
 * Returns the updated invoice; errors (400/404/423) are thrown.
 */
async function applyDeposits(company, invoiceId, depositIds) {
  const ids = Array.isArray(depositIds)
    ? [...new Set(depositIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (!ids.length) throw httpError(400, 'No deposit invoices selected (deposit_ids).');
  return db.tx(async (t) => {
    const final = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', invoiceId, company.id);
    if (!final) throw httpError(404, 'Invoice not found');
    assertPeriodOpen(company, final.invoice_date);
    if (final.invoice_type !== 'invoice' || final.is_deposit) {
      throw httpError(400, 'Deposits can only be applied to a regular (final) invoice.');
    }
    if (final.status !== 'draft') throw httpError(400, 'Deposits can only be applied to a draft invoice.');
    const deductions = [];
    for (const id of ids) {
      const d = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', id, company.id);
      if (!d) throw httpError(400, 'Deposit invoice not found.');
      // Read after the lock: an older snapshot would miss a credit note written in between
      const credit = await creditNoteFor(t, company.id, d.id);
      const err = depositApplyError(d, final) || (await depositCreditError(t, d, credit));
      if (err) throw httpError(400, err);
      deductions.push(...(await depositDeductionLines(t, company, d, credit)));
    }
    const items = withBilledPrices(await loadItems(t, 'invoice_items', 'invoice_id', final.id)).concat(deductions);
    const calc = calculateTotals(applyTaxMode(items, final.tax_mode), final.discount, final.is_amount_discount);
    await t.run(
      `UPDATE invoices SET subtotal=?, discount_total=?, tax_total=?, total=?, balance=?, updated_at=now() WHERE id=? AND company_id=?`,
      calc.subtotal,
      calc.discount_total,
      calc.tax_total,
      calc.total,
      openAmount({ ...final, total: calc.total }),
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
 * Releases all deposits applied in a final invoice
 * (e.g. when cancelling or deleting the final invoice). Returns the IDs of the deposits.
 */
async function releaseDeposits(companyId, finalId, q = db) {
  const rows = await q.all('SELECT id FROM invoices WHERE deposit_applied_to=? AND company_id=?', finalId, companyId);
  if (rows.length) {
    await q.run('UPDATE invoices SET deposit_applied_to=NULL, updated_at=now() WHERE deposit_applied_to=? AND company_id=?', finalId, companyId);
  }
  return rows.map((r) => r.id);
}

/**
 * Checks a status change against the deposit rules: applied deposits may neither be cancelled
 * nor go back to draft; a cancelled final invoice with deduction lines stays cancelled.
 */
async function assertDepositStatusChange(companyId, inv, status) {
  if (['cancelled', 'draft'].includes(status) && status !== inv.status) await assertDepositNotApplied(companyId, inv);
  if (inv.status === 'cancelled' && status !== 'cancelled') {
    const has = await db.get('SELECT 1 AS x FROM invoice_items WHERE invoice_id=? AND deposit_invoice_id IS NOT NULL LIMIT 1', inv.id);
    if (has) {
      throw httpError(
        409,
        'A cancelled final invoice with deposit deductions cannot be reactivated – please create a new final invoice.'
      );
    }
  }
}

/**
 * GoBD: log deposit invoices whose application has changed and store them as a new
 * archive version (the reference `deposit_applied_to` is part of the document).
 */
async function recordDepositChange(company, userId, depositIds, message) {
  for (const id of depositIds || []) {
    const dep = await getInvoice(company.id, id);
    if (!dep) continue;
    await log(company.id, userId, 'invoice', id, 'deposit', message(dep));
    await archive.archiveDocument(company, 'invoice', dep, userId).catch((e) => console.error('GoBD archiving:', e.message));
  }
}

/**
 * Delete a draft under the row lock: an invoice that is being issued at the same moment stays (GoBD: issued documents are kept). The
 * deletion note in the archive, the log entry, the returned stock and the released deposits belong to the same transaction.
 * @param {any} company
 * @param {number|string} id
 * @param {number} userId
 * @param {(inv: any) => string} message log entry
 * @returns {Promise<{ inv: any, released: number[] } | null>} null if the invoice does not exist
 */
async function deleteDraftInvoice(company, id, userId, message) {
  return db.tx(async (t) => {
    if (!(await t.get('SELECT id FROM invoices WHERE id=? AND company_id=? FOR UPDATE', id, company.id))) return null;
    const inv = await getInvoice(company.id, id, t);
    if (inv.status !== 'draft') throw httpError(409, 'Issued invoices cannot be deleted – please cancel them (GoBD).');
    assertPeriodOpen(company, inv.invoice_date);
    await assertDepositNotApplied(company.id, inv, t);
    const released = await releaseDeposits(company.id, inv.id, t);
    await stock.giveBack(t, inv);
    await archive.archiveDeletion(company, 'invoice', inv, userId, t);
    await t.run('DELETE FROM invoices WHERE id=? AND company_id=?', inv.id, company.id);
    await log(company.id, userId, 'invoice', inv.id, 'deleted', message(inv), t);
    return { inv, released };
  });
}

/** Deposits that can be applied to a draft final invoice (same client, currency and tax mode, not credited in full). */
async function availableDeposits(companyId, inv) {
  if (!inv || inv.invoice_type !== 'invoice' || inv.is_deposit || inv.status !== 'draft') return [];
  const rows = await db.all(
    `SELECT d.id, d.number, d.invoice_date, d.status, d.subtotal, d.discount_total, d.tax_total, d.total, d.discount, d.is_amount_discount, d.currency, d.tax_mode,
            d.deposit_quote_id, q.number AS deposit_quote_number
       FROM invoices d LEFT JOIN quotes q ON q.id = d.deposit_quote_id AND q.company_id = d.company_id
      WHERE d.company_id=? AND d.is_deposit AND d.deposit_applied_to IS NULL AND d.id <> ?
        AND d.client_id=? AND d.currency=? AND d.tax_mode=? AND d.status NOT IN ('draft','cancelled')
      ORDER BY d.invoice_date, d.id`,
    companyId,
    inv.id,
    inv.client_id,
    inv.currency || 'EUR',
    inv.tax_mode || 'standard'
  );
  const available = [];
  for (const row of rows) {
    const { discount: _discount, is_amount_discount: _isAmount, currency: _currency, tax_mode: _taxMode, ...d } = row;
    const credit = await creditNoteFor(db, companyId, d.id);
    if (!(await depositCreditError(db, row, credit))) available.push({ ...d, credit_note_number: credit && credit.number });
  }
  return available;
}

/** Statuses from which the client can accept a quote (drafts: "copy link" works there too). */
const ACCEPTABLE_QUOTE_STATUS = ['draft', 'sent', 'viewed'];

/**
 * Why can the client not accept the quote (any more)? Returns the message or `null`.
 * @param {any} quote
 * @param {string} [today] YYYY-MM-DD
 */
function quoteAcceptanceError(quote, today = businessToday()) {
  if (quote.converted_invoice_id || quote.status === 'converted') return 'The quote has already been converted into an invoice.';
  if (quote.status === 'approved') return 'The quote has already been accepted.';
  if (!ACCEPTABLE_QUOTE_STATUS.includes(quote.status)) return 'The quote can no longer be accepted.';
  const until = quote.valid_until ? String(quote.valid_until).slice(0, 10) : '';
  if (until && until < today) return 'The quote has expired.';
  return null;
}

/**
 * Accepts a quote on behalf of the client (public link, customer portal, signature on site). Exactly once: the
 * conditional UPDATE lets even simultaneous calls through only once, and only then is the signature stored.
 * Period lock as with status changes, then log entry and GoBD snapshot.
 * `source` = 'online' (link/portal, default) or 'onsite' (on site on an employee's device); for 'onsite',
 * `recordedByUserId` is the employee who recorded the signature – named in the signature and in the log.
 * @param {any} quote quote row
 * @param {{ signerName?: string, signerEmail?: string, signatureData?: string, ip?: string, action: string, message:
 *   string,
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
  if (!accepted) throw httpError(400, 'The quote can no longer be accepted.');
  await log(company.id, recordedByUserId, 'quote', quote.id, action, message);
  const fresh = await getQuote(company.id, quote.id);
  await archive.archiveDocument(company, 'quote', fresh, recordedByUserId).catch((e) => console.error('GoBD archiving:', e.message));
  push.notifyAsync(company.id, 'quote_accepted', { entity: 'quote', id: quote.id });
  return fresh;
}

module.exports = {
  resolveTaxMode,
  getInvoice,
  getInvoiceForEinvoice,
  attachCreditFor,
  getQuote,
  quoteAcceptanceError,
  acceptQuote,
  createInvoice,
  createInvoiceTx,
  updateInvoice,
  setExchangeRate,
  createQuote,
  updateQuote,
  convertQuoteToInvoice,
  createDepositInvoice,
  applyDeposits,
  releaseDeposits,
  deleteDraftInvoice,
  listQuoteDeposits,
  depositRemaining,
  assertDepositsFitQuote,
  availableDeposits,
  assertDepositNotApplied,
  assertCreditChange,
  inForce,
  creditNoteFor,
  assertDepositStatusChange,
  recordDepositChange,
  discountCreditLines,
  assertDiscountFitsCredit,
  recalcInvoicePayment,
  insertPayment,
  loadItems,
  saveItems,
  assertPeriodOpen,
};
