'use strict';

/**
 * E2E: money received does not disappear from the reports. A document with payments cannot be cancelled, and the part of a payment
 * that fits no open invoice is refused or recorded without an invoice, never dropped.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let db;
let companyId;
let client;

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const invoice = async (net, extra = {}) =>
  ok(await a.post('/api/invoices', {
    client_id: client, status: 'sent', invoice_date: '2026-03-02', items: [{ description: 'Beratung', quantity: 1, unit_price: net, tax_rate: 19 }], ...extra,
  }), 201);
const pay = (amount, extra = {}) => a.post('/api/payments', { client_id: client, amount, payment_date: '2026-03-10', ...extra });
const cancel = (id) => a.post(`/api/invoices/${id}/status`, { status: 'cancelled' });
const load = async (id) => ok(await a.get(`/api/invoices/${id}`));
const count = async () => (await db.get('SELECT COUNT(*)::int AS n FROM payments WHERE company_id=?', companyId)).n;

/** Money received in 2026 as profit and loss and the cash basis overview show it; both have to agree. */
async function received() {
  const profit = ok(await a.get('/api/reports/profit-loss?year=2026')).totals.revenue;
  const cash = ok(await a.get('/api/reports/cash-basis?year=2026')).totals.income;
  assert.equal(profit, cash, 'profit and loss and cash basis overview agree');
  assert.equal(ok(await a.get('/api/dashboard')).kpis.totalRevenue, profit, 'dashboard agrees');
  return profit;
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../../src/db');
});

test.beforeEach(async () => {
  if (!enabled) return;
  await require('../helpers/testDb').reset();
  companyId = (await seedUser({ email: 'money@test.de', companyName: 'Money' })).company.id;
  a = app.client();
  await a.login('money@test.de');
  ok(await a.put('/api/settings/company', { cash_basis_report: true }));
  client = ok(await a.post('/api/clients', { name: 'Muster Handel' }), 201).id;
});

test.after(async () => {
  if (app) await app.close();
});

test('an invoice with a payment cannot be cancelled, one by one or in bulk; a credit note is the way', opts, async () => {
  const inv = await invoice(100);
  const part = await invoice(200);
  ok(await pay(119, { invoice_id: inv.id }), 201);
  ok(await pay(50, { invoice_id: part.id }), 201);
  const res = await cancel(inv.id);
  assert.equal(res.status, 409);
  assert.match(res.data.error, /Schreib stattdessen eine Gutschrift/);
  const open = await invoice(10);
  const bulk = ok(await a.post('/api/invoices/bulk', { action: 'status', status: 'cancelled', ids: [inv.id, part.id, open.id] }));
  assert.deepEqual(bulk.items.map((i) => !!i.ok), [false, false, true]);
  assert.deepEqual([(await load(inv.id)).status, (await load(part.id)).status, (await load(open.id)).status], ['paid', 'partial', 'cancelled']);
  assert.equal(await received(), 169);

  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  assert.equal(await received(), 169, 'the money is there until it is paid back');
  ok(await pay(119, { invoice_id: credit.id }), 201);
  assert.equal(await received(), 50);
  const refund = await cancel(credit.id);
  assert.equal(refund.status, 409, 'a refund stays as well');
  assert.doesNotMatch(refund.data.error, /Gutschrift/, 'no advice to write a credit note for a credit note');
});

test('a payment recorded by mistake is deleted, then the invoice can be cancelled', opts, async () => {
  const inv = await invoice(100);
  const { payment_id: id } = ok(await pay(119, { invoice_id: inv.id }), 201);
  assert.equal((await cancel(inv.id)).status, 409);
  assert.equal((await a.del(`/api/payments/${id}`)).status, 200);
  assert.equal(ok(await cancel(inv.id)).status, 'cancelled');
  assert.equal(await received(), 0);
});

test('a refused cancellation leaves the deposits of the final invoice applied', opts, async () => {
  const quote = ok(await a.post('/api/quotes', { client_id: client, items: [{ description: 'Leistung', quantity: 1, unit_price: 500, tax_rate: 19 }] }), 201);
  const deposit = ok(await a.post(`/api/quotes/${quote.id}/deposit`, { amount: 100 }), 201);
  ok(await a.post(`/api/invoices/${deposit.id}/status`, { status: 'sent' }));
  const final = ok(await a.post(`/api/quotes/${quote.id}/convert`));
  ok(await a.post(`/api/invoices/${final.id}/status`, { status: 'sent' }));
  ok(await pay(10, { invoice_id: final.id }), 201);
  const refused = await cancel(final.id);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /Anzahlungen wieder frei/);
  assert.equal((await load(deposit.id)).deposit_applied_to, final.id);
});

test('a paid invoice cancelled by an earlier version counts in every report', opts, async () => {
  const inv = await invoice(100);
  ok(await pay(119, { invoice_id: inv.id }), 201);
  await db.run("UPDATE invoices SET status='cancelled' WHERE id=?", inv.id);
  assert.equal(await received(), 119);
  assert.equal((await cancel(inv.id)).status, 200, 'cancelled stays cancelled');
});

