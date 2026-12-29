'use strict';

const express = require('express');
const db = require('../db');
const { round, openAmount, log, assertPeriodOpen, businessToday } = require('../utils');
const { insertPayment, getInvoice } = require('../documents');
const { readDiscount } = require('../cashDiscount');
const archive = require('../archive');
const webhooks = require('../webhooks');
const router = express.Router();

const { httpError } = require('../errorHandler');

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
    const p = await insertPayment(req.company, t, {
      client_id: inv.client_id,
      invoice_id: inv.id,
      date: txn.booking_date,
      amount,
      method: 'bank_transfer',
      transaction_reference: txn.reference || '',
      notes,
      cash_discount: discount,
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

/** Very tolerant CSV parser for account statements (; or ,). */
function parseBankCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = (lines[0].match(/;/g) || []).length >= (lines[0].match(/,/g) || []).length ? ';' : ',';
  const split = (line) => {
    const out = [];
    let cur = '';
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === delim && !q) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const header = split(lines[0]).map((h) => h.toLowerCase());
  const idx = (...keys) => header.findIndex((h) => keys.some((k) => h.includes(k)));
  const iDate = idx('datum', 'date', 'buchungstag');
  const iAmount = idx('betrag', 'amount', 'umsatz');
  const iParty = idx('empfänger', 'empfaenger', 'name', 'auftraggeber', 'counterparty', 'beguenstigter');
  const iRef = idx('verwendungszweck', 'reference', 'betreff', 'buchungstext', 'text');

  const parseAmount = (v) => {
    if (!v) return 0;
    let s = String(v).replace(/\s/g, '').replace(/€/g, '');
    if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
    else if (s.includes(',')) s = s.replace(',', '.');
    return parseFloat(s) || 0;
  };
  const parseDate = (v) => {
    const s = String(v || '').trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})/);
    if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return businessToday();
  };

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = split(lines[i]);
    const amount = parseAmount(iAmount >= 0 ? c[iAmount] : 0);
    if (!amount) continue;
    rows.push({
      booking_date: parseDate(iDate >= 0 ? c[iDate] : ''),
      amount,
      counterparty: iParty >= 0 ? c[iParty] || '' : '',
      reference: iRef >= 0 ? c[iRef] || '' : '',
      raw: lines[i],
    });
  }
  return rows;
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

router.post('/import', async (req, res) => {
  const rows = parseBankCsv((req.body || {}).csv);
  // Limits on quantity and value: an import is an account statement, not a mass file
  if (rows.length > 5000) return res.status(400).json({ error: 'At most 5000 transactions per import' });
  if (rows.some((r) => !/^\d{4}-\d{2}-\d{2}$/.test(String(r.booking_date)) || !Number.isFinite(Number(r.amount)))) {
    return res.status(400).json({ error: 'Invalid transactions (date YYYY-MM-DD and amount required)' });
  }
  let imported = 0;
  for (const r of rows) {
    await db.run(
      `INSERT INTO bank_transactions (company_id, booking_date, amount, counterparty, reference, raw)
       VALUES (?,?,?,?,?,?)`,
      req.company.id,
      r.booking_date,
      r.amount,
      r.counterparty,
      r.reference,
      r.raw
    );
    imported++;
  }
  await log(req.company.id, req.user.id, 'bank', null, 'imported', `${imported} Bankumsätze importiert`);
  res.status(201).json({ data: { imported } });
});

/**
 * Automatic matching: incoming payment → open invoice (amount + name/reference). An invoice with a cash discount also
 * matches with the reduced amount when nothing has been paid yet and the money arrived within the period.
 */
router.post('/auto-match', async (req, res) => {
  const txns = await db.all(
    `SELECT * FROM bank_transactions WHERE company_id=? AND status='open' AND amount > 0 ORDER BY booking_date`,
    req.company.id
  );
  const matched = [];
  const skipped = [];
  // Take LIKE placeholders (% _ \) in bank data literally; empty values match nothing (otherwise "%%" = everything)
  const like = (v) => `%${String(v).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  for (const t of txns) {
    const ref = String(t.reference || '').trim();
    const name = String(t.counterparty || '').trim();
    if (!ref && !name) continue;
    const find = (condition, values) => db.get(
      `SELECT i.*, c.name AS client_name FROM invoices i JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
       WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled','paid') AND COALESCE(i.invoice_type,'invoice')='invoice'
         AND ${condition}
         AND ((? <> '' AND (i.number ILIKE ? ESCAPE '\\' OR position(lower(i.number) in lower(?)) > 0))
              OR (? <> '' AND c.name ILIKE ? ESCAPE '\\'))
       ORDER BY i.invoice_date LIMIT 1`,
      req.company.id,
      ...values,
      ref,
      like(ref),
      ref,
      name,
      like(name)
    );
    let inv = await find('ABS(i.balance - ?) < 0.01', [round(t.amount)]);
    let discount = 0;
    if (!inv && req.company.cash_discount_enabled) {
      inv = await find(
        `i.balance = i.total AND NOT i.is_deposit AND ?::date <= i.invoice_date + i.cash_discount_days
         AND ABS(i.total - round((i.total - i.cash_discount_exempt) * i.cash_discount_percent / 100, 2) - ?) < 0.005`,
        [t.booking_date, round(t.amount)]
      );
      if (inv) discount = round(openAmount(inv) - t.amount);
    }
    if (!inv) continue;
    try {
      await bookTransaction(req, t, inv, round(t.amount), 'Automatischer Bankabgleich', discount);
    } catch (e) {
      // Period locked or matched in parallel: skip the transaction, carry on matching the rest
      if (e.status === 423 || e.status === 409) {
        skipped.push({ transaction_id: t.id, invoice: inv.number, error: e.message });
        continue;
      }
      throw e;
    }
    webhooks.dispatch(req.company.id, 'payment.created', { invoice_id: inv.id, amount: t.amount }).catch(() => {});
    matched.push({ transaction_id: t.id, invoice: inv.number, amount: t.amount });
  }
  res.json({ data: { matched_count: matched.length, matched, skipped } });
});

/** Manual matching to an invoice; `cash_discount` is what the client deducted. */
router.post('/:id/match', async (req, res) => {
  const t = await db.get('SELECT * FROM bank_transactions WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Transaction not found' });
  const inv = await db.get('SELECT * FROM invoices WHERE id=? AND company_id=?', (req.body || {}).invoice_id, req.company.id);
  if (!inv) return res.status(400).json({ error: 'Invoice not found' });
  if (t.status === 'matched') return res.status(409).json({ error: 'The transaction has already been matched.' });
  // Only incoming payments on issued, open invoices; no overpayment
  if (!(Number(t.amount) > 0)) return res.status(400).json({ error: 'Only incoming payments can be matched to invoices.' });
  if (['draft', 'cancelled', 'paid'].includes(inv.status)) return res.status(400).json({ error: 'The invoice is not open.' });
  const amount = round(t.amount);
  const discount = readDiscount((req.body || {}).cash_discount);
  if (round(amount + discount) > round(inv.balance) + 0.005) return res.status(400).json({ error: 'The amount exceeds the open amount of the invoice.' });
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

module.exports = Object.assign(router, { parseBankCsv });
