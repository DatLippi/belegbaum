'use strict';

/**
 * E2E: cases in which two reports showed different figures for the same money, found by the random sequences
 * (`http-random-sequences.integration.test.js`). Each has its own test here, with amounts worked out by hand.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let client;

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const line = (net, rate) => ({ description: 'Leistung', quantity: 1, unit_price: net, tax_rate: rate });
const invoice = async (items, more = {}) => ok(await a.post('/api/invoices', {
  client_id: client, status: 'sent', invoice_date: '2026-03-02', due_date: '2026-03-16', items, ...more,
}), 201);
const pay = async (doc, amount, date = '2026-03-10') => ok(await a.post('/api/payments', { client_id: client, invoice_id: doc.id, amount, payment_date: date }), 201);
const report = async (path) => ok(await a.get(`/api/reports/${path}`));
const income = async () => Object.fromEntries((await report('cash-basis?year=2026')).income.map((r) => [r.code, r.amount]));
/** Income of the year in every report that shows it. */
async function everywhere() {
  const built = await a.post('/api/reports/builder/run', { definition: { entity: 'payments', metrics: [{ fn: 'sum', field: 'amount' }] } });
  return [ok(await a.get('/api/dashboard')).kpis.totalRevenue, (await report('profit-loss?year=2026')).totals.revenue, (await report('cash-basis?year=2026')).totals.income, Number(ok(built)[0].sum_amount)];
}

test.before(async () => {
  if (enabled) app = await startApp();
});

test.beforeEach(async () => {
  if (!enabled) return;
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'gleich@test.de' });
  a = app.client();
  await a.login('gleich@test.de');
  ok(await a.put('/api/settings/company', { cash_basis_report: true, vat_return_report: true, cash_discount_enabled: true, datev_chart: '03' }));
  client = ok(await a.post('/api/clients', { name: 'Kunde' }), 201).id;
});

test.after(async () => {
  if (app) await app.close();
});

test('an invoice is not reduced below what has been paid; a credit note and its refund are the way', opts, async () => {
  const doc = await invoice([line(100, 19)]);
  await pay(doc, 60);
  ok(await a.put(`/api/invoices/${doc.id}`, { items: [line(80, 19)] }));
  await pay(doc, 35.2);
  const res = await a.put(`/api/invoices/${doc.id}`, { items: [line(70, 19)] });
  assert.equal(res.status, 409);
  assert.match(res.data.error, /95,20 EUR bezahlt.*Gutschrift/);
  const credit = ok(await a.post(`/api/invoices/${doc.id}/credit`), 201);
  ok(await a.put(`/api/invoices/${credit.id}`, { items: [line(10, 19)] }));
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  await pay(credit, 11.9);
  const smaller = await a.put(`/api/invoices/${credit.id}`, { items: [line(5, 19)] });
  assert.deepEqual([smaller.status, /ausgezahlt/.test(smaller.data.error)], [409, true]);
  assert.equal((await report('aged-receivables')).total, 0);
  assert.deepEqual(await everywhere(), [83.3, 83.3, 83.3, 83.3]);
  // A pro forma invoice is no claim
  const draft = await invoice([line(100, 19)], { invoice_type: 'proforma' });
  await pay(draft, 119);
  ok(await a.put(`/api/invoices/${draft.id}`, { items: [line(80, 19)] }));
});

test('an invoice that was reduced after its payment: what the client gets back is an open item, as on the page of the client', opts, async () => {
  const doc = await invoice([line(80, 19)]);
  await invoice([line(50, 19)]);
  // Up to version 0.13.1 the invoice could be reduced from 119.00 to 95.20 after the payment
  await pay(doc, 95.2);
  const { db } = require('../helpers/testDb');
  await db.run('UPDATE payments SET amount=119 WHERE invoice_id=?', doc.id);
  await db.run('UPDATE invoices SET amount_paid=119, balance=-23.8 WHERE id=?', doc.id);
  // 59.50 open, 119 − 95.20 = 23.80 to be paid back
  const aged = await report('aged-receivables');
  assert.deepEqual([aged.total, aged.buckets.current, aged.count], [35.7, -23.8, 2]);
  const { openBalance, overdue } = ok(await a.get('/api/dashboard')).kpis;
  assert.deepEqual([openBalance, overdue], [35.7, 59.5], 'it does not hide what is overdue');
  assert.equal(Number(ok(await a.get(`/api/clients/${client}`)).open_balance), 35.7);
});

