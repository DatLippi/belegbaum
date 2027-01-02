'use strict';

const express = require('express');
const db = require('../db');
const { round, log, businessToday } = require('../utils');
const { INV_SIGN, ISSUED, NOT_LEGACY, NOT_PROFORMA, OPEN, SUMS, OPEN_ITEMS, receiptsByMonth } = require('../invoiceAmounts');
const { toCsv } = require('../exports');
const { contentDisposition } = require('../http');
const builder = require('../reportBuilder');
const { legacyInvoices, vatSummary } = require('../taxReport');
const { cashBasis } = require('../cashBasis');
const { EXPENSE_AMOUNT, EXPENSE_NO_RATE, EXPENSE_TAX, INVOICE_NO_RATE, withoutRate } = require('../companyCurrency');
const { creditsTaxedElsewhere, invoicesTaxedElsewhere, vatMethod, vatReturn, UNCLEAR } = require('../vatReturn');
const { assertCan } = require('../permissions');
const review = require('../updateReview');
const router = express.Router();

/* ------------------------------------------------------------------
 * Report builder (custom reports)
 *
 * Rights: for the module "reports" the mount in `server.js` requires the read right for GET, otherwise the write
 * right. Exception (explicitly released there): `POST /builder/run` and `POST /saved/:id/run` are purely reading
 * functions (POST only because of the definition body) and need only the read right. Saving, changing and
 * deleting still need the write right.
 * ---------------------------------------------------------------- */

/** Interface language of the user (ADR-0008) for report builder labels. */
const uiLocale = (req) => (req.user && req.user.locale === 'en' ? 'en' : 'de');

/** Result as a response: JSON (paginated) or CSV download. */
function sendResult(req, res, result, filename) {
  if (req.query.format === 'csv') {
    const cols = result.columns.map((c) => ({ label: c.label, value: (r) => r[c.key] }));
    const rows = result.rows.slice();
    if (result.totals) {
      const first = result.columns.find((c) => c.role === 'metric');
      const totalRow = { [result.columns[0].key]: uiLocale(req) === 'en' ? 'Total' : 'Gesamt' };
      for (const c of result.columns) if (c.role === 'metric') totalRow[c.key] = result.totals[c.key];
      if (first) rows.push(totalRow);
    }
    const name = String(filename || 'auswertung').slice(0, 80).trim() || 'auswertung';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `${name}.csv`));
    return res.send(toCsv(cols, rows));
  }
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const rawLimit = parseInt(req.query.limit, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, builder.MAX_ROWS) : result.rows.length || 1;
  res.json({
    data: result.rows.slice(offset, offset + limit),
    total: result.rows.length,
    limit,
    offset,
    columns: result.columns,
    totals: result.totals,
    skipped: result.skipped,
    truncated: result.truncated,
    mode: result.mode,
    definition: result.definition,
    currency: req.company.currency,
  });
}

/**
 * The report builder delivers row data: in addition to "Berichte" every data source needs a read right for its module.
 * @param {any} req
 * @param {any} definition
 */
function assertEntityReadable(req, definition) {
  const entity = definition && typeof definition === 'object' ? definition.entity : null;
  const mod = builder.ENTITY_MODULE[entity];
  if (mod) assertCan(req, mod, 'read');
}

/** Fields, operators and limits per data source (for the interface; only sources with a read right). */
router.get('/builder/meta', (req, res) => {
  res.json({ data: { ...builder.describe(uiLocale(req), req.can), currency: req.company.currency } });
});

/** Run a definition (the read right is enough, see above). `?format=csv` returns a download. */
router.post('/builder/run', async (req, res) => {
  const input = req.body && req.body.definition !== undefined ? req.body.definition : req.body;
  assertEntityReadable(req, input);
  const result = await builder.runReport(req.company.id, input, { locale: uiLocale(req) });
  sendResult(req, res, result, `auswertung-${result.definition.entity}`);
});

const SAVED_COLS = 'id, name, definition, user_id, created_at, updated_at';

