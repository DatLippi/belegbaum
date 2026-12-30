'use strict';

const express = require('express');
const db = require('../db');
const { round, log, assertPeriodOpen, businessToday } = require('../utils');
const { parsePagination, fetchPage } = require('../pagination');
const { recalcInvoicePayment, insertPayment, assertDiscountFitsCredit } = require('../documents');
const { assertOwned } = require('../ownership');
const { assertDiscountAllowed, readDiscount } = require('../cashDiscount');
const { METHODS, METHOD_LABEL } = require('../payments');
const archive = require('../archive');
const cashBook = require('../cashBook');
const push = require('../push');
const { PAYABLE } = require('../invoiceAmounts');
const { INVOICE_NO_RATE, isForeign } = require('../companyCurrency');
const { getInvoice } = require('../documents');

const { httpError } = require('../errorHandler');

/**
 * Check an invoice for a manual payment (in the transaction, row locked): it belongs to the client, is issued
 * (no draft/cancellation) and the amount with the cash discount does not exceed the open rest – not counting the payment
 * being changed (`previous`).
 */
async function assertPayable(t, company, { invoiceId, clientId, amount, discount = 0, previous = null }) {
  const companyId = company.id;
  const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', invoiceId, companyId);
  if (!inv) throw httpError(400, 'Invoice not found.');
  if (Number(inv.client_id) !== Number(clientId)) throw httpError(400, 'The invoice belongs to a different client.');
  if (inv.status === 'draft' || inv.status === 'cancelled') {
    throw httpError(400, `Invoice “${inv.number}” is ${inv.status === 'draft' ? 'a draft' : 'cancelled'} – payments only on sent invoices`);
  }
  const other = await t.get(
    'SELECT COALESCE(SUM(amount + cash_discount),0) AS s FROM payments WHERE invoice_id=? AND company_id=? AND id<>?',
    invoiceId,
    companyId,
    previous ? previous.id : 0
  );
  const open = round(inv.total - inv.legacy_paid - other.s);
  // Only a discount already taken on this invoice counts as granted, not one the payment brings from another invoice
  const granted = previous && previous.invoice_id === inv.id ? previous.cash_discount : 0;
  assertDiscountAllowed(company, inv, discount, granted);
  await assertDiscountFitsCredit(t, inv, round(discount - granted));
  const settled = round(amount + discount);
  if (settled > open + 0.005) throw httpError(400, `Amount ${settled} exceeds the open amount ${open} of invoice “${inv.number}”`);
}

/**
 * A payment has no sign and currency of its own, both come from its document. Without one it counts as money received in the
 * company currency (`receiptsByMonth()`, `src/cashBasis.js`). So a refund stays on credit notes and a foreign amount on invoices
 * in its currency. A payment that has no document yet can be assigned to any. Call before `assertPayable()`.
 */
async function assertMovable(t, company, paymentId, invoiceId) {
  const from = await t.get(
    `SELECT i.id, i.number, i.invoice_type, i.currency, i.exchange_rate FROM payments p
     JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id WHERE p.id=? AND p.company_id=? FOR UPDATE OF i`,
    paymentId,
    company.id
  );
  if (!from || from.id === Number(invoiceId)) return;
  const to = invoiceId ? await t.get('SELECT invoice_type, currency FROM invoices WHERE id=? AND company_id=?', invoiceId, company.id) : null;
  if (invoiceId && !to) return; // reported by assertPayable()
  const refund = (inv) => !!inv && inv.invoice_type === 'credit';
  if (refund(from) && !refund(to)) {
    throw httpError(409, `The payment is a refund on credit note “${from.number}” and would otherwise count as income. It can only be moved to another credit note. If it was recorded by mistake, delete it.`);
  }
  if (refund(to) && !refund(from)) {
    throw httpError(409, `The payment is money received on invoice “${from.number}” and would count as a refund on a credit note. If it was recorded by mistake, delete it.`);
  }
  const code = (inv) => String((inv && inv.currency) || company.currency).toUpperCase();
  if (code(from) !== code(to) || (!to && Number(from.exchange_rate) !== 1)) {
    throw httpError(409, `The currency (${code(from)}) and exchange rate of the payment come from invoice “${from.number}”. It can only be moved to another invoice in the same currency. If it was recorded by mistake, delete it.`);
  }
}

/**
 * Part of a payment without an invoice that fits no open invoice. Nothing is recorded unless the caller agrees (`allow_unallocated`):
 * it may be a typing error, and until version 0.13.1 the rest was dropped although the answer was "created".
 */
function unallocated(company, amount, remaining, foreignOpen) {
  const money = (n) => `${round(n).toFixed(2)} ${company.currency}`;
  const message = foreignOpen
    ? `Nothing has been recorded: ${money(remaining)} of ${money(amount)} fit no open invoice in ${company.currency}. The client has an open invoice in another currency. Please select it if the payment is for it.`
    : `Nothing has been recorded: ${money(remaining)} of ${money(amount)} fit no open invoice of the client.`;
  return Object.assign(httpError(409, message), { details: { code: 'unallocated', unallocated: round(remaining) } });
}