test('money on a pro forma invoice: cash basis overview and VAT return both say that its VAT is unknown', opts, async () => {
  const doc = await invoice([line(100, 19)], { invoice_type: 'proforma' });
  await pay(doc, 119);
  assert.deepEqual(await income(), { unassigned: 119 });
  for (const receipts of [false, true]) {
    ok(await a.put('/api/settings/company', { vat_on_receipts: receipts }));
    const r = await report('vat-return?period=2026-03');
    assert.deepEqual([r.rows, r.notices.open_payments], [[], { count: 1, total: 119 }]);
  }
  assert.deepEqual(await everywhere(), [119, 119, 119, 119]);

  // In another currency without a rate: named, not counted as 0
  const dollars = await invoice([line(500, 0)], { invoice_type: 'proforma', currency: 'USD' });
  await pay(dollars, 500);
  const r = await report('vat-return?period=2026-03');
  assert.deepEqual([r.notices.open_payments, r.skipped.map((s) => [s.type, s.number, s.reason])], [{ count: 1, total: 119 }, [['payment', dollars.number, 'currency']]]);
});

test('report builder: a paid out credit note reduces the payments, as in all other reports', opts, async () => {
  const doc = await invoice([line(100, 19)]);
  await pay(doc, 119);
  const credit = ok(await a.post(`/api/invoices/${doc.id}/credit`), 201);
  ok(await a.put(`/api/invoices/${credit.id}`, { items: [line(40, 19)] }));
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  await pay(credit, 47.6, '2026-04-01');
  assert.deepEqual(await everywhere(), [71.4, 71.4, 71.4, 71.4]);
  const { data } = await a.post('/api/reports/builder/run', { definition: { entity: 'payments', columns: ['payment_date', 'document_amount'] } });
  assert.deepEqual(data.data.map((r) => Number(r.document_amount)).sort((x, y) => x - y), [-47.6, 119]);
});

test('another currency: part payments add up to the converted invoice in every report', opts, async () => {
  // 100.03 × 0.9137 = 91.397411 → 91.40. Converted one by one, 33.34, 33.34 and 33.35 give 30.46 + 30.46 + 30.47 = 91.39
  const doc = await invoice([line(100.03, 0)], { currency: 'USD', exchange_rate: 0.9137, tax_mode: 'reverse_charge' });
  for (const [amount, date] of /** @type {[number, string][]} */ ([[33.34, '2026-03-10'], [33.34, '2026-04-10'], [33.35, '2026-05-10']])) await pay(doc, amount, date);
  assert.deepEqual(await everywhere(), [91.4, 91.4, 91.4, 91.4]);
  const months = Object.fromEntries((await report('profit-loss?year=2026')).months.map((m) => [m.month, m.revenue]));
  // 30.462758 → 30.46; 66.68 → 60.925516 → 60.93; the rest up to 91.40
  assert.deepEqual([months['2026-03'], months['2026-04'], months['2026-05']], [30.46, 30.47, 30.47]);
});

test('another currency: every document is converted once, so VAT report, VAT return and DATEV show the same cents', opts, async () => {
  // Three times 10.05 × 1.05 = 10.5525 → 10.55 each, 31.65. Added up first, it would be 31.6575 → 31.66
  for (let i = 0; i < 3; i++) await invoice([line(10.05, 0)], { currency: 'CHF', exchange_rate: 1.05, tax_mode: 'reverse_charge' });
  const range = 'from=2026-03-01&to=2026-03-31';
  assert.deepEqual((await report(`tax-summary?${range}`)).rows, [{ tax_rate: 0, net: 31.65, tax: 0 }]);
  assert.deepEqual((await report('vat-return?period=2026-03')).rows.map((r) => [r.code, r.net]), [['60', 31.65]]);
  const lines = (await a.get(`/api/exports/datev.csv?${range}`)).data.trim().split('\r\n').slice(2);
  assert.deepEqual(lines.map((l) => l.split(';')[0]), ['10,55', '10,55', '10,55']);
  assert.equal((await report(`sales-by-client?${range}`)).rows[0].total, 31.65);
  assert.equal((await report('aged-receivables')).total, 31.65);
});
