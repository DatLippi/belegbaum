'use strict';

const express = require('express');
const multer = require('multer');
const db = require('../db');
const { round, log, assertPeriodOpen } = require('../utils');
const { parsePagination, fetchPage } = require('../pagination');
const { assertOwned } = require('../ownership');
const { contentDisposition } = require('../http');
const archive = require('../archive');
const cashBook = require('../cashBook');
const assets = require('../assets');
const { parseEinvoice } = require('../einvoiceImport');
const einvoiceExpense = require('../expenseEinvoice');
const { CATEGORIES, paymentColumns, paymentMethod, paidOn } = require('../expensePayment');
const { createExpense } = require('../expenses');
const { readVatCase } = require('../vatCase');
const { EXPENSE_AMOUNT, EXPENSE_NO_RATE, isForeign, readBaseAmount } = require('../companyCurrency');
const receipts = require('../expenseReceipts');
const drafts = require('../expenseDrafts');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { versionClause, resolveStaleUpdate, assertVersion } = require('../concurrency');

// E-invoices and receipts: keep them in memory, the original ends up in the GoBD archive
const archiveUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: receipts.MAX_RECEIPT_BYTES, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 25 }, defParamCharset: 'utf8' });

/** Expense with the number of its receipts and whether one is missing. */
const WITH_RECEIPTS = `e.*, ${receipts.COUNT_SQL} AS receipt_count, ${receipts.MISSING_SQL} AS receipt_missing`;
const loadExpense = (req, id) => db.get(`SELECT ${WITH_RECEIPTS} FROM expenses e WHERE e.id=? AND e.company_id=?`, id, req.company.id);

/**
 * Show a stored receipt in the browser. The type comes from the content of the file (`receipts.receiptType()`): PDF or
 * picture, never HTML or SVG.
 */
function sendReceipt(res, file) {
  if (!file) return res.status(404).json({ error: 'Receipt not found' });
  res.setHeader('Content-Type', file.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', contentDisposition('inline', file.filename));
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.content);
}

router.get('/meta', (req, res) => res.json({ categories: CATEGORIES }));

/**
 * Record an incoming e-invoice (XRechnung as UBL/CII, ZUGFeRD/Factur-X PDF) as an expense. `?dry_run=1` returns only
 * the preview (data read, notes, vendor assigned, duplicate). When recording: create the vendor if unknown; expense
 * with
 * invoice number and e-invoice data; original unchanged into the GoBD archive – all in one transaction
 * (`src/expenseEinvoice.js`, also used by the automatic mailbox fetching).
 */
router.post('/einvoice', archiveUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  const b = req.body || {};
  const inv = parseEinvoice(req.file.buffer, req.company);
  const preview = await einvoiceExpense.preview(req.company.id, inv, b);
  if (req.query.dry_run === '1' || req.query.dry_run === 'true') return res.json({ data: preview });
  if (preview.duplicate) return res.status(409).json({ error: `This invoice has already been recorded as an expense (expense #${preview.duplicate.id}).`, data: preview });

  const vendor = preview.vendor.id ? preview.vendor : null;
  let result;
  try {
    result = await einvoiceExpense.record(req.company, req.user.id, inv, b, req.file, { vendor });
  } catch (e) {
    if (e.status === 409) return res.status(409).json({ error: e.message, data: preview });
    throw e;
  }
  res.status(201).json({
    data: {
      expense: result.expense,
      vendor: { id: result.vendor_id, name: result.vendor ? result.vendor.name : inv.seller.name, created: result.created_vendor },
      warnings: inv.warnings,
    },
  });
});

