'use strict';

/**
 * E2E: key figures of the dashboard with fixed data – revenue, open/overdue items (in the company currency), drafts,
 * expenses (year/month), status overview, number of clients, 12-month series, top clients, latest documents/payments;
 * data of another company does not count.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let utils;
let db;
let today;
let companyA;
const ids = {};
const expenses = [];

const inv = async (client, net, extra = {}) =>
  (await a.post('/api/invoices', { client_id: client, status: 'sent', items: [{ description: 'X', quantity: 1, unit_price: net, tax_rate: 0 }], ...extra })).data.data;
const setPaidAt = (id, date) => db.run('UPDATE invoices SET paid_at=? WHERE id=?', `${date} 12:00:00`, id);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  utils = require('../../src/utils');
  db = require('../../src/db');
  today = utils.businessToday();
  await require('../helpers/testDb').reset();
  companyA = (await seedUser({ email: 'dash-a@test.de', companyName: 'Dash A' })).company;
  await seedUser({ email: 'dash-b@test.de', companyName: 'Dash B' });
  a = app.client();
  await a.login('dash-a@test.de');
  const b = app.client();
  await b.login('dash-b@test.de');

  const client = async (name, extra = {}) => (await a.post('/api/clients', { name, ...extra })).data.data.id;
  ids.k1 = await client('K1');
  ids.k2 = await client('K2');
  ids.k3 = await client('K3');
  const archived = await client('K4 archiviert');
  await a.put(`/api/clients/${archived}`, { name: 'K4 archiviert', archived: true });

  // K1: paid (today), USD invoice half paid and overdue since yesterday (rate 0.5)
  ids.i1 = (await inv(ids.k1, 100)).id;
  await a.post('/api/payments', { client_id: ids.k1, invoice_id: ids.i1, amount: 100 });
  await setPaidAt(ids.i1, today);
  ids.i2 = (await inv(ids.k1, 200, { currency: 'USD', exchange_rate: 0.5, due_date: utils.addDays(today, -1) })).id;
  await a.post('/api/payments', { client_id: ids.k1, invoice_id: ids.i2, amount: 50 });
  // K2: draft 300, cancelled 400
  ids.i3 = (await inv(ids.k2, 300, { status: 'draft' })).id;
  ids.i4 = (await inv(ids.k2, 400)).id;
  await a.post(`/api/invoices/${ids.i4}/status`, { status: 'cancelled' });
  // K3: open (due in 10 days) 500, paid over a year ago 600
  ids.i5 = (await inv(ids.k3, 500, { due_date: utils.addDays(today, 10) })).id;
  const old = utils.addDays(today, -400);
  ids.i6 = (await inv(ids.k3, 600, { invoice_date: old, due_date: old })).id;
  await a.post('/api/payments', { client_id: ids.k3, invoice_id: ids.i6, amount: 600, payment_date: old });
  await setPaidAt(ids.i6, old);

  // Expenses: today, on 1 January, in the previous year, 13 months ago
  for (const [date, amount] of [[today, 10], [`${today.slice(0, 4)}-01-01`, 20], [`${Number(today.slice(0, 4)) - 1}-12-31`, 40], [utils.addDays(today, -400), 80]]) {
    await a.post('/api/expenses', { vendor: 'L', amount, expense_date: date });
    expenses.push({ date, amount });
  }

  // Company B must not contribute anything
  const kb = (await b.post('/api/clients', { name: 'KB' })).data.data.id;
  const ib = (await b.post('/api/invoices', { client_id: kb, status: 'sent', items: [{ description: 'B', quantity: 1, unit_price: 9999, tax_rate: 0 }] })).data.data;
  await b.post('/api/payments', { client_id: kb, invoice_id: ib.id, amount: 9999 });
  await b.post('/api/expenses', { vendor: 'B', amount: 9999, expense_date: today });
});

test.after(async () => {
  if (app) await app.close();
});

test('key figures in company currency, only the own company', opts, async () => {
  const d = (await a.get('/api/dashboard')).data.data;
  const sum = (filter) => expenses.filter(filter).reduce((s, e) => s + e.amount, 0);
  assert.deepEqual(d.kpis, {
    totalRevenue: 100 + 25 + 600, // paid amounts × rate, without cancellations
    openBalance: 75 + 500, // open balances × rate (without draft/cancellation/paid)
    overdue: 75,
    draftTotal: 300,
    expensesYear: sum((e) => e.date.startsWith(today.slice(0, 4))),
    expensesMonth: sum((e) => e.date.startsWith(today.slice(0, 7))),
    revenueMonth: 100,
    clientCount: 3,
  });
});

test('status overview, client ranking and latest documents/payments', opts, async () => {
  const d = (await a.get('/api/dashboard')).data.data;
  const status = Object.fromEntries(d.statusCounts.map((s) => [s.status, [Number(s.count), Number(s.total)]]));
  assert.deepEqual(status, { paid: [2, 700], partial: [1, 100], draft: [1, 300], cancelled: [1, 400], sent: [1, 500] });

  assert.deepEqual(d.topClients.map((c) => [c.name, Number(c.total)]), [['K3', 1100], ['K1', 200]], 'issued invoices only, no draft');

  assert.deepEqual(d.recentInvoices.map((i) => i.id), [ids.i6, ids.i5, ids.i4, ids.i3, ids.i2, ids.i1]);
  const eff = Object.fromEntries(d.recentInvoices.map((i) => [i.id, i.effective_status]));
  assert.deepEqual([eff[ids.i1], eff[ids.i2], eff[ids.i3], eff[ids.i4], eff[ids.i5]], ['paid', 'partial', 'draft', 'cancelled', 'sent']);
  assert.equal(d.recentInvoices.find((i) => i.id === ids.i2).client_name, 'K1');

  assert.equal(d.recentPayments.length, 3);
  assert.deepEqual(d.recentPayments.map((p) => Number(p.amount)), [600, 50, 100]);
});

test('12-month series: revenue by month of payment, expenses by document date', opts, async () => {
  const d = (await a.get('/api/dashboard')).data.data;
  const months = utils.lastMonths(today.slice(0, 7), 12);
  assert.deepEqual(d.revenueByMonth.map((r) => r.month), months);
  const expected = months.map((m) => ({
    month: m,
    revenue: m === today.slice(0, 7) ? 100 : 0,
    expenses: expenses.filter((e) => e.date.startsWith(m)).reduce((s, e) => s + e.amount, 0),
  }));
  assert.deepEqual(d.revenueByMonth, expected);
});

test('without read rights: key figures null, lists empty, areas in hidden', opts, async () => {
  const { user } = await seedUser({ email: 'dash-viewer@test.de', companyId: companyA.id, role: 'viewer' });
  const rights = { invoices: 'none', expenses: 'none', reports: 'none' };
  assert.equal((await a.put(`/api/companies/users/${user.id}`, { role: 'viewer', permissions: rights })).status, 200);
  const v = app.client();
  await v.login('dash-viewer@test.de');
  const d = (await v.get('/api/dashboard')).data.data;
  assert.equal(d.kpis.totalRevenue, null);
  assert.equal(d.kpis.expensesYear, null);
  assert.equal(d.kpis.clientCount, 3);
  assert.deepEqual(d.statusCounts, []);
  assert.deepEqual(d.topClients, []);
  assert.deepEqual(d.recentInvoices, []);
  assert.ok(d.revenueByMonth.every((r) => r.revenue === 0 && r.expenses === 0));
  assert.deepEqual([...d.hidden].sort(), ['expenses', 'invoices', 'reports']);
});