function parseName(body) {
  const name = String((body && body.name) || '').trim();
  if (!name) throw Object.assign(new Error('Please enter a name for the report.'), { status: 400 });
  if (name.length > 100) throw Object.assign(new Error('The name is too long (max. 100 characters).'), { status: 400 });
  return name;
}
const savedConflict = () => Object.assign(new Error('A report with this name already exists.'), { status: 409 });

async function findSaved(req) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return null;
  return db.get(`SELECT ${SAVED_COLS} FROM saved_reports WHERE id=? AND company_id=?`, id, req.company.id);
}

router.get('/saved', async (req, res) => {
  const rows = await db.all(`SELECT ${SAVED_COLS} FROM saved_reports WHERE company_id=? ORDER BY name`, req.company.id);
  res.json({ data: rows, total: rows.length, limit: null, offset: 0 });
});

router.post('/saved', async (req, res) => {
  const name = parseName(req.body);
  const definition = builder.normalizeDefinition(req.body.definition);
  assertEntityReadable(req, definition);
  if (await db.get('SELECT id FROM saved_reports WHERE company_id=? AND name=?', req.company.id, name)) throw savedConflict();
  const count = await db.get('SELECT COUNT(*)::int AS n FROM saved_reports WHERE company_id=?', req.company.id);
  if (count.n >= 200) throw Object.assign(new Error('At most 200 saved reports per company'), { status: 400 });
  const r = await db.run(
    'INSERT INTO saved_reports (company_id, user_id, name, definition) VALUES (?,?,?,?::jsonb)',
    req.company.id,
    req.user.id,
    name,
    JSON.stringify(definition)
  );
  await log(req.company.id, req.user.id, 'report', r.lastInsertRowid, 'created', `Auswertung „${name}“ gespeichert`);
  res.status(201).json({ data: await db.get(`SELECT ${SAVED_COLS} FROM saved_reports WHERE id=?`, r.lastInsertRowid) });
});

router.put('/saved/:id', async (req, res) => {
  const cur = await findSaved(req);
  if (!cur) return res.status(404).json({ error: 'Report not found' });
  const b = req.body || {};
  const name = b.name !== undefined ? parseName(b) : cur.name;
  const definition = b.definition !== undefined ? builder.normalizeDefinition(b.definition) : cur.definition;
  assertEntityReadable(req, definition);
  if (await db.get('SELECT id FROM saved_reports WHERE company_id=? AND name=? AND id<>?', req.company.id, name, cur.id)) throw savedConflict();
  await db.run(
    'UPDATE saved_reports SET name=?, definition=?::jsonb, updated_at=now() WHERE id=? AND company_id=?',
    name,
    JSON.stringify(definition),
    cur.id,
    req.company.id
  );
  await log(req.company.id, req.user.id, 'report', cur.id, 'updated', `Auswertung „${name}“ geändert`);
  res.json({ data: await findSaved(req) });
});

router.delete('/saved/:id', async (req, res) => {
  const cur = await findSaved(req);
  if (!cur) return res.status(404).json({ error: 'Report not found' });
  await db.run('DELETE FROM saved_reports WHERE id=? AND company_id=?', cur.id, req.company.id);
  await log(req.company.id, req.user.id, 'report', cur.id, 'deleted', `Auswertung „${cur.name}“ gelöscht`);
  res.json({ ok: true });
});

/** Run a saved report (the read right is enough). */
router.post('/saved/:id/run', async (req, res) => {
  const cur = await findSaved(req);
  if (!cur) return res.status(404).json({ error: 'Report not found' });
  assertEntityReadable(req, cur.definition);
  const result = await builder.runReport(req.company.id, cur.definition, { locale: uiLocale(req) });
  sendResult(req, res, result, cur.name);
});

