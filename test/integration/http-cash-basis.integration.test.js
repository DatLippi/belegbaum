'use strict';

/**
 * E2E: payment date of expenses and the cash basis report (EÜR, src/cashBasis.js): switch, rights, tenants, period lock,
 * the ways an expense is created, CSV.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let db;
let companyId;
let client;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../../src/db');
  companyId = (await seedUser({ email: 'cash-a@test.de', companyName: 'Kasse A' })).company.id;
  await seedUser({ email: 'cash-b@test.de', companyName: 'Kasse B' });
  a = app.client();
  await a.login('cash-a@test.de');
  b = app.client();
  await b.login('cash-b@test.de');
  client = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const expense = async (body) => ok(await a.post('/api/expenses', body), 201);
const report = async (year, c = a) => ok(await c.get(`/api/reports/cash-basis?year=${year}`));
const amounts = (rows) => Object.fromEntries(rows.map((r) => [r.code, r.amount]));

test('off by default; the switch turns it on for this company only', opts, async () => {
  assert.equal((await a.get('/api/reports/cash-basis')).status, 409);
  ok(await a.put('/api/settings/company', { cash_basis_report: true }));
  ok(await a.get('/api/reports/cash-basis'));
  assert.equal((await b.get('/api/reports/cash-basis')).status, 409);
  assert.equal((await a.get('/api/reports/cash-basis?year=26')).status, 400);
});

test('invoice from November, payment in December and January: each part counts in its year', opts, async () => {
  const inv = ok(await a.post('/api/invoices', {
    client_id: client, status: 'sent', invoice_date: '2025-11-10', items: [{ description: 'Leistung', quantity: 1, unit_price: 1000, tax_rate: 19 }],
  }), 201);
  ok(await a.post('/api/payments', { client_id: client, invoice_id: inv.id, amount: 595, payment_date: '2025-12-30' }), 201);
  ok(await a.post('/api/payments', { client_id: client, invoice_id: inv.id, amount: 595, payment_date: '2026-01-03' }), 201);
  assert.deepEqual(amounts((await report(2025)).income), { 112: 500, 140: 95 });
  assert.deepEqual(amounts((await report(2026)).income), { 112: 500, 140: 95 });
});

test('expense: date, open, not stated; changing between them', opts, async () => {
  const paid = await expense({ amount: 119, tax_amount: 19, category: 'Bürobedarf', expense_date: '2025-12-20', payment_date: '2026-01-15' });
  assert.equal(paid.payment_date, '2026-01-15');
  const open = await expense({ amount: 600, category: 'Miete', expense_date: '2026-02-01', payment_date: null });
  assert.deepEqual([open.payment_date, open.payment_open], [null, true]);
  const unknown = await expense({ amount: 50, category: 'Werbung', expense_date: '2026-02-01' });
  assert.deepEqual([unknown.payment_date, unknown.payment_open], [null, false]);
  assert.equal((await a.post('/api/expenses', { amount: 1, payment_date: '2026-02-30' })).status, 400);

  let r = await report(2026);
  assert.deepEqual(amounts(r.expenses), { 229: 100, 224: 50, 185: 19 });
  assert.equal(r.notices.payment_open.count, 1);
  assert.equal(r.notices.payment_assumed.count, 1);

  ok(await a.put(`/api/expenses/${open.id}`, { payment_date: '2026-02-03' }));
  const back = ok(await a.put(`/api/expenses/${unknown.id}`, { payment_date: '' }));
  assert.equal(back.payment_open, true);
  r = await report(2026);
  assert.deepEqual(amounts(r.expenses), { 150: 600, 229: 100, 185: 19 });
  assert.equal(r.totals.profit, 595 - 719);
});

test('orders and CSV files: an order is open, the file may name the day of payment', opts, async () => {
  const csv = 'Datum;Kategorie;Betrag;Bezahlt am\n2024-03-01;Miete;100;05.03.2024\n2024-03-01;Miete;200;offen\n2024-03-01;Miete;300;';
  ok(await a.post('/api/import/expenses', { csv }));
  const r = await report(2024);
  assert.deepEqual(amounts(r.expenses), { 150: 400 });
  assert.equal(r.notices.payment_open.total, 200);
  assert.equal(r.notices.payment_assumed.total, 300);
  const vendor = ok(await a.post('/api/vendors', { name: 'Holzhandel' }), 201);
  const po = ok(await a.post('/api/vendors/purchase-orders', { vendor_id: vendor.id, po_date: '2024-04-01', items: [{ description: 'Holz', quantity: 1, unit_price: 10, tax_rate: 19 }] }), 201);
  assert.equal(ok(await a.post(`/api/vendors/purchase-orders/${po.id}/expense`, {}), 201).payment_open, true);
});

test('period lock: an old invoice can be paid later, but no payment lands in or leaves the locked time', opts, async () => {
  const open = await expense({ amount: 70, category: 'Miete', expense_date: '2023-12-15', payment_date: null });
  const paid = await expense({ amount: 80, category: 'Miete', expense_date: '2023-12-15', payment_date: '2023-12-20' });
  const unknown = await expense({ amount: 90, category: 'Miete', expense_date: '2023-12-15' });
  const later = await expense({ amount: 95, category: 'Miete', expense_date: '2024-01-15', payment_date: '2024-01-15' });
  await db.run('UPDATE companies SET lock_date=? WHERE id=?', '2023-12-31', companyId);
  const put = async (e, body) => (await a.put(`/api/expenses/${e.id}`, body)).status;
  assert.equal(await put(open, { payment_date: '2023-12-28' }), 423);
  assert.equal(await put(open, { payment_date: '2024-01-05', amount: 71 }), 423);
  assert.equal(await put(open, { payment_date: '2024-01-05' }), 200);
  assert.equal(await put(paid, { payment_date: '2024-01-05' }), 423);
  assert.equal(await put(unknown, { payment_date: '2023-12-20' }), 423);
  // Not stated: the document date counts, so a later day or "unpaid" would change the locked year
  assert.equal(await put(unknown, { payment_date: '2024-01-08' }), 423);
  assert.equal(await put(unknown, { payment_date: null }), 423);
  assert.equal(await put(later, { payment_date: '2023-12-31' }), 423);
  assert.equal((await a.post('/api/expenses', { amount: 1, expense_date: '2024-01-02', payment_date: '2023-12-30' })).status, 423);
  assert.equal((await a.get('/api/audit/verify?deep=1')).data.data?.ok ?? (await a.get('/api/audit/verify?deep=1')).data.ok, true);
});

test('a payment without a chosen invoice never goes to a credit note', opts, async () => {
  const other = ok(await a.post('/api/clients', { name: 'Mit Gutschrift' }), 201).id;
  const doc = (type, unit_price, invoice_date) => a.post('/api/invoices', {
    client_id: other, status: 'sent', invoice_type: type, invoice_date, items: [{ description: 'Leistung', quantity: 1, unit_price, tax_rate: 19 }],
  });
  ok(await doc('credit', 100, '2025-03-01'), 201);
  const inv = ok(await doc('invoice', 1000, '2025-03-02'), 201);
  const res = ok(await a.post('/api/payments', { client_id: other, amount: 1190, payment_date: '2025-03-10' }), 201);
  assert.deepEqual(res.applied.map((x) => [x.invoice_id, x.amount]), [[inv.id, 1190]]);
});

test('CSV lists the single amounts; they add up to the report', opts, async () => {
  const res = await a.get('/api/reports/cash-basis?year=2026&format=csv');
  assert.equal(res.status, 200);
  const lines = String(res.text || res.data).replace(/^\ufeff/, '').trim().split(/\r?\n/);
  assert.match(lines[0], /Zahlungsdatum.*Zeile Anlage EÜR.*Kennzahl.*Betrag/);
  // Two entries of the payment, two of the office supplies, one of the rent
  assert.equal(lines.length, 6);
});

test('other company sees nothing of it; without the right for expenses there is no report', opts, async () => {
  ok(await b.put('/api/settings/company', { cash_basis_report: true }));
  const r = await report(2026, b);
  assert.deepEqual([r.income, r.expenses, r.notices.payment_open.count], [[], [], 0]);
  const user = await db.get('SELECT id FROM users WHERE email=?', 'cash-b@test.de');
  await db.run(`UPDATE company_users SET role='member', permissions=?::jsonb WHERE user_id=?`, JSON.stringify({ expenses: 'none' }), user.id);
  assert.equal((await b.get('/api/reports/cash-basis')).status, 403);
});
