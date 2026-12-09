'use strict';

const express = require('express');
const db = require('../db');
const { round, log, assertPeriodOpen, businessToday } = require('../utils');
const { parsePagination, fetchPage } = require('../pagination');
const { recalcInvoicePayment, insertPayment } = require('../documents');
const { assertOwned } = require('../ownership');
const { METHODS, METHOD_LABEL } = require('../payments');
const archive = require('../archive');
const push = require('../push');
const { getInvoice } = require('../documents');

const { httpError } = require('../errorHandler');

/**
 * Rechnung für eine manuelle Zahlung prüfen (in der Transaktion, Zeile gesperrt): gehört zum Kunden, ist ausgestellt
 * (kein Entwurf/Storno) und der Betrag übersteigt den offenen Rest nicht – ohne die gerade geänderte Zahlung selbst.
 */
async function assertPayable(t, companyId, { invoiceId, clientId, amount, excludePaymentId = 0 }) {
  const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', invoiceId, companyId);
  if (!inv) throw httpError(400, 'Rechnung nicht gefunden.');
  if (Number(inv.client_id) !== Number(clientId)) throw httpError(400, 'Die Rechnung gehört zu einem anderen Kunden.');
  if (inv.status === 'draft' || inv.status === 'cancelled') {
    throw httpError(400, `Rechnung „${inv.number}“ ist ${inv.status === 'draft' ? 'ein Entwurf' : 'storniert'} – Zahlungen nur auf versendete Rechnungen`);
  }
  const other = await t.get(
    'SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE invoice_id=? AND company_id=? AND id<>?',
    invoiceId,
    companyId,
    excludePaymentId
  );
  const open = round(inv.total - other.s);
  if (amount > open + 0.005) throw httpError(400, `Betrag ${amount} übersteigt den offenen Betrag ${open} der Rechnung „${inv.number}“`);
}

/** Nach Zahlungsänderungen neue Archivversion der betroffenen Rechnungen (Stand bezahlt/offen, GoBD). */
async function archiveInvoices(req, ids) {
  for (const id of new Set(ids.filter(Boolean).map(Number))) {
    const inv = await getInvoice(req.company.id, id);
    if (inv) await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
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
  const base = `SELECT p.*, c.name AS client_name, i.number AS invoice_number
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
  if (!p) return res.status(404).json({ error: 'Zahlung nicht gefunden' });
  res.json({ data: p });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.client_id) return res.status(400).json({ error: 'Kunde ist erforderlich' });
  await assertOwned(req.company.id, { client: b.client_id, invoice: b.invoice_id });
  const amount = round(b.amount);
  if (amount <= 0) return res.status(400).json({ error: 'Betrag muss größer als 0 sein' });
  const date = b.payment_date || businessToday();
  assertPeriodOpen(req.company, date);
  const method = METHODS.includes(b.method) ? b.method : 'bank_transfer';

  const result = await db.tx(async (t) => {
    if (b.invoice_id) {
      await assertPayable(t, req.company.id, { invoiceId: b.invoice_id, clientId: b.client_id, amount });
      const pay = await insertPayment(req.company, t, {
        client_id: b.client_id,
        invoice_id: b.invoice_id,
        date,
        amount,
        method,
        transaction_reference: b.transaction_reference,
        notes: b.notes,
      });
      return { payment_id: pay.id, applied: [{ invoice_id: Number(b.invoice_id), amount }] };
    }

    const applied = [];
    let remaining = amount;
    const open = await t.all(
      `SELECT * FROM invoices WHERE company_id=? AND client_id=? AND status NOT IN ('draft','cancelled','paid')
       ORDER BY invoice_date, id`,
      req.company.id,
      b.client_id
    );
    for (const inv of open) {
      if (remaining <= 0) break;
      const balance = round(inv.total - inv.amount_paid);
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
      });
      applied.push({ payment_id: pay.id, invoice_id: inv.id, amount: use });
      remaining = round(remaining - use);
    }
    return { applied, remaining };
  });

  await log(req.company.id, req.user.id, 'payment', null, 'created', `Zahlung über ${amount} ${req.company.currency} erfasst`);
  await archiveInvoices(req, result.applied.map((a) => a.invoice_id));
  if (result.applied.length) {
    push.notifyAsync(req.company.id, 'payment_received', result.applied.length === 1 ? { entity: 'invoice', id: Number(result.applied[0].invoice_id) } : { entity: 'invoices' });
  }
  res.status(201).json({ data: result });
});

router.put('/:id', async (req, res) => {
  const p = await db.get('SELECT * FROM payments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Zahlung nicht gefunden' });
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id, invoice: b.invoice_id });
  assertPeriodOpen(req.company, p.payment_date);
  assertPeriodOpen(req.company, b.payment_date);
  // Gleiche Regeln wie beim Erfassen: Betrag > 0, bekannte Zahlungsart, Rechnung des Kunden, kein Überzahlen
  const next = {
    amount: b.amount !== undefined ? round(b.amount) : Number(p.amount),
    method: b.method !== undefined ? b.method : p.method,
    invoice_id: b.invoice_id !== undefined ? b.invoice_id || null : p.invoice_id,
    client_id: b.client_id !== undefined ? b.client_id : p.client_id,
  };
  if (!(next.amount > 0)) return res.status(400).json({ error: 'Betrag muss größer als 0 sein' });
  if (!METHODS.includes(next.method)) return res.status(400).json({ error: 'Unbekannte Zahlungsart' });
  const cols = [];
  const vals = [];
  for (const f of ['payment_date', 'amount', 'method', 'transaction_reference', 'notes', 'invoice_id', 'client_id']) {
    if (b[f] !== undefined) {
      cols.push(`${f}=?`);
      vals.push(f === 'amount' ? next.amount : f === 'invoice_id' ? next.invoice_id : b[f]);
    }
  }
  await db.tx(async (t) => {
    if (next.invoice_id) {
      await assertPayable(t, req.company.id, { invoiceId: next.invoice_id, clientId: next.client_id, amount: next.amount, excludePaymentId: p.id });
    }
    if (cols.length) await t.run(`UPDATE payments SET ${cols.join(',')} WHERE id=? AND company_id=?`, ...vals, p.id, req.company.id);
    const affected = new Set([p.invoice_id, next.invoice_id]);
    for (const id of affected) if (id) await recalcInvoicePayment(id, t);
    await log(req.company.id, req.user.id, 'payment', p.id, 'updated', `Zahlung ${p.number} geändert`, t);
  });
  await archiveInvoices(req, [p.invoice_id, next.invoice_id]);
  res.json({ data: await db.get('SELECT * FROM payments WHERE id=? AND company_id=?', p.id, req.company.id) });
});

router.delete('/:id', async (req, res) => {
  const p = await db.get('SELECT * FROM payments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Zahlung nicht gefunden' });
  assertPeriodOpen(req.company, p.payment_date);
  await db.tx(async (t) => {
    await t.run('DELETE FROM payments WHERE id=?', p.id);
    if (p.invoice_id) await recalcInvoicePayment(p.invoice_id, t);
  });
  await log(req.company.id, req.user.id, 'payment', p.id, 'deleted', `Zahlung ${p.number} gelöscht`);
  await archiveInvoices(req, [p.invoice_id]);
  res.json({ ok: true });
});

module.exports = router;