/** Profit and loss statement by month for one year: money received by payment date, expenses by document date, gross. */
router.get('/profit-loss', async (req, res) => {
  // Fixed reports read other modules: their read right applies in addition to "reports"
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'payments', 'read');
  assertCan(req, 'expenses', 'read');
  const cid = req.company.id;
  const year = String(req.query.year || businessToday().slice(0, 4));
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);

  const revRows = await db.all(receiptsByMonth("AND to_char(p.payment_date,'YYYY')=?"), cid, year);
  const expRows = await db.all(
    `SELECT to_char(e.expense_date,'YYYY-MM') AS m, COALESCE(SUM(${EXPENSE_AMOUNT}),0) AS v
     FROM expenses e WHERE e.company_id=? AND to_char(e.expense_date,'YYYY')=? GROUP BY 1`,
    cid,
    year
  );
  const revMap = Object.fromEntries(revRows.map((r) => [r.m, r.v]));
  const expMap = Object.fromEntries(expRows.map((r) => [r.m, r.v]));

  const rows = months.map((m) => {
    const revenue = round(revMap[m] || 0);
    const expenses = round(expMap[m] || 0);
    return { month: m, revenue, expenses, profit: round(revenue - expenses) };
  });

  const totals = rows.reduce(
    (a, r) => ({ revenue: round(a.revenue + r.revenue), expenses: round(a.expenses + r.expenses), profit: round(a.profit + r.profit) }),
    { revenue: 0, expenses: 0, profit: 0 }
  );
  const skipped = await withoutRate(cid, {
    payments: { where: "to_char(p.payment_date,'YYYY')=?", params: [year] },
    expenses: { where: "to_char(e.expense_date,'YYYY')=?", params: [year] },
  });
  res.json({ data: { year, months: rows, totals, skipped, currency: req.company.currency } });
});

/**
 * Open items (receivables) by age. Credit notes count negative, in the age bracket of the invoice they settle; what is owed
 * to a client is `current` (`OPEN_ITEMS`). Totals per bracket and grand total via SQL over all open items; the list
 * contains the oldest `limit` documents (default 500, at most 5000), `count` = total number.
 */
router.get('/aged-receivables', async (req, res) => {
  // Fixed reports read other modules: their read right applies in addition to "reports"
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'clients', 'read');
  const cid = req.company.id;
  const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit, 10) || 500));
  // Age against the business date, not against CURRENT_DATE of the database, which mostly runs in UTC
  const today = businessToday();
  const sums = await db.get(
    `WITH ${OPEN_ITEMS}, aged AS (SELECT amount, COALESCE(?::date - age_from, 0) AS age FROM open_items)
     SELECT (SELECT COUNT(*) FROM open_docs) AS count,
            COALESCE(SUM(amount), 0) AS total,
            COALESCE(SUM(amount) FILTER (WHERE age <= 0), 0) AS current,
            COALESCE(SUM(amount) FILTER (WHERE age BETWEEN 1 AND 30), 0) AS d1_30,
            COALESCE(SUM(amount) FILTER (WHERE age BETWEEN 31 AND 60), 0) AS d31_60,
            COALESCE(SUM(amount) FILTER (WHERE age BETWEEN 61 AND 90), 0) AS d61_90,
            COALESCE(SUM(amount) FILTER (WHERE age > 90), 0) AS over90
     FROM aged`,
    cid,
    today
  );
  const invoices = await db.all(
    // Only the columns displayed (no public_token and the like); a credit note stands next to the invoice it settles
    `WITH ${OPEN_ITEMS}
     SELECT i.id, i.number, i.client_id, i.invoice_type, i.is_legacy, i.invoice_date, i.due_date, i.status, ${INV_SIGN} * i.total AS total,
            ${INV_SIGN} * i.balance AS balance, i.currency, i.exchange_rate, c.name AS client_name,
            d.amount > 0 AS receivable, ?::date - CASE WHEN d.settled <> 0 THEN d.settles_from ELSE d.age_from END AS age_days
     FROM allocated d JOIN invoices i ON i.id=d.id JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
     ORDER BY CASE WHEN d.settled <> 0 THEN d.settles_due ELSE d.due_date END NULLS LAST, COALESCE(d.settles_id, i.id), i.id LIMIT ?`,
    cid,
    today,
    limit
  );
  const bucketOf = (days) => (days > 90 ? 'over90' : days > 60 ? 'd61_90' : days > 30 ? 'd31_60' : days > 0 ? 'd1_30' : 'current');
  const rows = invoices.map(({ age_days, receivable, ...inv }) => {
    const days = Number(age_days) || 0;
    return { ...inv, days_overdue: receivable && days > 0 ? days : 0, bucket: bucketOf(days) };
  });
  const buckets = Object.fromEntries(['current', 'd1_30', 'd31_60', 'd61_90', 'over90'].map((k) => [k, round(sums[k])]));
  const skipped = await withoutRate(cid, { invoices: { where: OPEN } });
  res.json({ data: { rows, skipped, buckets, total: round(sums.total), count: Number(sums.count), truncated: Number(sums.count) > rows.length, currency: req.company.currency } });
});

