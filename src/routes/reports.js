'use strict';

const express = require('express');
const db = require('../db');
const { round, log, businessToday } = require('../utils');
const { toCsv } = require('../exports');
const { contentDisposition } = require('../http');
const builder = require('../reportBuilder');
const { assertCan } = require('../permissions');
const router = express.Router();

/* ------------------------------------------------------------------
 * Report-Builder (eigene Auswertungen)
 *
 * Rechte: Der Mount in `server.js` verlangt für das Modul „reports“ bei GET Lese-, sonst Schreibrecht.
 * Ausnahme (dort ausdrücklich freigegeben): `POST /builder/run` und `POST /saved/:id/run` sind reine
 * Lesefunktionen (POST nur wegen des Definitions-Bodys) und brauchen nur Leserecht. Speichern,
 * Ändern und Löschen bleiben Schreibrecht.
 * ---------------------------------------------------------------- */

/** Oberflächensprache des Benutzers (ADR-0008) für Report-Builder-Beschriftungen. */
const uiLocale = (req) => (req.user && req.user.locale === 'en' ? 'en' : 'de');

/** Ergebnis als Antwort: JSON (paginiert) oder CSV-Download. */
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
    truncated: result.truncated,
    mode: result.mode,
    definition: result.definition,
    currency: req.company.currency,
  });
}

/**
 * Der Report-Builder liefert Zeilendaten: zusätzlich zu „Berichte“ braucht jede Datenquelle Leserecht auf ihr Modul.
 * @param {any} req
 * @param {any} definition
 */
function assertEntityReadable(req, definition) {
  const entity = definition && typeof definition === 'object' ? definition.entity : null;
  const mod = builder.ENTITY_MODULE[entity];
  if (mod) assertCan(req, mod, 'read');
}

/** Felder, Operatoren und Grenzen je Datenquelle (für die Oberfläche; nur Quellen mit Leserecht). */
router.get('/builder/meta', (req, res) => {
  res.json({ data: { ...builder.describe(uiLocale(req), req.can), currency: req.company.currency } });
});

/** Definition ausführen (Leserecht genügt, siehe oben). `?format=csv` liefert einen Download. */
router.post('/builder/run', async (req, res) => {
  const input = req.body && req.body.definition !== undefined ? req.body.definition : req.body;
  assertEntityReadable(req, input);
  const result = await builder.runReport(req.company.id, input, { locale: uiLocale(req) });
  sendResult(req, res, result, `auswertung-${result.definition.entity}`);
});

const SAVED_COLS = 'id, name, definition, user_id, created_at, updated_at';

function parseName(body) {
  const name = String((body && body.name) || '').trim();
  if (!name) throw Object.assign(new Error('Bitte einen Namen für die Auswertung angeben.'), { status: 400 });
  if (name.length > 100) throw Object.assign(new Error('Der Name ist zu lang (max. 100 Zeichen).'), { status: 400 });
  return name;
}
const savedConflict = () => Object.assign(new Error('Eine Auswertung mit diesem Namen existiert bereits.'), { status: 409 });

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
  if (count.n >= 200) throw Object.assign(new Error('Höchstens 200 gespeicherte Auswertungen je Firma'), { status: 400 });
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
  if (!cur) return res.status(404).json({ error: 'Auswertung nicht gefunden' });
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
  if (!cur) return res.status(404).json({ error: 'Auswertung nicht gefunden' });
  await db.run('DELETE FROM saved_reports WHERE id=? AND company_id=?', cur.id, req.company.id);
  await log(req.company.id, req.user.id, 'report', cur.id, 'deleted', `Auswertung „${cur.name}“ gelöscht`);
  res.json({ ok: true });
});

/** Gespeicherte Auswertung ausführen (Leserecht genügt). */
router.post('/saved/:id/run', async (req, res) => {
  const cur = await findSaved(req);
  if (!cur) return res.status(404).json({ error: 'Auswertung nicht gefunden' });
  assertEntityReadable(req, cur.definition);
  const result = await builder.runReport(req.company.id, cur.definition, { locale: uiLocale(req) });
  sendResult(req, res, result, cur.name);
});

