'use strict';

/**
 * E2E: dashboard and profit and loss count every payment in the month of its payment date, no matter when it was
 * recorded or when the invoice was issued: backdated payments, part payments, turn of the year, credit notes, foreign
 * currency, cash discount, pro forma and cancelled invoices, payments without an invoice, read rights.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let db;
let months;
let client;

const ok = (res, status) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const invoice = async (total, date, extra = {}) =>
  ok(await a.post('/api/invoices', {
    client_id: client, status: 'sent', invoice_date: date, due_date: date,
    items: [{ description: 'X', quantity: 1, unit_price: total, tax_rate: 0 }], ...extra,
  }), 201);
const pay = async (doc, amount, date, extra = {}) =>
  ok(await a.post('/api/payments', { client_id: client, invoice_id: doc.id, amount, payment_date: date, ...extra }), 201);
const nonZero = (rows) => Object.fromEntries(rows.filter((r) => r.revenue).map((r) => [r.month, r.revenue]));

/** Receipts per month of the chart and of the reports of the same months; both have to agree. */
async function receipts() {
  const d = (await a.get('/api/dashboard')).data.data;
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  const reports = await Promise.all(years.map((y) => a.get(`/api/reports/profit-loss?year=${y}`)));
  const rows = reports.flatMap((r) => r.data.data.months).filter((r) => months.includes(r.month));
  const chart = nonZero(d.revenueByMonth);
  assert.deepEqual(nonZero(rows), chart, 'dashboard and profit and loss agree');
  assert.equal(d.kpis.revenueMonth, chart[months.at(-1)] || 0, 'key figure and chart agree');
  return { chart, total: d.kpis.totalRevenue };
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const { businessToday, lastMonths } = require('../../src/utils');
  months = lastMonths(businessToday().slice(0, 7), 12);
  db = require('../../src/db');
});

test.beforeEach(async () => {
  if (!enabled) return;
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'months@test.de', companyName: 'Months' });
  a = app.client();
  await a.login('months@test.de');
  client = ok(await a.post('/api/clients', { name: 'K' }), 201).id;
});

test.after(async () => {
  if (app) await app.close();
});

test('a payment recorded later counts in the month of its payment date', opts, async () => {
  await pay(await invoice(100, `${months[7]}-10`), 100, `${months[9]}-28`);
  assert.deepEqual(await receipts(), { chart: { [months[9]]: 100 }, total: 100 });
});

test('part payments count in their own months, also before the invoice is settled', opts, async () => {
  const inv = await invoice(300, `${months[5]}-10`);
  await pay(inv, 100, `${months[6]}-01`);
  assert.deepEqual((await receipts()).chart, { [months[6]]: 100 });
  await pay(inv, 200, `${months[8]}-01`);
  assert.deepEqual(await receipts(), { chart: { [months[6]]: 100, [months[8]]: 200 }, total: 300 });
});

test('first and last day of a month and the turn of the year', opts, async () => {
  const inv = await invoice(60, '2024-12-10');
  await pay(inv, 10, '2024-12-31');
  await pay(inv, 20, '2025-01-01');
  await pay(inv, 30, '2025-01-31');
  const year = async (y) => {
    const d = (await a.get(`/api/reports/profit-loss?year=${y}`)).data.data;
    return [nonZero(d.months), d.totals.revenue];
  };
  assert.deepEqual(await year(2024), [{ '2024-12': 10 }, 10]);
  assert.deepEqual(await year(2025), [{ '2025-01': 50 }, 50]);
});

test('a changed or deleted payment moves or disappears', opts, async () => {
  const { payment_id: id } = await pay(await invoice(100, `${months[6]}-10`), 100, `${months[7]}-05`);
  ok(await a.put(`/api/payments/${id}`, { payment_date: `${months[8]}-05` }), 200);
  assert.deepEqual((await receipts()).chart, { [months[8]]: 100 });
  assert.equal((await a.del(`/api/payments/${id}`)).status, 200);
  assert.deepEqual(await receipts(), { chart: {}, total: 0 });
});

test('a paid out credit note reduces the month of the refund', opts, async () => {
  const inv = await invoice(500, `${months[5]}-10`);
  await pay(inv, 500, `${months[6]}-10`);
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }), 200);
  await pay(credit, 500, `${months[8]}-10`);
  assert.deepEqual(await receipts(), { chart: { [months[6]]: 500, [months[8]]: -500 }, total: 0 });
});

test('foreign currency, cash discount, pro forma and cancelled invoices', opts, async () => {
  await pay(await invoice(200, `${months[4]}-01`, { currency: 'USD', exchange_rate: 0.5 }), 200, `${months[4]}-10`);
  const company = await db.get("SELECT id FROM companies WHERE name='Months'");
  await db.run('UPDATE companies SET cash_discount_enabled=true WHERE id=?', company.id);
  await pay(await invoice(100, `${months[5]}-01`), 98, `${months[5]}-05`, { cash_discount: 2 });
  await pay(await invoice(400, `${months[6]}-01`, { invoice_type: 'proforma' }), 400, `${months[6]}-05`);
  const cancelled = await invoice(70, `${months[7]}-01`);
  await pay(cancelled, 70, `${months[7]}-05`);
  await db.run("UPDATE invoices SET status='cancelled' WHERE id=?", cancelled.id);
  assert.deepEqual(await receipts(), { chart: { [months[4]]: 100, [months[5]]: 98, [months[6]]: 400, [months[7]]: 70 }, total: 668 }, 'the money on the cancelled invoice is there');
});