/** Period from `from`/`to`; default: 1 January until today (business date). */
function dateRange(query) {
  const today = businessToday();
  return { from: query.from || `${today.slice(0, 4)}-01-01`, to: query.to || today };
}

/** VAT report: VAT collected per tax rate, with the same amounts as on the invoices (`src/taxReport.js`). */
router.get('/tax-summary', async (req, res) => {
  // Fixed reports read other modules: their read right applies in addition to "reports"
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'expenses', 'read');
  const cid = req.company.id;
  const { from, to } = dateRange(req.query);
  const { rows, cash_discount } = await vatSummary(cid, from, to);
  const expenseTax = round(
    (await db.get(
      // No input tax for the time as a small business (§ 19, § 15 (2) UStG)
      `SELECT COALESCE(SUM(${EXPENSE_TAX}),0) v FROM expenses e WHERE e.company_id=? AND e.expense_date BETWEEN ? AND ?
         AND NOT (?::boolean AND e.expense_date >= COALESCE(?::date, e.expense_date) AND e.expense_date <= COALESCE(?::date, e.expense_date))`,
      cid,
      from,
      to,
      !!req.company.small_business,
      req.company.small_business_from || null,
      req.company.small_business_until || null
    )).v
  );
  const totals = rows.reduce((a, r) => ({ net: round(a.net + r.net), tax: round(a.tax + r.tax) }), { net: 0, tax: 0 });
  // The report goes by invoice date; name the invoices whose VAT belongs to another period
  const elsewhere = await invoicesTaxedElsewhere(req.company, from, to);
  const credits = await creditsTaxedElsewhere(req.company, from, to);
  const side = (issued, list = elsewhere) => {
    const numbers = list.filter((i) => i.issued === issued).map((i) => i.number);
    return { count: numbers.length, numbers: numbers.slice(0, 10) };
  };
  const other_period = { issued: side(true), supplied: side(false), credited: side(true, credits), refunded: side(false, credits) };
  const legacy = await legacyInvoices(cid, from, to);
  const skipped = await withoutRate(cid, {
    invoices: { where: `${ISSUED} AND ${NOT_LEGACY} AND i.invoice_date BETWEEN ? AND ?`, params: [from, to] },
    payments: { where: "i.status NOT IN ('cancelled','draft') AND p.cash_discount > 0 AND p.payment_date BETWEEN ? AND ?", params: [from, to] },
    expenses: { where: 'e.tax_amount <> 0 AND e.expense_date BETWEEN ? AND ?', params: [from, to] },
  });
  res.json({ data: { from, to, rows, totals, skipped, cash_discount, expenseTax, method: vatMethod(req.company, from, to), other_period, legacy, currency: req.company.currency } });
});

/** CSV columns of the cash basis report: one row per amount, so that every line of the form can be traced. */
const CASH_BASIS_COLUMNS = [
  { de: 'Zahlungsdatum', en: 'Payment date', key: 'date' },
  { de: 'Art', en: 'Type', value: (r, en) => (r.type === 'payment' ? (en ? 'Receipt' : 'Einnahme') : r.type === 'asset' ? (en ? 'Asset' : 'Anlage') : en ? 'Expense' : 'Ausgabe') },
  { de: 'Beleg', en: 'Document', key: 'number' },
  { de: 'Name', en: 'Name', key: 'name' },
  { de: 'Kategorie', en: 'Category', key: 'category' },
  { de: 'Zeile Anlage EÜR', en: 'Line of Anlage EÜR', value: (r) => r.line || '' },
  { de: 'Kennzahl', en: 'Field code', value: (r) => (r.code === 'unassigned' ? '' : r.code) },
  { de: 'Betrag', en: 'Amount', value: (r) => r.amount.toFixed(2) },
  { de: 'Davon nicht steuerbar', en: 'Of which not taxable', value: (r) => (r.not_taxable ? r.not_taxable.toFixed(2) : '') },
  { de: 'Nicht abziehbar', en: 'Not deductible', value: (r) => (r.non_deductible ? r.non_deductible.toFixed(2) : '') },
];

