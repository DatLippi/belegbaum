'use strict';

const express = require('express');
const db = require('../db');
const { round, openAmount, log, assertPeriodOpen, periodLocked } = require('../utils');
const { insertPayment, getInvoice } = require('../documents');
const { readDiscount } = require('../cashDiscount');
const { describeBankCsv, readBankCsv } = require('../bankStatement');
const { readCamt } = require('../camt');
const { findDuplicates } = require('../bankDuplicates');
const { suggestMatches } = require('../bankMatching');
const { assertCan } = require('../permissions');
const { truthy } = require('../http');
const archive = require('../archive');
const webhooks = require('../webhooks');
const router = express.Router();

const { httpError } = require('../errorHandler');

const MAX_BULK = 500;
const TOO_MUCH = 'The amount exceeds the open amount of the invoice.';

/** Why this transaction cannot be booked on the invoice; `null` if it can. Only incoming payments, no overpayment. */
function matchProblem(txn, inv, discount) {
  if (!(Number(txn.amount) > 0)) return 'Only incoming payments can be matched to invoices.';
  if (['draft', 'cancelled', 'paid'].includes(inv.status)) return 'The invoice is not open.';
  return round(Number(txn.amount) + discount) > openAmount(inv) + 0.005 ? TOO_MUCH : null;
}

/**
 * Books a bank transaction as a payment on an invoice – like `POST /api/payments`:
 * period lock by booking date (423), payment and transaction status in one database transaction (a bank transaction
 * that is already matched is never booked twice), then log entry and GoBD snapshot of the invoice.
 */
async function bookTransaction(req, txn, inv, amount, notes, discount = 0) {
  assertPeriodOpen(req.company, txn.booking_date);
  const pay = await db.tx(async (t) => {
    // Locked first: a second run at the same time must see "matched" instead of failing on the open amount
    const current = await t.get('SELECT status FROM bank_transactions WHERE id=? AND company_id=? FOR UPDATE', txn.id, req.company.id);
    if (!current || current.status === 'matched') throw httpError(409, 'The transaction has already been matched.');
    // Another payment may have settled the invoice since it was loaded
    const invoice = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', inv.id, req.company.id);
    const problem = invoice ? matchProblem(txn, invoice, discount) : 'The invoice is not open.';
    if (problem) throw httpError(409, problem);
    const p = await insertPayment(req.company, t, {
      client_id: inv.client_id,
      invoice_id: inv.id,
      date: txn.booking_date,
      amount,
      method: 'bank_transfer',
      transaction_reference: txn.reference || '',
      notes,
      cash_discount: discount,
      user_id: req.user.id,
    });
    const upd = await t.run(
      `UPDATE bank_transactions SET status='matched', matched_invoice_id=?, matched_payment_id=?
       WHERE id=? AND company_id=? AND status <> 'matched'`,
      inv.id,
      p.id,
      txn.id,
      req.company.id
    );
    if (!upd.changes) throw httpError(409, 'The transaction has already been matched.');
    return p;
  });
  await log(
    req.company.id,
    req.user.id,
    'payment',
    pay.id,
    'created',
    `Zahlung ${pay.number} über ${amount} ${inv.currency || req.company.currency}${discount ? ` und Skonto ${discount} ${inv.currency || req.company.currency}` : ''} per Bankabgleich auf Rechnung ${inv.number} gebucht`
  );
  await archive
    .archiveDocument(req.company, 'invoice', await getInvoice(req.company.id, inv.id), req.user.id)
    .catch((e) => console.error('GoBD archiving:', e.message));
  return pay;
}

router.get('/', async (req, res) => {
  const params = [req.company.id];
  let where = 'company_id=?';
  if (req.query.status) {
    where += ' AND status=?';
    params.push(req.query.status);
  }
  const rows = await db.all(`SELECT * FROM bank_transactions WHERE ${where} ORDER BY booking_date DESC, id DESC`, params);
  res.json({ data: rows });
});

/** Columns of a statement with a suggestion which field each one belongs to; stores nothing. */
router.post('/import/columns', (req, res) => {
  const body = req.body || {};
  res.json({ data: describeBankCsv(body.csv, body.header_row) });
});

/** A CSV file does not name the account in a way that could be relied on. */
function readCsvStatement(body) {
  const { rows, errors, warnings } = readBankCsv(body.csv, { mapping: body.mapping, headerRow: body.header_row });
  return { rows: rows.map((r) => ({ ...r, account: '' })), errors, warnings, accounts: [] };
}