test('a payment without an invoice counts, one of another company does not', opts, async () => {
  const { payment_id: id } = await pay(await invoice(80, `${months[6]}-01`), 80, `${months[6]}-05`);
  ok(await a.put(`/api/payments/${id}`, { invoice_id: null }), 200);
  await seedUser({ email: 'months-b@test.de', companyName: 'Months B' });
  const b = app.client();
  await b.login('months-b@test.de');
  const other = ok(await b.post('/api/clients', { name: 'B' }), 201).id;
  const doc = ok(await b.post('/api/invoices', { client_id: other, status: 'sent', items: [{ description: 'B', quantity: 1, unit_price: 999, tax_rate: 0 }] }), 201);
  ok(await b.post('/api/payments', { client_id: other, invoice_id: doc.id, amount: 999, payment_date: `${months[6]}-05` }), 201);
  assert.deepEqual(await receipts(), { chart: { [months[6]]: 80 }, total: 80 });
});

test('a refund cannot be taken off its credit note, only moved to another one or deleted', opts, async () => {
  const inv = await invoice(500, `${months[5]}-10`);
  await pay(inv, 500, `${months[6]}-10`);
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }), 200);
  const { payment_id: id } = await pay(credit, 500, `${months[8]}-10`);
  const before = await receipts();
  for (const none of [null, '', 0]) {
    const res = await a.put(`/api/payments/${id}`, { invoice_id: none });
    assert.equal(res.status, 409);
    assert.match(res.data.error, /Rückzahlung zur Gutschrift/);
  }
  // Moving must not change the sign either, in both directions
  const open = await invoice(500, `${months[7]}-10`);
  assert.equal((await a.put(`/api/payments/${id}`, { invoice_id: open.id })).status, 409);
  const { payment_id: received } = await pay(open, 100, `${months[8]}-11`);
  assert.equal((await a.put(`/api/payments/${received}`, { invoice_id: credit.id })).status, 409);
  assert.equal((await a.del(`/api/payments/${received}`)).status, 200);
  assert.equal((await db.get('SELECT invoice_id FROM payments WHERE id=?', id)).invoice_id, credit.id);
  assert.deepEqual(await receipts(), before);
  ok(await a.put(`/api/payments/${id}`, { notes: 'x' }), 200);

  // Taken off by an earlier version: assigning it again corrects the figures
  await db.run('UPDATE payments SET invoice_id=NULL WHERE id=?', id);
  assert.equal((await receipts()).total, 1000);
  ok(await a.put(`/api/payments/${id}`, { notes: 'still possible' }), 200);
  ok(await a.put(`/api/payments/${id}`, { invoice_id: credit.id }), 200);
  assert.deepEqual(await receipts(), before);
  assert.equal((await a.del(`/api/payments/${id}`)).status, 200);
  assert.equal((await receipts()).total, 500);
});

test('a payment cannot be taken off an invoice with a foreign currency or an exchange rate', opts, async () => {
  for (const extra of [{ currency: 'USD', exchange_rate: 0.5 }, { currency: 'USD' }, { exchange_rate: 0.5 }]) {
    const { payment_id: id } = await pay(await invoice(200, `${months[4]}-01`, extra), 200, `${months[4]}-10`);
    const before = await receipts();
    const res = await a.put(`/api/payments/${id}`, { invoice_id: null });
    assert.equal(res.status, 409, JSON.stringify(extra));
    assert.match(res.data.error, /Wechselkurs/);
    const other = await invoice(200, `${months[4]}-02`, extra.currency ? {} : { currency: 'USD', exchange_rate: 0.5 });
    assert.equal((await a.put(`/api/payments/${id}`, { invoice_id: other.id })).status, 409);
    assert.deepEqual(await receipts(), before);
  }
});

test('a payment moves between invoices in the same currency and takes the rate of the new one', opts, async () => {
  const { payment_id: id } = await pay(await invoice(200, `${months[4]}-01`, { currency: 'USD', exchange_rate: 0.5 }), 200, `${months[4]}-10`);
  const other = await invoice(200, `${months[4]}-02`, { currency: 'USD', exchange_rate: 0.8 });
  ok(await a.put(`/api/payments/${id}`, { invoice_id: other.id }), 200);
  assert.deepEqual(await receipts(), { chart: { [months[4]]: 160 }, total: 160 });
});

test('revenue needs the read right for payments', opts, async () => {
  await pay(await invoice(100, `${months[10]}-01`), 100, `${months[10]}-05`);
  const company = await db.get("SELECT id FROM companies WHERE name='Months'");
  const { user } = await seedUser({ email: 'months-v@test.de', companyId: company.id, role: 'viewer' });
  ok(await a.put(`/api/companies/users/${user.id}`, { role: 'viewer', permissions: { payments: 'none' } }), 200);
  const v = app.client();
  await v.login('months-v@test.de');
  const d = (await v.get('/api/dashboard')).data.data;
  assert.equal(d.kpis.totalRevenue, null);
  assert.equal(d.kpis.revenueMonth, null);
  assert.ok(d.revenueByMonth.every((r) => r.revenue === null && r.expenses === 0), 'hidden revenue is not zero, expenses stay');
  assert.equal(d.kpis.openBalance, 0, 'the other figures of the invoices stay');
  assert.deepEqual(d.hidden, ['payments']);
  assert.equal((await v.get('/api/reports/profit-loss')).status, 403);
});