/** After changes to payments a new archive version of the invoices concerned (state paid/open, GoBD). */
async function archiveInvoices(req, ids) {
  for (const id of new Set(ids.filter(Boolean).map(Number))) {
    const inv = await getInvoice(req.company.id, id);
    if (inv) await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  }
}
const router = express.Router();

router.get('/meta', (req, res) => res.json({ methods: METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] })) }));

router.get('/', async (req, res) => {
  const { q = '', client_id = '', from = '', to = '', invoice_id = '' } = req.query;
  const params = [req.company.id];
  let where = 'p.company_id = ?';
  if (client_id) {
    where += ' AND p.client_id = ?';
    params.push(client_id);
  }
  if (invoice_id) {
    where += ' AND p.invoice_id = ?';
    params.push(invoice_id);
  }
  if (from) {
    where += ' AND p.payment_date >= ?';
    params.push(from);
  }
  if (to) {
    where += ' AND p.payment_date <= ?';
    params.push(to);
  }
  if (q) {
    where += ' AND (p.number ILIKE ? OR p.transaction_reference ILIKE ? OR c.name ILIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  const pagination = parsePagination(req.query);
  const base = `SELECT p.*, c.name AS client_name, i.number AS invoice_number, COALESCE(i.currency, '') AS currency, i.exchange_rate, ${INVOICE_NO_RATE} IS TRUE AS rate_missing
     FROM payments p JOIN clients c ON c.id = p.client_id
     LEFT JOIN invoices i ON i.id = p.invoice_id
     WHERE ${where} ORDER BY p.payment_date DESC, p.id DESC`;
  const count = `SELECT COUNT(*) AS n FROM payments p JOIN clients c ON c.id = p.client_id LEFT JOIN invoices i ON i.id = p.invoice_id WHERE ${where}`;
  const { rows, total, limit, offset } = await fetchPage(base, count, params, pagination);
  res.json({ data: rows, total, limit, offset });
});

router.get('/:id', async (req, res) => {
  const p = await db.get(
    `SELECT p.*, c.name AS client_name FROM payments p JOIN clients c ON c.id=p.client_id
     WHERE p.id=? AND p.company_id=?`,
    req.params.id,
    req.company.id
  );
  if (!p) return res.status(404).json({ error: 'Payment not found' });
  res.json({ data: p });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.client_id) return res.status(400).json({ error: 'Client is required' });
  await assertOwned(req.company.id, { client: b.client_id, invoice: b.invoice_id });
  const amount = round(b.amount);
  if (amount <= 0) return res.status(400).json({ error: 'Amount must be greater than 0' });
  const discount = readDiscount(b.cash_discount);
  if (!b.invoice_id) assertDiscountAllowed(req.company, null, discount);
  const date = b.payment_date || businessToday();
  assertPeriodOpen(req.company, date);
  const method = METHODS.includes(b.method) ? b.method : 'bank_transfer';

  const result = await db.tx(async (t) => {
    if (b.invoice_id) {
      await assertPayable(t, req.company, { invoiceId: b.invoice_id, clientId: b.client_id, amount, discount });
      const pay = await insertPayment(req.company, t, {
        client_id: b.client_id,
        invoice_id: b.invoice_id,
        date,
        amount,
        method,
        transaction_reference: b.transaction_reference,
        notes: b.notes,
        cash_discount: discount,
        user_id: req.user.id,
      });
      return { payment_id: pay.id, applied: [{ invoice_id: Number(b.invoice_id), amount, cash_discount: discount }] };
    }

    const applied = [];
    let remaining = amount;
    const open = await t.all(
      // What a credit note has settled is no longer owed; a pro forma invoice has no payable amount but can be paid
      `SELECT i.*, CASE WHEN i.invoice_type='proforma' THEN i.balance ELSE ${PAYABLE} END AS payable
       FROM invoices i WHERE i.company_id=? AND i.client_id=? AND i.status NOT IN ('draft','cancelled','paid')
         AND COALESCE(i.invoice_type,'invoice') <> 'credit'
       ORDER BY i.invoice_date, i.id FOR UPDATE OF i`,
      req.company.id,
      b.client_id
    );
    // The amount is in the company currency; a payment in another one names its invoice
    const foreign = (inv) => isForeign(req.company.currency, inv.currency);
    for (const inv of open.filter((i) => !foreign(i))) {
      if (remaining <= 0) break;
      const balance = round(inv.payable);
      if (balance <= 0) continue;
      const use = Math.min(balance, remaining);
      const pay = await insertPayment(req.company, t, {
        client_id: b.client_id,
        invoice_id: inv.id,
        date,
        amount: use,
        method,
        transaction_reference: b.transaction_reference,
        notes: b.notes,
        user_id: req.user.id,
      });
      applied.push({ payment_id: pay.id, invoice_id: inv.id, amount: use });
      remaining = round(remaining - use);
    }
    if (remaining <= 0) return { applied, remaining };
    if (b.allow_unallocated !== true) throw unallocated(req.company, amount, remaining, open.some((i) => foreign(i) && i.payable > 0));
    // Money received without an invoice; assigned later with PUT /api/payments/:id
    const rest = await insertPayment(req.company, t, {
      client_id: b.client_id,
      invoice_id: null,
      date,
      amount: remaining,
      method,
      transaction_reference: b.transaction_reference,
      notes: b.notes,
      user_id: req.user.id,
    });
    return { applied, remaining, unallocated_payment_id: rest.id };
  });

  await log(req.company.id, req.user.id, 'payment', null, 'created', `Zahlung über ${amount} ${req.company.currency}${discount ? ` und Skonto ${discount} ${req.company.currency}` : ''} erfasst${result.unallocated_payment_id ? `, davon ${result.remaining} ${req.company.currency} ohne Rechnung` : ''}`);
  await archiveInvoices(req, result.applied.map((a) => a.invoice_id));
  if (result.applied.length || result.unallocated_payment_id) {
    push.notifyAsync(req.company.id, 'payment_received', result.applied.length === 1 ? { entity: 'invoice', id: Number(result.applied[0].invoice_id) } : { entity: 'invoices' });
  }
  res.status(201).json({ data: result });
});