/**
 * Overview for the cash basis accounting (EÜR) of one calendar year by payment date and line of the official form
 * (`src/cashBasis.js`). Only when switched on in the settings. `?format=csv` lists the single amounts.
 */
router.get('/cash-basis', async (req, res) => {
  // Fixed reports read other modules: their read right applies in addition to "reports"
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'payments', 'read');
  assertCan(req, 'expenses', 'read');
  if (!req.company.cash_basis_report) return res.status(409).json({ error: 'The cash basis report is switched off. You can switch it on in the settings of the company.' });
  const year = String(req.query.year || businessToday().slice(0, 4));
  if (!/^20\d\d$/.test(year)) return res.status(400).json({ error: 'Invalid year' });
  const { entries, ...report } = await cashBasis(req.company, Number(year));
  if (req.query.format === 'csv') {
    const en = uiLocale(req) === 'en';
    const columns = CASH_BASIS_COLUMNS.map((c) => ({ label: en ? c.en : c.de, value: (r) => (c.key ? r[c.key] : c.value(r, en)) }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition('attachment', en ? `cash-basis-${year}.csv` : `euer-${year}.csv`));
    return res.send(toCsv(columns, entries));
  }
  res.json({ data: { ...report, currency: req.company.currency } });
});

/** CSV columns of the figures for the advance VAT return: one row per document and field code. */
const VAT_RETURN_TYPES = { invoice: ['Rechnung', 'Invoice'], credit: ['Gutschrift', 'Credit note'], expense: ['Ausgabe', 'Expense'] };
const VAT_RETURN_COLUMNS = [
  { de: 'Datum', en: 'Date', key: 'date' },
  { de: 'Art', en: 'Type', value: (r, en) => VAT_RETURN_TYPES[r.type][en ? 1 : 0] },
  { de: 'Beleg', en: 'Document', key: 'number' },
  { de: 'Name', en: 'Name', key: 'name' },
  { de: 'Kennzahl', en: 'Field code', value: (r, en) => (r.code !== UNCLEAR ? r.code : en ? 'unclear' : 'offen') },
  { de: 'Steuersatz', en: 'VAT rate', value: (r) => (r.rate === null ? '' : r.rate) },
  { de: 'Bemessungsgrundlage', en: 'Tax base', value: (r) => (r.net === null ? '' : r.net.toFixed(2)) },
  { de: 'Steuer', en: 'Tax', value: (r) => r.tax.toFixed(2) },
];

/**
 * Figures for the advance VAT return of a month or quarter (`src/vatReturn.js`). Only when switched on in the settings.
 * `?format=csv` lists the single documents.
 */
router.get('/vat-return', async (req, res) => {
  // Fixed reports read other modules: their read right applies in addition to "reports"
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'payments', 'read');
  assertCan(req, 'expenses', 'read');
  if (!req.company.vat_return_report) return res.status(409).json({ error: 'The figures for the advance VAT return are switched off. You can switch them on in the settings of the company.' });
  const { entries, ...report } = await vatReturn(req.company, req.query.period || businessToday().slice(0, 7));
  if (req.query.format === 'csv') {
    const en = uiLocale(req) === 'en';
    const columns = VAT_RETURN_COLUMNS.map((c) => ({ label: en ? c.en : c.de, value: (r) => (c.key ? r[c.key] : c.value(r, en)) }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition('attachment', en ? `vat-return-${report.period}.csv` : `voranmeldung-${report.period}.csv`));
    return res.send(toCsv(columns, entries));
  }
  res.json({ data: { ...report, currency: 'EUR' } });
});

