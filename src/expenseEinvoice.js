'use strict';

/**
 * Eine E-Rechnung (bereits mit `einvoiceImport.parseEinvoice()` eingelesen) als Ausgabe erfassen: Lieferant finden
 * oder anlegen, Dublette prüfen, Ausgabe buchen, Original unverändert ins GoBD-Archiv. Gemeinsam genutzt von
 * `POST /api/expenses/einvoice` (Datei-Upload) und `src/einvoiceInbox.js` (automatischer Abruf per IMAP) – dieselbe
 * Logik, damit beide Wege identisch Lieferanten zuordnen, Dubletten erkennen und protokollieren.
 */
const crypto = require('crypto');
const db = require('./db');
const { round, log, assertPeriodOpen } = require('./utils');
const archive = require('./archive');

const CATEGORIES = [
  'Bürobedarf', 'Reisekosten', 'Bewirtung', 'Fahrzeugkosten', 'Telefon/Internet',
  'Software/Abos', 'Weiterbildung', 'Miete', 'Material', 'Sonstiges',
];

const normId = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();
const deDate = (d) => (d ? d.split('-').reverse().join('.') : '');

/**
 * Lieferant zur E-Rechnung finden: USt-IdNr., sonst Name (ohne Groß-/Kleinschreibung). Bewusst nicht über die IBAN –
 * mehrere Lieferanten können dasselbe Konto nutzen (Factoring, Zahlungsdienstleister).
 */
async function findVendor(companyId, inv) {
  const vat = normId(inv.seller.vat_number);
  if (vat) {
    const v = await db.get(`SELECT id, name FROM vendors WHERE company_id=? AND upper(replace(vat_number, ' ', ''))=? ORDER BY id LIMIT 1`, companyId, vat);
    if (v) return { ...v, match: 'vat_number' };
  }
  const v = await db.get('SELECT id, name FROM vendors WHERE company_id=? AND lower(trim(name))=lower(trim(?)) ORDER BY id LIMIT 1', companyId, inv.seller.name);
  return v ? { ...v, match: 'name' } : null;
}

/** Bereits erfasst? Gleiche Rechnungsnummer vom selben Lieferanten. */
function findDuplicate(companyId, inv, vendor) {
  return db.get(
    `SELECT id, expense_date, amount FROM expenses
      WHERE company_id=? AND document_number=? AND (vendor_id=? OR lower(trim(vendor))=lower(trim(?))) ORDER BY id LIMIT 1`,
    companyId,
    inv.number,
    vendor ? vendor.id : null,
    inv.seller.name
  );
}

/** Ausgabe aus der E-Rechnung: Brutto und Steuer in Belegwährung, Gutschriften negativ. */
function expenseFromEinvoice(inv, b, vendor) {
  const sign = inv.is_credit ? -1 : 1;
  const lines = inv.lines.slice(0, 3).map((l) => l.description).filter(Boolean);
  const auto = [`${inv.is_credit ? 'Gutschrift' : 'E-Rechnung'} ${inv.number}${inv.due_date ? `, fällig am ${deDate(inv.due_date)}` : ''}`, ...lines].join('\n');
  return {
    vendor: vendor ? vendor.name : inv.seller.name,
    category: CATEGORIES.includes(b.category) ? b.category : '',
    amount: round(sign * inv.totals.grand_total),
    tax_amount: round(sign * inv.totals.tax_total),
    expense_date: inv.issue_date,
    currency: inv.currency,
    notes: (typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim() : auto).slice(0, 2000),
    document_number: String(inv.number || '').slice(0, 100),
  };
}

/** Vorschau (`?dry_run=1`): eingelesene Daten, zugeordneter Lieferant, Dublette, abgeleitete Ausgabe. */
async function preview(companyId, inv, b = {}) {
  const vendor = await findVendor(companyId, inv);
  const duplicate = await findDuplicate(companyId, inv, vendor);
  const expense = expenseFromEinvoice(inv, b, vendor);
  return { invoice: inv, expense, vendor: vendor || { id: null, name: inv.seller.name, match: null }, duplicate: duplicate || null };
}