/**
 * Import a statement, as CSV (`csv`, `mapping` assigns the columns) or CAMT (`xml`). `dry_run` only checks. Rows that cannot
 * be read are reported; transactions already stored are left out, except those whose `index` from
 * `duplicates` is in `include_duplicates`.
 */
router.post('/import', async (req, res) => {
  const body = req.body || {};
  const dryRun = truthy(req.query.dry_run) || truthy(body.dry_run);
  const camt = body.xml !== undefined;
  const { rows, errors, warnings, accounts } = camt ? readCamt(body.xml, { currency: req.company.currency || 'EUR' }) : readCsvStatement(body);

  const wanted = body.include_duplicates === undefined ? [] : body.include_duplicates;
  if (!Array.isArray(wanted) || !wanted.every(Number.isInteger)) throw httpError(400, 'include_duplicates must be a list of indexes.');
  const known = await db.tx(async (t) => {
    // One import at a time per company, otherwise two at once would not see each other's transactions
    await t.get('SELECT pg_advisory_xact_lock(hashtext(?))', `bank-import:${req.company.id}`);
    const days = [...new Set(rows.map((r) => r.booking_date))];
    const stored = await t.all(
      'SELECT booking_date, amount, counterparty, reference, account, raw FROM bank_transactions WHERE company_id=? AND booking_date = ANY(?::date[]) ORDER BY id',
      req.company.id,
      days
    );
    const found = findDuplicates(rows, stored);
    for (const i of wanted) found.delete(i);
    if (dryRun) return found;
    for (const [i, r] of rows.entries()) {
      if (found.has(i)) continue;
      await t.run(
        `INSERT INTO bank_transactions (company_id, booking_date, amount, counterparty, reference, account, raw)
         VALUES (?,?,?,?,?,?,?)`,
        req.company.id,
        r.booking_date,
        r.amount,
        r.counterparty,
        r.reference,
        r.account,
        r.raw
      );
    }
    return found;
  });
  const fresh = rows.filter((_, i) => !known.has(i));
  const duplicates = rows.flatMap(({ booking_date, amount, counterparty, reference }, index) => (known.has(index) ? [{ index, booking_date, amount, counterparty, reference }] : []));
  if (!dryRun && fresh.length) {
    await log(req.company.id, req.user.id, 'bank', null, 'imported', `${fresh.length} Bankumsätze importiert${camt ? ' (CAMT)' : ''}`);
  }
  const total = (sign) => round(fresh.reduce((sum, r) => (r.amount * sign > 0 ? sum + r.amount * sign : sum), 0));
  res.status(dryRun ? 200 : 201).json({
    data: {
      imported: dryRun ? 0 : fresh.length,
      created: fresh.length,
      skipped: errors.length + warnings.length + duplicates.length,
      total_in: total(1),
      total_out: total(-1),
      errors,
      warnings,
      duplicates,
      accounts,
      dry_run: dryRun,
    },
  });
});

/** Suggestions for all open incoming payments (see src/bankMatching.js). */
async function loadSuggestions(company) {
  const currency = company.currency || 'EUR';
  const [transactions, invoices, others, payers] = await Promise.all([
    db.all(`SELECT * FROM bank_transactions WHERE company_id=? AND status='open' AND amount > 0`, company.id),
    // The statement is in the currency of the company, so 100 USD must not be settled by 100 EUR
    db.all(
      `SELECT i.*, c.name AS client_name FROM invoices i JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
       WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled','paid') AND COALESCE(i.invoice_type,'invoice')='invoice'
         AND COALESCE(NULLIF(i.currency,''), ?) = ?`,
      company.id,
      currency,
      currency
    ),
    db.all("SELECT id, number FROM invoices WHERE company_id=? AND NOT (is_legacy AND status='cancelled')", company.id),
    db.all(
      `SELECT DISTINCT b.counterparty, p.client_id FROM bank_transactions b
       JOIN payments p ON p.id=b.matched_payment_id AND p.company_id=b.company_id
       WHERE b.company_id=? AND b.status='matched' AND b.counterparty <> ''`,
      company.id
    ),
  ]);
  const open = new Set(invoices.map((i) => i.id));
  return suggestMatches(transactions, {
    invoices,
    otherNumbers: others.filter((i) => !open.has(i.id)).map((i) => i.number),
    payers,
    discounts: !!company.cash_discount_enabled,
    isLocked: (day) => periodLocked(company, day),
  });
}

router.get('/suggestions', async (req, res) => {
  assertCan(req, 'invoices', 'read');
  res.json({ data: await loadSuggestions(req.company) });
});