/** Original of the e-invoice recorded as an expense, from the GoBD archive (unchanged, as received). */
router.get('/:id/einvoice', async (req, res) => {
  const e = await db.get('SELECT id, einvoice FROM expenses WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!e || !e.einvoice) return res.status(404).json({ error: 'No e-invoice for this expense' });
  const row = await db.get(
    `SELECT pdf FROM archive_documents WHERE company_id=? AND entity='expense' AND entity_id=? AND pdf IS NOT NULL ORDER BY version LIMIT 1`,
    req.company.id,
    e.id
  );
  if (!row) return res.status(404).json({ error: 'Original not found in the archive' });
  const o = e.einvoice.original || {};
  res.setHeader('Content-Type', o.mime === 'application/pdf' ? 'application/pdf' : 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', o.filename || `e-rechnung-${e.id}`));
  res.send(row.pdf);
});

/* --- Drafts from the mailbox: files that nobody has booked yet (src/expenseDrafts.js) --- */

router.get('/drafts', async (req, res) => {
  res.json({ data: await drafts.list(req.company.id) });
});

router.get('/drafts/:id/files/:fileId', async (req, res) => {
  sendReceipt(res, await drafts.loadFile(req.company.id, req.params.id, req.params.fileId));
});

/** Record the expense and archive the chosen files as its receipts. */
router.post('/drafts/:id/accept', async (req, res) => {
  const id = await drafts.accept(req.company, req.user.id, req.params.id, req.body || {});
  res.status(201).json({ data: await loadExpense(req, id) });
});

router.delete('/drafts/:id', async (req, res) => {
  await drafts.dismiss(req.company, req.user.id, req.params.id);
  res.json({ ok: true });
});

/* --- Receipts of an expense (src/expenseReceipts.js) --- */

router.get('/:id/receipts', async (req, res) => {
  await assertOwned(req.company.id, { expense: req.params.id });
  res.json({ data: await receipts.list(req.company.id, req.params.id) });
});

router.post('/:id/receipts', archiveUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  const file = req.file;
  res.status(201).json({ data: await db.tx((t) => receipts.add(t, req.company, req.user.id, req.params.id, file)) });
});

router.get('/:id/receipts/:receiptId', async (req, res) => {
  sendReceipt(res, await receipts.load(req.company.id, req.params.id, req.params.receiptId));
});

/** Takes the receipt off the expense; the file stays in the archive. */
router.delete('/:id/receipts/:receiptId', async (req, res) => {
  await receipts.remove(req.company, req.user.id, req.params.id, req.params.receiptId);
  res.json({ ok: true });
});

router.get('/', async (req, res) => {
  const { q = '', category = '', client_id = '', from = '', to = '', billable = '', receipt = '', rate = '' } = req.query;
  const params = [req.company.id];
  let where = 'e.company_id = ?';
  if (category) {
    where += ' AND e.category = ?';
    params.push(category);
  }
  if (client_id) {
    where += ' AND e.client_id = ?';
    params.push(client_id);
  }
  if (billable !== '') {
    where += ' AND e.billable = ?';
    params.push(billable === 'true' || billable === '1');
  }
  if (rate === 'missing') where += ` AND ${EXPENSE_NO_RATE}`;
  if (receipt === 'missing') where += ` AND ${receipts.MISSING_SQL}`;
  if (from) {
    where += ' AND e.expense_date >= ?';
    params.push(from);
  }
  if (to) {
    where += ' AND e.expense_date <= ?';
    params.push(to);
  }
  if (q) {
    where += ' AND (e.vendor ILIKE ? OR e.notes ILIKE ? OR e.category ILIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  const since = await updatedSince(req, 'e.updated_at');
  where += since.sql;
  params.push(...since.params);
  const pagination = parsePagination(req.query);
  const join = `FROM expenses e LEFT JOIN clients c ON c.id = e.client_id`;
  const base = `SELECT ${WITH_RECEIPTS}, c.name AS client_name ${join} WHERE ${where} ORDER BY e.expense_date DESC, e.id DESC`;
  const countSql = `SELECT COUNT(*) AS n ${join} WHERE ${where}`;
  const { rows, total: count, limit, offset } = await fetchPage(base, countSql, params, pagination);
  // In the company currency; `without_rate`: expenses missing in the sum because nobody entered what they cost in it
  const sum = await db.get(`SELECT COALESCE(SUM(${EXPENSE_AMOUNT}),0) AS s, COUNT(*) FILTER (WHERE ${EXPENSE_NO_RATE}) AS n ${join} WHERE ${where}`, ...params);
  res.json({ data: rows, total: round(sum.s), without_rate: Number(sum.n), count, limit, offset, ...serverTimeField(since) });
});

router.post('/', async (req, res) => {
  const id = await db.tx((t) => createExpense(t, req.company, req.user.id, req.body || {}));
  res.status(201).json({ data: await loadExpense(req, id) });
});

router.put('/:id', async (req, res) => {
  const e = await db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!e) return res.status(404).json({ error: 'Expense not found' });
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id });
  const payment = paymentColumns(b.payment_date);
  const vat = readVatCase(b, e);
  const method = paymentMethod(b.payment_method);
  const map = {
    client_id: () => b.client_id || null,
    vendor: () => b.vendor,
    category: () => b.category,
    amount: () => round(b.amount),
    tax_amount: () => round(b.tax_amount),
    expense_date: () => b.expense_date,
    currency: () => b.currency,
    notes: () => b.notes,
    billable: () => !!b.billable,
    no_receipt: () => !!b.no_receipt,
    document_number: () => String(b.document_number ?? '').trim(),
    vat_case: () => vat.vat_case,
    vat_case_rate: () => vat.vat_case_rate,
  };
  const cols = Object.keys(map).filter((f) => b[f] !== undefined);
  // The converted amount belongs to amount and currency: once one of them changes, it has to be given again
  const amount = b.amount !== undefined ? round(b.amount) : e.amount;
  const currency = b.currency !== undefined ? b.currency : e.currency;
  if (b.base_amount !== undefined || (e.base_amount !== null && (amount !== e.amount || isForeign(e.currency, currency)))) {
    const base = readBaseAmount(req.company.currency, { amount, currency }, b.base_amount);
    map.base_amount = () => base;
    cols.push('base_amount');
  }
  // Both columns belong together: a new case brings its rate, an ordinary receipt has none
  if (b.vat_case !== undefined && b.vat_case_rate === undefined) cols.push('vat_case_rate');
  // Paying an open document is a posting of its own, like a payment on an invoice: only the day of payment must be open
  if (cols.length || !payment) {
    assertPeriodOpen(req.company, e.expense_date);
    assertPeriodOpen(req.company, b.expense_date);
  }
  // The day that counts so far, without a statement the document date: a payment never leaves the locked period
  const paidBefore = paidOn(e);
  if (paidBefore) assertPeriodOpen(req.company, paidBefore);
  // Belongs to the payment, like its day
  if (b.payment_method !== undefined) {
    map.payment_method = () => method;
    cols.push('payment_method');
  }
  if (payment) {
    if (payment.payment_date) assertPeriodOpen(req.company, payment.payment_date);
    map.payment_date = () => payment.payment_date;
    map.payment_open = () => payment.payment_open;
    cols.push('payment_date', 'payment_open');
  }
  if (cols.length) {
    // Conflict check (If-Match / expected_updated_at): update only if the state still matches (ADR-0011)
    const ver = versionClause(req);
    await db.tx(async (t) => {
      const result = await t.run(
        `UPDATE expenses SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND company_id=?${ver.sql}`,
        ...cols.map((c) => map[c]()),
        e.id,
        req.company.id,
        ...ver.params
      );
      if (!result.changes) {
        await resolveStaleUpdate(() => t.get('SELECT * FROM expenses WHERE id=? AND company_id=?', e.id, req.company.id), 'Expense not found');
      }
      await cashBook.syncExpense(t, req.company.id, req.user.id, e.id, e);
      await assets.assertCovered(t, req.company, e.id);
      await log(req.company.id, req.user.id, 'expense', e.id, 'updated', `Ausgabe geändert (${cols.join(', ')})`, t);
    });
  } else {
    assertVersion(req, e);
  }
  res.json({ data: await loadExpense(req, e.id) });
});