/**
 * Revenue per client: issued invoices less credit notes; `invoice_count` without credit notes. Without invoices from another
 * program: their revenue is in its reports.
 */
router.get('/sales-by-client', async (req, res) => {
  // Fixed reports read other modules: their read right applies in addition to "reports"
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'clients', 'read');
  const cid = req.company.id;
  const { from, to } = dateRange(req.query);
  const rows = (
    await db.all(
      `SELECT c.id, c.name, COUNT(*) FILTER (WHERE COALESCE(i.invoice_type,'invoice')='invoice') AS invoice_count, ${SUMS}
       FROM clients c JOIN invoices i ON i.client_id=c.id AND i.company_id=c.company_id AND i.status NOT IN ('draft','cancelled')
         AND ${NOT_LEGACY} AND NOT ${INVOICE_NO_RATE} AND i.invoice_date BETWEEN ? AND ?
       WHERE c.company_id=? GROUP BY c.id, c.name
       HAVING COUNT(*) FILTER (WHERE i.invoice_type IS DISTINCT FROM 'proforma') > 0 OR SUM(i.amount_paid) <> 0
       ORDER BY total DESC, c.id`,
      from,
      to,
      cid
    )
  ).map((r) => ({ ...r, total: round(r.total), paid: round(r.paid), balance: round(r.balance) }));
  const skipped = await withoutRate(cid, { invoices: { where: `i.status NOT IN ('draft','cancelled') AND (${NOT_PROFORMA} OR i.amount_paid <> 0) AND ${NOT_LEGACY} AND i.invoice_date BETWEEN ? AND ?`, params: [from, to] } });
  res.json({ data: { from, to, rows, skipped, currency: req.company.currency } });
});

/** Expenses per category. */
router.get('/expenses-by-category', async (req, res) => {
  // Fixed reports read other modules: their read right applies in addition to "reports"
  assertCan(req, 'expenses', 'read');
  const cid = req.company.id;
  const { from, to } = dateRange(req.query);
  const rows = (
    await db.all(
      `SELECT COALESCE(NULLIF(e.category,''),'Ohne Kategorie') AS category, COUNT(*) AS count, COALESCE(SUM(${EXPENSE_AMOUNT}),0) AS total
       FROM expenses e WHERE e.company_id=? AND NOT ${EXPENSE_NO_RATE} AND e.expense_date BETWEEN ? AND ?
       GROUP BY COALESCE(NULLIF(e.category,''),'Ohne Kategorie') ORDER BY total DESC`,
      cid,
      from,
      to
    )
  ).map((r) => ({ ...r, total: round(r.total) }));
  const total = round(rows.reduce((s, r) => s + r.total, 0));
  const skipped = await withoutRate(cid, { expenses: { where: 'e.expense_date BETWEEN ? AND ?', params: [from, to] } });
  res.json({ data: { from, to, rows, total, skipped, currency: req.company.currency } });
});

/** After an update: which figures of the past have changed or are still wrong (`src/updateReview.js`). */
router.get('/update-review', async (req, res) => res.json({ data: await review.updateReview(req.company, req.can) }));

/** Only the number of points, for the note on the dashboard. */
router.get('/update-review/summary', async (req, res) => res.json({ data: await review.summary(req.company, req.can) }));

router.put('/update-review/:check', async (req, res) => {
  const { done } = req.body || {};
  if (typeof done !== 'boolean') return res.status(400).json({ error: 'Please state with `done` whether the point is settled.' });
  if (!(await review.setDone(req.company, req.can, req.user.id, req.params.check, done))) return res.status(404).json({ error: 'Point not found' });
  res.json({ data: { id: req.params.check, done } });
});

/** Activity log. */
// Activity log = log texts of all modules → like the GoBD log only with the read right "Archiv & GoBD"
router.get('/activity', async (req, res) => {
  assertCan(req, 'audit', 'read');
  const rows = await db.all('SELECT * FROM activity_log WHERE company_id=? ORDER BY id DESC LIMIT 100', req.company.id);
  res.json({ data: rows });
});

module.exports = router;
