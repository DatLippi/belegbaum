'use strict';

/**
 * E2E: the turn of the year 2026/2027 with a set clock. Half an hour after midnight in Germany it is still 31 December in UTC.
 * Only the clock of the server is set; the database keeps its own, so nothing here may depend on now() in SQL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const { mock } = test;
const EVE = '2026-12-31T22:30:00Z'; // 23:30 in Berlin
const NEW_YEAR = '2026-12-31T23:30:00Z'; // 1 January, 00:30 in Berlin
const items = [{ description: 'Wartung', quantity: 1, unit_price: 100, tax_rate: 19 }];
const day = (v) => String(v).slice(0, 10);

let app;
let db;
let a;
let clientId;
let last; // invoice of the old year

/** Sets the clock and signs in again, because a session does not outlive the jumps. */
async function at(time) {
  mock.timers.setTime(Date.parse(time));
  a = app.client();
  await a.login('jahr@test.de');
}

async function ok(request) {
  const res = await request;
  assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.data)}`);
  return res.data.data;
}
const invoice = (body = {}) => ok(a.post('/api/invoices', { client_id: clientId, status: 'sent', items, ...body }));
const report = (path) => ok(a.get(`/api/reports/${path}`));

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_TIMEZONE: 'Europe/Berlin' });
  ({ db } = require('../helpers/testDb'));
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'jahr@test.de', companyName: 'Jahr GmbH' });
  mock.timers.enable({ apis: ['Date'], now: Date.parse(EVE) });
  await at(EVE);
  await ok(a.put('/api/settings/company', { cash_basis_report: true, vat_return_report: true, asset_register: true }));
  await ok(a.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 1, fee: 0 }] }));
  clientId = (await ok(a.post('/api/clients', { name: 'Kunde', email: 'kunde@test.de' }))).id;
});

test.after(async () => {
  mock.timers.reset();
  if (app) await app.close();
});

test('31 December: numbers, reports and the period lock belong to 2026', opts, async () => {
  last = await invoice({ due_date: '2026-12-31', service_from: '2026-12-01', service_to: '2026-12-31' });
  assert.equal(day(last.invoice_date), '2026-12-31');
  assert.equal(last.number, 'RE-2026-0001');
  await ok(a.post('/api/payments', { client_id: clientId, invoice_id: last.id, amount: 19 }));
  await ok(a.post('/api/recurring', { client_id: clientId, frequency: 'monthly', start_date: '2026-12-31', items, service_period: 'date' }));
  await ok(a.post('/api/recurring', { client_id: clientId, frequency: 'monthly', start_date: '2027-01-01', items, service_period: 'previous' }));
  await ok(a.post('/api/recurring-expenses', { vendor: 'Vermieter', amount: 500, frequency: 'monthly', next_run_date: '2026-12-31' }));
  await ok(a.post('/api/assets', { name: 'Kamera', kind: 'office', method: 'linear', acquired_on: '2026-12-31', cost: 3600, useful_life: 3 }));

  await ok(a.post('/api/recurring-expenses/run'));
  const run = await ok(a.post('/api/recurring/run'));
  assert.deepEqual([run.created_count, run.errors], [1, []], 'the template for 1 January waits');
  assert.equal((await ok(a.get(`/api/invoices/${last.id}`))).effective_status, 'partial');
  assert.deepEqual(await ok(a.get('/api/dunning/preview')), [], 'due today is not overdue');
  assert.equal((await report('profit-loss')).year, '2026');
  assert.equal((await a.put('/api/settings/company', { lock_date: '2027-01-01' })).status, 400, 'tomorrow cannot be locked');
});

test('1 January, 00:30: new documents belong to 2027, although it is still 2026 in UTC', opts, async () => {
  await at(NEW_YEAR);
  const first = await invoice();
  assert.equal(day(first.invoice_date), '2027-01-01');
  assert.equal(first.number, 'RE-2027-0003', 'the year changes, the sequence goes on');
  const late = await invoice({ invoice_date: '2026-12-31' });
  assert.equal(late.number, 'RE-2027-0004', 'the year in the number is that of the day on which it is assigned');

  const preview = await ok(a.get('/api/dunning/preview'));
  assert.deepEqual(preview.map((p) => [p.invoice.id, p.days_overdue]), [[last.id, 1]]);
});

test('1 January: recurring invoices for the month before belong to December', opts, async () => {
  const run = await ok(a.post('/api/recurring/run'));
  assert.deepEqual([run.created_count, run.errors], [1, []]);
  const made = await ok(a.get(`/api/invoices/${run.created[0].invoice_id}`));
  assert.deepEqual([day(made.invoice_date), day(made.service_from), day(made.service_to)], ['2027-01-01', '2026-12-01', '2026-12-31']);
  await db.run("UPDATE invoices SET status='sent' WHERE id=?", made.id);
  const december = await report('vat-return?period=2026-12');
  assert.ok(december.notices.invoiced_later.some((x) => x.number === made.number), 'named in the return for December');
});

test('1 January: every report shows the new year first and still the old one', opts, async () => {
  assert.deepEqual([(await report('profit-loss')).year, (await report('profit-loss')).totals.revenue], ['2027', 0]);
  assert.equal((await report('profit-loss?year=2026')).totals.revenue, 19);
  const tax = await report('tax-summary');
  assert.deepEqual([tax.from, tax.to, tax.totals.net], ['2027-01-01', '2027-01-01', 200]);
  assert.equal((await report('tax-summary?from=2026-01-01&to=2026-12-31')).totals.net, 200);
  assert.equal((await report('vat-return')).period, '2027-01');
  const { kpis, revenueByMonth } = await ok(a.get('/api/dashboard'));
  assert.deepEqual([kpis.revenueMonth, kpis.expensesYear], [0, 0]);
  assert.deepEqual(revenueByMonth.slice(-2).map((m) => [m.month, m.revenue]), [['2026-12', 19], ['2027-01', 0]]);
});

test('1 January: depreciation and forms go by year, a form that does not exist yet is named', opts, async () => {
  const depreciation = async (year) => (await ok(a.get(`/api/assets?year=${year}`)));
  const [old, next] = [await depreciation(2026), await depreciation(2027)];
  assert.deepEqual([old.assets[0].depreciation, old.form, old.form_pending], [100, true, false], 'one month of three years');
  assert.deepEqual([next.assets[0].depreciation, next.assets[0].book_start, next.form, next.form_pending], [1200, 3500, false, true]);
  const [y26, y27] = [await report('cash-basis?year=2026'), await report('cash-basis?year=2027')];
  assert.deepEqual([y26.form.year, y26.form_pending], [2026, false]);
  assert.deepEqual([y27.form, y27.form_pending], [null, true]);
  assert.deepEqual([(await report('vat-return?period=2026-12')).form.year, (await report('vat-return?period=2027-01')).form.year], [2026, 2027]);
});

test('January: a lock up to 31 December closes the old year and leaves the new one open', opts, async () => {
  await ok(a.put('/api/settings/company', { lock_date: '2026-12-31' }));
  const refused = await a.post('/api/invoices', { client_id: clientId, items, invoice_date: '2026-12-31' });
  assert.equal(refused.status, 423);
  assert.equal(day((await invoice()).invoice_date), '2027-01-01');
  assert.equal((await a.post('/api/expenses', { vendor: 'Büro', amount: 5, expense_date: '2026-12-31' })).status, 423);
});

test('VAT paid up to 10 January belongs to the old year, also when that is a Sunday', opts, async () => {
  await at('2027-01-11T09:00:00Z');
  for (const date of ['2027-01-10', '2027-01-11']) {
    await ok(a.post('/api/expenses', { vendor: 'Finanzamt', category: 'Umsatzsteuer ans Finanzamt', amount: 19, expense_date: date, payment_date: date }));
  }
  const paid = async (year) => (await report(`cash-basis?year=${year}`)).expenses.find((r) => r.code === '186')?.amount;
  assert.deepEqual([await paid(2026), await paid(2027)], [19, 19]);
});

test('templates for the 31st run once in every month, also in February', opts, async () => {
  for (const time of ['2027-01-31T09:00:00Z', '2027-02-28T09:00:00Z', '2027-03-31T09:00:00Z']) {
    await at(time);
    await ok(a.post('/api/recurring/run'));
    await ok(a.post('/api/recurring-expenses/run'));
  }
  const days = async (sql) => (await db.all(sql)).map((r) => day(r.d));
  const months = ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31'];
  assert.deepEqual(await days("SELECT expense_date AS d FROM expenses WHERE vendor='Vermieter' ORDER BY 1"), months);
  assert.deepEqual(await days('SELECT invoice_date AS d FROM invoices WHERE service_from=invoice_date ORDER BY 1'), months);
});

test('a timer started after midnight in Germany counts for the new day', opts, async () => {
  await ok(a.post('/api/time/timer/start', { description: 'Nacht' }));
  await db.run("UPDATE running_timers SET started_at = ?::timestamptz AT TIME ZONE current_setting('TimeZone')", '2025-12-31T23:30:00Z');
  assert.equal(day((await ok(a.post('/api/time/timer/stop'))).entry_date), '2026-01-01');
});
