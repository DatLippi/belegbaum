'use strict';

const express = require('express');
const multer = require('multer');
const db = require('../db');
const { round, log, assertPeriodOpen, businessToday } = require('../utils');
const { parsePagination, fetchPage } = require('../pagination');
const { assertOwned } = require('../ownership');
const { contentDisposition } = require('../http');
const archive = require('../archive');
const { parseEinvoice } = require('../einvoiceImport');
const einvoiceExpense = require('../expenseEinvoice');
const { CATEGORIES, paymentColumns, paidOn } = require('../expensePayment');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { versionClause, resolveStaleUpdate, assertVersion } = require('../concurrency');

// E-invoices come as XML or PDF; keep them in memory, the original ends up in the GoBD archive
const einvoiceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 25 }, defParamCharset: 'utf8' });

router.get('/meta', (req, res) => res.json({ categories: CATEGORIES }));

/**
 * Record an incoming e-invoice (XRechnung as UBL/CII, ZUGFeRD/Factur-X PDF) as an expense. `?dry_run=1` returns only
 * the preview (data read, notes, vendor assigned, duplicate). When recording: create the vendor if unknown; expense
 * with
 * invoice number and e-invoice data; original unchanged into the GoBD archive – all in one transaction
 * (`src/expenseEinvoice.js`, also used by the automatic mailbox fetching).
 */
router.post('/einvoice', einvoiceUpload.single('file'), async (req, res) => {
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

router.get('/', async (req, res) => {
  const { q = '', category = '', client_id = '', from = '', to = '', billable = '' } = req.query;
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
  const base = `SELECT e.*, c.name AS client_name ${join} WHERE ${where} ORDER BY e.expense_date DESC, e.id DESC`;
  const countSql = `SELECT COUNT(*) AS n ${join} WHERE ${where}`;
  const { rows, total: count, limit, offset } = await fetchPage(base, countSql, params, pagination);
  const sum = await db.get(`SELECT COALESCE(SUM(e.amount),0) AS s ${join} WHERE ${where}`, ...params);
  res.json({ data: rows, total: round(sum.s), count, limit, offset, ...serverTimeField(since) });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.amount) return res.status(400).json({ error: 'Amount is required' });
  await assertOwned(req.company.id, { client: b.client_id });
  const data = {
    client_id: b.client_id || null,
    vendor: b.vendor || '',
    category: b.category || '',
    amount: round(b.amount),
    tax_amount: round(b.tax_amount),
    expense_date: b.expense_date || businessToday(),
    currency: b.currency || req.company.currency || 'EUR',
    notes: b.notes || '',
    billable: !!b.billable,
    document_number: typeof b.document_number === 'string' ? b.document_number.trim() : '',
  };
  const payment = paymentColumns(b.payment_date) || { payment_date: null, payment_open: false };
  assertPeriodOpen(req.company, data.expense_date);
  if (payment.payment_date) assertPeriodOpen(req.company, payment.payment_date);
  const info = await db.run(
    `INSERT INTO expenses (company_id, client_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable, document_number, payment_date, payment_open)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    req.company.id,
    data.client_id,
    data.vendor,
    data.category,
    data.amount,
    data.tax_amount,
    data.expense_date,
    data.currency,
    data.notes,
    data.billable,
    data.document_number,
    payment.payment_date,
    payment.payment_open
  );
  await log(req.company.id, req.user.id, 'expense', info.lastInsertRowid, 'created', `Ausgabe über ${round(b.amount)} erfasst`);
  res.status(201).json({ data: await db.get('SELECT * FROM expenses WHERE id=?', info.lastInsertRowid) });
});

router.put('/:id', async (req, res) => {
  const e = await db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!e) return res.status(404).json({ error: 'Expense not found' });
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id });
  const payment = paymentColumns(b.payment_date);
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
    document_number: () => String(b.document_number ?? '').trim(),
  };
  const cols = Object.keys(map).filter((f) => b[f] !== undefined);
  // Paying an open document is a posting of its own, like a payment on an invoice: only the day of payment must be open
  if (cols.length || !payment) {
    assertPeriodOpen(req.company, e.expense_date);
    assertPeriodOpen(req.company, b.expense_date);
  }
  // The day that counts so far, without a statement the document date: a payment never leaves the locked period
  const paidBefore = paidOn(e);
  if (paidBefore) assertPeriodOpen(req.company, paidBefore);
  if (payment) {
    if (payment.payment_date) assertPeriodOpen(req.company, payment.payment_date);
    map.payment_date = () => payment.payment_date;
    map.payment_open = () => payment.payment_open;
    cols.push('payment_date', 'payment_open');
  }
  if (cols.length) {
    // Conflict check (If-Match / expected_updated_at): update only if the state still matches (ADR-0011)
    const ver = versionClause(req);
    const result = await db.run(
      `UPDATE expenses SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND company_id=?${ver.sql}`,
      ...cols.map((c) => map[c]()),
      e.id,
      req.company.id,
      ...ver.params
    );
    if (!result.changes) {
      await resolveStaleUpdate(() => db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', e.id, req.company.id), 'Expense not found');
    }
    await log(req.company.id, req.user.id, 'expense', e.id, 'updated', `Ausgabe geändert (${cols.join(', ')})`);
  } else {
    assertVersion(req, e);
  }
  res.json({ data: await db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', e.id, req.company.id) });
});

router.delete('/:id', async (req, res) => {
  const e = await db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!e) return res.status(404).json({ error: 'Expense not found' });
  assertPeriodOpen(req.company, e.expense_date);
  if (e.payment_date) assertPeriodOpen(req.company, e.payment_date);
  // Incoming invoice: note the deletion beforehand as an archive version of its own (the original stays in the
  // archive);
  // if the note fails, nothing is deleted
  if (e.einvoice) await archive.archiveDeletion(req.company, 'expense', e, req.user.id);
  await db.run('DELETE FROM expenses WHERE id=? AND company_id=?', e.id, req.company.id);
  await log(req.company.id, req.user.id, 'expense', e.id, 'deleted', `Ausgabe gelöscht`);
  res.json({ ok: true });
});

module.exports = Object.assign(router, { CATEGORIES });