test('money on a cancelled invoice in another currency is named until it has a rate', opts, async () => {
  const usd = await invoice(100, { currency: 'USD' });
  ok(await pay(119, { invoice_id: usd.id }), 201);
  await db.run("UPDATE invoices SET status='cancelled' WHERE id=?", usd.id);
  assert.equal(await received(), 0);
  for (const path of ['/api/reports/profit-loss?year=2026', '/api/reports/cash-basis?year=2026', '/api/dashboard']) {
    assert.equal(ok(await a.get(path)).skipped.length, 1, path);
  }
  ok(await a.put(`/api/invoices/${usd.id}/exchange-rate`, { exchange_rate: 0.5 }));
  assert.equal((await load(usd.id)).status, 'cancelled');
  assert.equal(await received(), 59.5);
});

test('a payment that fits no open invoice is refused and records nothing', opts, async () => {
  const none = await pay(119);
  assert.deepEqual([none.status, none.data.code, none.data.unallocated], [409, 'unallocated', 119]);
  assert.match(none.data.error, /Es wurde nichts erfasst: 119\.00 EUR von 119\.00 EUR/);

  const inv = await invoice(100);
  const more = await pay(150);
  assert.deepEqual([more.status, more.data.unallocated], [409, 31]);
  assert.equal((await pay(150, { allow_unallocated: 'true' })).status, 409, 'only the value true agrees');
  assert.equal(await count(), 0);
  assert.equal((await load(inv.id)).status, 'sent');
  assert.equal(await received(), 0);
});

test('with consent the rest is money received without an invoice and can be assigned later', opts, async () => {
  const inv = await invoice(100);
  const res = ok(await pay(150, { allow_unallocated: true }), 201);
  assert.deepEqual([res.applied.map((x) => [x.invoice_id, x.amount]), res.remaining], [[[inv.id, 119]], 31]);
  assert.equal(await received(), 150);
  assert.equal(Number(ok(await a.get(`/api/clients/${client}`)).total_paid), 150, 'also on the page of the client');
  const { user } = await seedUser({ email: 'money-v@test.de', companyId, role: 'viewer' });
  ok(await a.put(`/api/companies/users/${user.id}`, { role: 'viewer', permissions: { payments: 'none' } }));
  const viewer = app.client();
  await viewer.login('money-v@test.de');
  assert.equal(Number(ok(await viewer.get(`/api/clients/${client}`)).total_paid), 119, 'not without the read right for payments');
  const rest = (await a.get('/api/payments')).data.data.find((p) => p.id === res.unallocated_payment_id);
  assert.deepEqual([rest.invoice_id, rest.invoice_number, rest.amount], [null, null, 31]);
  const { message } = await db.get("SELECT message FROM activity_log WHERE company_id=? AND entity='payment' ORDER BY id DESC LIMIT 1", companyId);
  assert.match(message, /150 EUR erfasst, davon 31 EUR ohne Rechnung/);

  const next = await invoice(100);
  ok(await a.put(`/api/payments/${rest.id}`, { invoice_id: next.id }));
  assert.equal((await load(next.id)).balance, 88);
  assert.equal(await received(), 150);
  assert.equal((await a.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('the automatic allocation leaves out what a credit note has settled', opts, async () => {
  const first = await invoice(100);
  ok(await pay(50, { invoice_id: first.id }), 201);
  const credit = ok(await a.post(`/api/invoices/${first.id}/credit`, {}), 201);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  const second = await invoice(100);
  const res = ok(await pay(119), 201);
  assert.deepEqual(res.applied.map((x) => [x.invoice_id, x.amount]), [[second.id, 119]]);
  const proforma = await invoice(100, { invoice_type: 'proforma' });
  assert.deepEqual(ok(await pay(119), 201).applied.map((x) => x.invoice_id), [proforma.id], 'a pro forma invoice can be paid');
});

test('an amount in the company currency never settles an invoice in another currency by itself', opts, async () => {
  const usd = await invoice(100, { currency: 'USD', exchange_rate: 0.5 });
  const res = await pay(119);
  assert.deepEqual([res.status, res.data.unallocated], [409, 119]);
  assert.match(res.data.error, /in einer anderen Währung/);
  assert.equal((await load(usd.id)).amount_paid, 0);
  ok(await pay(119, { invoice_id: usd.id }), 201);
  assert.equal((await load(usd.id)).status, 'paid');
  assert.equal(await received(), 59.5);
});

test('cash without an invoice is in the cash book; the locked period stays closed', opts, async () => {
  ok(await a.put('/api/settings/company', { cash_book: true }));
  ok(await a.post('/api/cash-book/start', { date: '2026-03-01', amount: 0 }), 201);
  ok(await pay(20, { method: 'cash', allow_unallocated: true }), 201);
  const { entries } = ok(await a.get('/api/cash-book?period=2026-03'));
  assert.ok(entries.some((e) => e.kind === 'payment' && Number(e.amount) === 20), JSON.stringify(entries));
  await db.run("UPDATE companies SET lock_date='2026-03-31' WHERE id=?", companyId);
  assert.equal((await pay(20, { allow_unallocated: true })).status, 423);
});