/**
 * E-Rechnung als Ausgabe buchen: Periodensperre prüfen, dann in einer Transaktion (Sperre je Firma) die
 * Dublettenprüfung wiederholen (auch über den Datei-Hash), bei Bedarf den Lieferanten anlegen, die Ausgabe einfügen
 * und das Original unverändert archivieren.
 * @param {any} company
 * @param {number|null} userId Erstellender Benutzer; `null` für automatische Erfassung (Postfach-Abruf)
 * @param {*} inv Ergebnis von `parseEinvoice()`
 * @param {{ category?: string, notes?: string }} body
 * @param {{ buffer: Buffer, originalname?: string, size?: number }} file Originaldatei (XML/PDF)
 * @param {{ vendor?: { id: number, name: string } | null, source?: string }} [opts] vorab ermittelter Lieferant
 *   (sonst erneut gesucht); `source` markiert die Herkunft (z. B. `'email'` für das Postfach, sonst unmarkiert = Upload)
 */
async function record(company, userId, inv, body, file, opts = {}) {
  const vendor = opts.vendor !== undefined ? opts.vendor : await findVendor(company.id, inv);
  const expense = expenseFromEinvoice(inv, body || {}, vendor);
  assertPeriodOpen(company, expense.expense_date);

  const original = {
    filename: file.originalname || `${inv.number}.${inv.from_pdf ? 'pdf' : 'xml'}`,
    mime: inv.from_pdf ? 'application/pdf' : 'application/xml',
    size: file.size || file.buffer.length,
    sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
  };
  const einvoice = { ...inv, lines: inv.lines.slice(0, 500), original, imported_at: new Date().toISOString(), ...(opts.source ? { source: opts.source } : {}) };
  const result = await db.tx(async (t) => {
    // Dublettenprüfung in der Transaktion unter einer Sperre je Firma (parallel verarbeitete gleiche Rechnung), auch
    // über den Hash der Originaldatei (andere Schreibweise des Lieferanten)
    await t.get('SELECT pg_advisory_xact_lock(hashtext(?))', `einvoice:${company.id}`);
    const dup = await t.get(
      `SELECT id FROM expenses WHERE company_id=? AND (einvoice->'original'->>'sha256' = ?
         OR (document_number=? AND (vendor_id=? OR lower(trim(vendor))=lower(trim(?))))) LIMIT 1`,
      company.id,
      original.sha256,
      inv.number,
      vendor ? vendor.id : null,
      inv.seller.name
    );
    if (dup) throw Object.assign(new Error(`Diese Rechnung ist bereits als Ausgabe erfasst (Ausgabe #${dup.id}).`), { status: 409, duplicateId: dup.id });
    let vendorId = vendor && vendor.id;
    let createdVendor = false;
    if (!vendorId) {
      const s = inv.seller;
      // Feldlängen begrenzen: Inhalte stammen aus einer fremden Datei
      const cut = (v, n = 200) => String(v == null ? '' : v).slice(0, n);
      const created = await t.run(
        `INSERT INTO vendors (company_id, name, contact_name, email, phone, address1, postal_code, city, country, vat_number, iban, notes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        company.id, cut(s.name), cut(s.contact_name), cut(s.email), cut(s.phone, 50), cut([s.address1, s.address2].filter(Boolean).join(', ')),
        cut(s.postal_code, 20), cut(s.city), cut(s.country, 50), cut(s.vat_number, 50), cut(inv.payment.iban, 50), cut(`Angelegt aus E-Rechnung ${inv.number}`)
      );
      vendorId = created.lastInsertRowid;
      createdVendor = true;
    }
    const info = await t.run(
      `INSERT INTO expenses (company_id, vendor_id, vendor, category, amount, tax_amount, expense_date, currency, notes, document_number, einvoice)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      company.id, vendorId, expense.vendor, expense.category, expense.amount, expense.tax_amount, expense.expense_date, expense.currency,
      expense.notes, expense.document_number, JSON.stringify(einvoice)
    );
    const row = await t.get('SELECT * FROM expenses WHERE id=?', info.lastInsertRowid);
    // GoBD: Die E-Rechnung wird im Original (XML bzw. PDF) unveränderbar aufbewahrt
    await archive.archiveOriginal(company, 'expense', row, file.buffer, userId, t);
    return { expense: row, vendor_id: vendorId, created_vendor: createdVendor };
  });
  await log(company.id, userId, 'expense', result.expense.id, 'created',
    `E-Rechnung ${inv.number} von ${inv.seller.name} als Ausgabe über ${expense.amount} ${expense.currency} erfasst (${inv.format}, SHA-256 ${original.sha256.slice(0, 16)}…)`);
  return { ...result, vendor, expense_data: expense, original };
}

module.exports = { CATEGORIES, findVendor, findDuplicate, expenseFromEinvoice, preview, record };