/**
 * Books several matches. One that fails (period locked, matched in the meantime, invoice already settled) is reported in
 * `skipped` and does not stop the others. An unexpected error is not, it could have hit after the booking.
 * @param {any} req
 * @param {{ transaction_id: number, invoice_id: number, discount: number }[]} matches
 * @param {string} notes
 */
async function bookMatches(req, matches, notes) {
  const matched = [];
  const skipped = [];
  for (const m of matches) {
    let number = null;
    try {
      const txn = await db.get('SELECT * FROM bank_transactions WHERE id=? AND company_id=?', m.transaction_id, req.company.id);
      if (!txn) throw httpError(404, 'Transaction not found');
      const inv = await db.get('SELECT * FROM invoices WHERE id=? AND company_id=?', m.invoice_id, req.company.id);
      if (!inv) throw httpError(400, 'Invoice not found');
      number = inv.number;
      await bookTransaction(req, txn, inv, round(txn.amount), notes, m.discount);
      webhooks.dispatch(req.company.id, 'payment.created', { invoice_id: inv.id, amount: txn.amount }).catch(() => {});
      matched.push({ transaction_id: txn.id, invoice: number, amount: txn.amount });
    } catch (e) {
      if (!(e.status >= 400 && e.status < 500)) throw e;
      skipped.push({ transaction_id: m.transaction_id, invoice: number, error: e.message });
    }
  }
  return { matched_count: matched.length, matched, skipped };
}

/** Automatic matching: books every suggestion that is beyond doubt (`sure`); everything else stays open. */
router.post('/auto-match', async (req, res) => {
  const sure = (await loadSuggestions(req.company)).filter((s) => s.sure);
  const matches = sure.map((s) => ({ transaction_id: s.transaction_id, invoice_id: s.suggestions[0].invoice_id, discount: s.suggestions[0].cash_discount }));
  res.json({ data: await bookMatches(req, matches, 'Automatischer Bankabgleich') });
});

/** Books the matches the user has confirmed. */
router.post('/match', async (req, res) => {
  assertCan(req, 'invoices', 'read');
  const list = (req.body || {}).matches;
  if (!Array.isArray(list) || !list.length || list.length > MAX_BULK) throw httpError(400, `Choose between 1 and ${MAX_BULK} transactions.`);
  const id = (v) => Number.isInteger(v) && v > 0 && v <= 2147483647;
  if (!list.every((m) => m && id(m.transaction_id) && id(m.invoice_id))) throw httpError(400, 'Every match needs a transaction and an invoice.');
  const matches = list.map((m) => ({ transaction_id: m.transaction_id, invoice_id: m.invoice_id, discount: readDiscount(m.cash_discount) }));
  res.json({ data: await bookMatches(req, matches, 'Bankabgleich (bestätigter Vorschlag)') });
});

/** Manual matching to an invoice; `cash_discount` is what the client deducted. */
router.post('/:id/match', async (req, res) => {
  const t = await db.get('SELECT * FROM bank_transactions WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Transaction not found' });
  const inv = await db.get('SELECT * FROM invoices WHERE id=? AND company_id=?', (req.body || {}).invoice_id, req.company.id);
  if (!inv) return res.status(400).json({ error: 'Invoice not found' });
  if (t.status === 'matched') return res.status(409).json({ error: 'The transaction has already been matched.' });
  const amount = round(t.amount);
  const discount = readDiscount((req.body || {}).cash_discount);
  const problem = matchProblem(t, inv, discount);
  if (problem) return res.status(400).json({ error: problem });
  const pay = await bookTransaction(req, t, inv, amount, 'Bankabgleich (manuell)', discount);
  res.json({ ok: true, payment_id: pay.id });
});

// Matched (booked) transactions stay unchanged – otherwise the same one could be matched again (double booking)
router.post('/:id/ignore', async (req, res) => {
  const r = await db.run(`UPDATE bank_transactions SET status='ignored' WHERE id=? AND company_id=? AND status<>'matched'`, req.params.id, req.company.id);
  if (!r.changes) return res.status(409).json({ error: 'Matched transactions cannot be ignored or deleted.' });
  res.json({ ok: true });
});

router.delete('/:id', async (req, res) => {
  const r = await db.run(`DELETE FROM bank_transactions WHERE id=? AND company_id=? AND status<>'matched'`, req.params.id, req.company.id);
  if (!r.changes) return res.status(409).json({ error: 'Matched transactions cannot be ignored or deleted.' });
  res.json({ ok: true });
});

module.exports = router;