router.delete('/:id', async (req, res) => {
  const e = await db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!e) return res.status(404).json({ error: 'Expense not found' });
  assertPeriodOpen(req.company, e.expense_date);
  if (e.payment_date) assertPeriodOpen(req.company, e.payment_date);
  await db.tx(async (t) => {
    // Expense, company, archive, log: the order everywhere (src/cashBook.js, src/expenseReceipts.js)
    await t.get('SELECT id FROM expenses WHERE id=? AND company_id=? FOR UPDATE', e.id, req.company.id);
    await cashBook.lockCompany(t, req.company.id);
    await assets.assertExpenseFree(t, req.company, e.id);
    // Incoming invoice or receipt in the archive: note the deletion as an archive version of its own (the original stays in
    // the archive); if the note fails, nothing is deleted
    if (e.einvoice || (await receipts.everArchived(req.company.id, e.id, t))) await archive.archiveDeletion(req.company, 'expense', e, req.user.id, t);
    await t.run('DELETE FROM expenses WHERE id=? AND company_id=?', e.id, req.company.id);
    await cashBook.syncExpense(t, req.company.id, req.user.id, e.id);
    await log(req.company.id, req.user.id, 'expense', e.id, 'deleted', `Ausgabe gelöscht`, t);
  });
  res.json({ ok: true });
});

module.exports = Object.assign(router, { CATEGORIES });