/** Gewinn- und Verlustrechnung nach Monaten für ein Jahr. */
router.get('/profit-loss', async (req, res) => {
  // Feste Berichte lesen fremde Module: deren Leserecht gilt zusätzlich zu „reports“
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'expenses', 'read');
  const cid = req.company.id;
  const year = String(req.query.year || businessToday().slice(0, 4));
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);

  const revRows = await db.all(
    `SELECT to_char(invoice_date,'YYYY-MM') AS m, COALESCE(SUM(amount_paid * exchange_rate),0) AS v
     FROM invoices WHERE company_id=? AND status!='cancelled' AND to_char(invoice_date,'YYYY')=?
     GROUP BY 1`,
    cid,
    year
  );
  const expRows = await db.all(
    `SELECT to_char(expense_date,'YYYY-MM') AS m, COALESCE(SUM(amount),0) AS v
     FROM expenses WHERE company_id=? AND to_char(expense_date,'YYYY')=? GROUP BY 1`,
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
  res.json({ data: { year, months: rows, totals, currency: req.company.currency } });
});

const AGED_OPEN = "i.company_id=? AND i.status NOT IN ('draft','cancelled','paid') AND i.balance > 0";
// Alter gegen das Geschäftsdatum (`d.today` aus TODAY_JOIN), nicht gegen CURRENT_DATE der meist in UTC laufenden DB.
const TODAY_JOIN = 'CROSS JOIN (SELECT ?::date AS today) d';
const AGE = '(d.today - COALESCE(i.due_date, i.invoice_date))';

/**
 * Offene Posten (Forderungen) nach Alter. Summen je Stufe und Gesamtsumme per SQL über alle offenen Posten;
 * die Liste enthält die ältesten `limit` Posten (Standard 500, höchstens 5000), `count` = Anzahl insgesamt.
 */
