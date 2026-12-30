'use strict';

/**
 * Record an e-invoice (already read with `einvoiceImport.parseEinvoice()`) as an expense: find or create the vendor,
 * check for a duplicate, book the expense, put the original unchanged into the GoBD archive. Shared by
 * `POST /api/expenses/einvoice` (file upload) and `src/einvoiceInbox.js` (automatic fetching via IMAP) – the same
 * logic, so that both ways assign vendors, recognise duplicates and log identically.
 */
const crypto = require('crypto');
const db = require('./db');
const { round, log, assertPeriodOpen } = require('./utils');
const archive = require('./archive');
const { CATEGORIES, paymentColumns } = require('./expensePayment');
const { readBaseAmount } = require('./companyCurrency');

const normId = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();
const deDate = (d) => (d ? d.split('-').reverse().join('.') : '');

/**
 * Find the vendor for an e-invoice: VAT ID, otherwise name (ignoring upper/lower case). Deliberately not via the IBAN –
 * several vendors may use the same account (factoring, payment service providers).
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

/** Already recorded? Same invoice number from the same vendor. */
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

/** Expense from the e-invoice: gross and tax in the document currency, credit notes negative. */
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

/** Preview (`?dry_run=1`): data read, vendor assigned, duplicate, derived expense. */
async function preview(companyId, inv, b = {}) {
  const vendor = await findVendor(companyId, inv);
  const duplicate = await findDuplicate(companyId, inv, vendor);
  const expense = expenseFromEinvoice(inv, b, vendor);
  return { invoice: inv, expense, vendor: vendor || { id: null, name: inv.seller.name, match: null }, duplicate: duplicate || null };
}

/**
 * Book an e-invoice as an expense: check the period lock, then in one transaction (lock per company) repeat the
 * duplicate check (also via the file hash), create the vendor if needed, insert the expense
 * and archive the original unchanged.
 * @param {any} company
 * @param {number|null} userId creating user; `null` for automatic recording (mailbox fetching)
 * @param {*} inv result of `parseEinvoice()`
 * @param {{ category?: string, notes?: string, payment_date?: string, base_amount?: string }} body  without `payment_date` the invoice is
 *   not paid yet; `base_amount`: a foreign amount in the company currency
 * @param {{ buffer: Buffer, originalname?: string, size?: number }} file original file (XML/PDF)
 * @param {{ vendor?: { id: number, name: string } | null, source?: string }} [opts] vendor determined beforehand
 *   (otherwise looked up again); `source` marks the origin (e.g. `'email'` for the mailbox, otherwise unmarked =
 *   upload)
 */
async function record(company, userId, inv, body, file, opts = {}) {
  const vendor = opts.vendor !== undefined ? opts.vendor : await findVendor(company.id, inv);
  const expense = expenseFromEinvoice(inv, body || {}, vendor);
  // An invoice that has just arrived is not paid until somebody says so
  const payment = paymentColumns((body || {}).payment_date || null);
  const baseAmount = readBaseAmount(company.currency, expense, (body || {}).base_amount);
  assertPeriodOpen(company, expense.expense_date);
  if (payment.payment_date) assertPeriodOpen(company, payment.payment_date);

  const original = {
    filename: file.originalname || `${inv.number}.${inv.from_pdf ? 'pdf' : 'xml'}`,
    mime: inv.from_pdf ? 'application/pdf' : 'application/xml',
    size: file.size || file.buffer.length,
    sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
  };
  const einvoice = { ...inv, lines: inv.lines.slice(0, 500), original, imported_at: new Date().toISOString(), ...(opts.source ? { source: opts.source } : {}) };
  const result = await db.tx(async (t) => {
    // Duplicate check inside the transaction under a lock per company (same invoice processed in parallel), also
    // via the hash of the original file (different spelling of the vendor)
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
    if (dup) throw Object.assign(new Error(`This invoice has already been recorded as an expense (expense #${dup.id}).`), { status: 409, duplicateId: dup.id });
    let vendorId = vendor && vendor.id;
    let createdVendor = false;
    if (!vendorId) {
      const s = inv.seller;
      // Limit field lengths: the contents come from a foreign file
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
      `INSERT INTO expenses (company_id, vendor_id, vendor, category, amount, tax_amount, expense_date, currency, notes, document_number, einvoice, payment_date, payment_open, base_amount)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      company.id, vendorId, expense.vendor, expense.category, expense.amount, expense.tax_amount, expense.expense_date, expense.currency,
      expense.notes, expense.document_number, JSON.stringify(einvoice), payment.payment_date, payment.payment_open, baseAmount
    );
    const row = await t.get('SELECT * FROM expenses WHERE id=?', info.lastInsertRowid);
    // GoBD: the e-invoice is kept immutably in the original (XML or PDF)
    await archive.archiveOriginal(company, 'expense', row, file.buffer, userId, t);
    return { expense: row, vendor_id: vendorId, created_vendor: createdVendor };
  });
  await log(company.id, userId, 'expense', result.expense.id, 'created',
    `E-Rechnung ${inv.number} von ${inv.seller.name} als Ausgabe über ${expense.amount} ${expense.currency} erfasst (${inv.format}, SHA-256 ${original.sha256.slice(0, 16)}…)`);
  return { ...result, vendor, expense_data: expense, original };
}

module.exports = { CATEGORIES, findVendor, findDuplicate, expenseFromEinvoice, preview, record };