router.put('/:id', async (req, res) => {
  const p = await db.get('SELECT * FROM payments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Payment not found' });
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id, invoice: b.invoice_id });
  assertPeriodOpen(req.company, p.payment_date);
  assertPeriodOpen(req.company, b.payment_date);
  // Same rules as when recording: amount > 0, known payment method, invoice of the client, no overpayment
  const next = {
    amount: b.amount !== undefined ? round(b.amount) : Number(p.amount),
    method: b.method !== undefined ? b.method : p.method,
    invoice_id: b.invoice_id !== undefined ? b.invoice_id || null : p.invoice_id,
    client_id: b.client_id !== undefined ? b.client_id : p.client_id,
    cash_discount: b.cash_discount !== undefined ? readDiscount(b.cash_discount) : Number(p.cash_discount),
  };
  if (!(next.amount > 0)) return res.status(400).json({ error: 'Amount must be greater than 0' });
  if (!METHODS.includes(next.method)) return res.status(400).json({ error: 'Unknown payment method' });
  if (!next.invoice_id) assertDiscountAllowed(req.company, null, next.cash_discount);
  const cols = [];
  const vals = [];
  for (const f of ['payment_date', 'amount', 'method', 'transaction_reference', 'notes', 'invoice_id', 'client_id', 'cash_discount']) {
    if (b[f] !== undefined) {
      cols.push(`${f}=?`);
      vals.push(['amount', 'invoice_id', 'cash_discount'].includes(f) ? next[f] : b[f]);
    }
  }
  await db.tx(async (t) => {
    await assertMovable(t, req.company, p.id, next.invoice_id);
    if (next.invoice_id) {
      await assertPayable(t, req.company, { invoiceId: next.invoice_id, clientId: next.client_id, amount: next.amount, discount: next.cash_discount, previous: p });
    }
    const before = await cashBook.paymentState(t, req.company.id, p.id);
    if (cols.length) await t.run(`UPDATE payments SET ${cols.join(',')} WHERE id=? AND company_id=?`, ...vals, p.id, req.company.id);
    const affected = new Set([p.invoice_id, next.invoice_id]);
    for (const id of affected) if (id) await recalcInvoicePayment(id, t);
    await cashBook.syncPayment(t, req.company.id, req.user.id, p.id, before);
    await log(req.company.id, req.user.id, 'payment', p.id, 'updated', `Zahlung ${p.number} geändert`, t);
  });
  await archiveInvoices(req, [p.invoice_id, next.invoice_id]);
  res.json({ data: await db.get('SELECT * FROM payments WHERE id=? AND company_id=?', p.id, req.company.id) });
});

router.delete('/:id', async (req, res) => {
  const p = await db.get('SELECT * FROM payments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Payment not found' });
  assertPeriodOpen(req.company, p.payment_date);
  await db.tx(async (t) => {
    const before = await cashBook.paymentState(t, req.company.id, p.id);
    await t.run('DELETE FROM payments WHERE id=?', p.id);
    // The money is still on the account: its bank transaction can be matched again
    await t.run(
      `UPDATE bank_transactions SET status='open', matched_invoice_id=NULL, matched_payment_id=NULL
       WHERE company_id=? AND matched_payment_id=? AND status='matched'`,
      req.company.id,
      p.id
    );
    if (p.invoice_id) await recalcInvoicePayment(p.invoice_id, t);
    await cashBook.syncPayment(t, req.company.id, req.user.id, p.id, before);
  });
  await log(req.company.id, req.user.id, 'payment', p.id, 'deleted', `Zahlung ${p.number} gelöscht`);
  await archiveInvoices(req, [p.invoice_id]);
  res.json({ ok: true });
});

module.exports = router;