router.get('/aged-receivables', async (req, res) => {
  // Feste Berichte lesen fremde Module: deren Leserecht gilt zusätzlich zu „reports“
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'clients', 'read');
  const cid = req.company.id;
  const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit, 10) || 500));
  const today = businessToday();
  const sums = await db.get(
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1)), 0) AS total,
            COALESCE(SUM(i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1)) FILTER (WHERE ${AGE} <= 0), 0) AS current,
            COALESCE(SUM(i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1)) FILTER (WHERE ${AGE} BETWEEN 1 AND 30), 0) AS d1_30,
            COALESCE(SUM(i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1)) FILTER (WHERE ${AGE} BETWEEN 31 AND 60), 0) AS d31_60,
            COALESCE(SUM(i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1)) FILTER (WHERE ${AGE} BETWEEN 61 AND 90), 0) AS d61_90,
            COALESCE(SUM(i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1)) FILTER (WHERE ${AGE} > 90), 0) AS over90
     FROM invoices i ${TODAY_JOIN} WHERE ${AGED_OPEN}`,
    today,
    cid
  );
  const invoices = await db.all(
    // Nur die angezeigten Spalten (kein public_token u. Ä.)
    `SELECT i.id, i.number, i.client_id, i.invoice_date, i.due_date, i.status, i.total, i.balance, i.currency, i.exchange_rate,
            c.name AS client_name, ${AGE} AS age_days
     FROM invoices i JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id ${TODAY_JOIN}
     WHERE ${AGED_OPEN}
     ORDER BY i.due_date NULLS LAST, i.id LIMIT ?`,
    today,
    cid,
    limit
  );
  const bucketOf = (days) => (days > 90 ? 'over90' : days > 60 ? 'd61_90' : days > 30 ? 'd31_60' : days > 0 ? 'd1_30' : 'current');
  const rows = invoices.map(({ age_days, ...inv }) => {
    const days = Number(age_days) || 0;
    return { ...inv, days_overdue: days > 0 ? days : 0, bucket: bucketOf(days) };
  });
  const buckets = Object.fromEntries(['current', 'd1_30', 'd31_60', 'd61_90', 'over90'].map((k) => [k, round(sums[k])]));
  res.json({ data: { rows, buckets, total: round(sums.total), count: Number(sums.count), truncated: Number(sums.count) > rows.length, currency: req.company.currency } });
});

/** Zeitraum aus `from`/`to`; Standard: 1. Januar bis heute (Geschäftsdatum). */
function dateRange(query) {
  const today = businessToday();
  return { from: query.from || `${today.slice(0, 4)}-01-01`, to: query.to || today };
}

/** Umsatzsteuer-Auswertung: vereinnahmte USt pro Steuersatz. */
router.get('/tax-summary', async (req, res) => {
  // Feste Berichte lesen fremde Module: deren Leserecht gilt zusätzlich zu „reports“
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'expenses', 'read');
  const cid = req.company.id;
  const { from, to } = dateRange(req.query);
  const rows = (
    await db.all(
      // Nur ausgestellte Rechnungen (keine Entwürfe/Proforma), Gutschriften mindern die Umsatzsteuer
      `SELECT ii.tax_rate,
              COALESCE(SUM(CASE WHEN i.invoice_type='credit' THEN -1 ELSE 1 END*ii.quantity*ii.unit_price*(1-ii.discount/100.0)*i.exchange_rate),0) AS net,
              COALESCE(SUM(CASE WHEN i.invoice_type='credit' THEN -1 ELSE 1 END*ii.quantity*ii.unit_price*(1-ii.discount/100.0)*ii.tax_rate/100.0*i.exchange_rate),0) AS tax
       FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id AND i.company_id=?
       WHERE i.status NOT IN ('cancelled','draft') AND COALESCE(i.invoice_type,'invoice') <> 'proforma' AND i.invoice_date BETWEEN ? AND ?
       GROUP BY ii.tax_rate ORDER BY ii.tax_rate`,
      cid,
      from,
      to
    )
  ).map((r) => ({ ...r, net: round(r.net), tax: round(r.tax) }));
  const expenseTax = round(
    (await db.get(
      `SELECT COALESCE(SUM(tax_amount),0) v FROM expenses WHERE company_id=? AND expense_date BETWEEN ? AND ?`,
      cid,
      from,
      to
    )).v
  );
  const totals = rows.reduce((a, r) => ({ net: round(a.net + r.net), tax: round(a.tax + r.tax) }), { net: 0, tax: 0 });
  res.json({ data: { from, to, rows, totals, expenseTax, currency: req.company.currency } });
});

/** Umsatz je Kunde. */
router.get('/sales-by-client', async (req, res) => {
  // Feste Berichte lesen fremde Module: deren Leserecht gilt zusätzlich zu „reports“
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'clients', 'read');
  const cid = req.company.id;
  const { from, to } = dateRange(req.query);
  const rows = (
    await db.all(
      `SELECT c.id, c.name, COUNT(i.id) AS invoice_count,
              COALESCE(SUM(i.total*i.exchange_rate),0) AS total, COALESCE(SUM(i.amount_paid*i.exchange_rate),0) AS paid,
              COALESCE(SUM(i.balance*i.exchange_rate),0) AS balance
       FROM clients c LEFT JOIN invoices i ON i.client_id=c.id AND i.status!='cancelled' AND i.invoice_date BETWEEN ? AND ?
       WHERE c.company_id=? GROUP BY c.id, c.name HAVING COUNT(i.id) > 0 ORDER BY total DESC`,
      from,
      to,
      cid
    )
  ).map((r) => ({ ...r, total: round(r.total), paid: round(r.paid), balance: round(r.balance) }));
  res.json({ data: { from, to, rows, currency: req.company.currency } });
});

/** Ausgaben je Kategorie. */
router.get('/expenses-by-category', async (req, res) => {
  // Feste Berichte lesen fremde Module: deren Leserecht gilt zusätzlich zu „reports“
  assertCan(req, 'expenses', 'read');
  const cid = req.company.id;
  const { from, to } = dateRange(req.query);
  const rows = (
    await db.all(
      `SELECT COALESCE(NULLIF(category,''),'Ohne Kategorie') AS category, COUNT(*) AS count, COALESCE(SUM(amount),0) AS total
       FROM expenses WHERE company_id=? AND expense_date BETWEEN ? AND ?
       GROUP BY COALESCE(NULLIF(category,''),'Ohne Kategorie') ORDER BY total DESC`,
      cid,
      from,
      to
    )
  ).map((r) => ({ ...r, total: round(r.total) }));
  const total = round(rows.reduce((s, r) => s + r.total, 0));
  res.json({ data: { from, to, rows, total, currency: req.company.currency } });
});

/** Aktivitätsprotokoll. */
// Aktivitätsprotokoll = Protokolltexte aller Module → wie das GoBD-Protokoll nur mit Leserecht „Archiv & GoBD“
router.get('/activity', async (req, res) => {
  assertCan(req, 'audit', 'read');
  const rows = await db.all('SELECT * FROM activity_log WHERE company_id=? ORDER BY id DESC LIMIT 100', req.company.id);
  res.json({ data: rows });
});

module.exports = router;
