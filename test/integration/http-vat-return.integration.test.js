'use strict';

/** E2E: figures for the advance VAT return (src/vatReturn.js): switch, rights, tenants, real documents, expenses, CSV, log. */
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
  companyId = (await seedUser({ email: 'vat-a@test.de', companyName: 'Steuer A' })).company.id;
  await seedUser({ email: 'vat-b@test.de', companyName: 'Steuer B' });
  a = app.client();
  await a.login('vat-a@test.de');
  b = app.client();
  await b.login('vat-b@test.de');
  client = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const line = (unit_price, tax_rate = 19) => ({ description: 'Leistung', quantity: 1, unit_price, tax_rate });
const issue = async (body) => ok(await a.post('/api/invoices', { client_id: client, status: 'sent', items: [line(1000)], ...body }), 201);
const pay = async (inv, amount, payment_date, extra = {}) => ok(await a.post('/api/payments', { client_id: inv.client_id, invoice_id: inv.id, amount, payment_date, ...extra }), 201);
const report = async (period, c = a) => ok(await c.get(`/api/reports/vat-return?period=${period}`));
const figures = (r) => Object.fromEntries(r.rows.map((x) => [x.code, [x.base, x.tax]]));
const settings = async (body, status = 200) => a.put('/api/settings/company', body).then((r) => assert.equal(r.status, status, JSON.stringify(r.data)));

test('off by default; period and settings are checked', opts, async () => {
  assert.equal((await a.get('/api/reports/vat-return?period=2026-03')).status, 409);
  await settings({ vat_return_report: true });
  assert.equal((await b.get('/api/reports/vat-return?period=2026-03')).status, 409, 'only for this company');
  for (const bad of ['2025-12', '2026-13', 'x']) assert.equal((await a.get(`/api/reports/vat-return?period=${bad}`)).status, 400);
  await settings({ vat_on_receipts_from: '2026-13-01' }, 400);
  await settings({ vat_on_receipts_from: '2026-05-01', vat_on_receipts_until: '2026-04-01' }, 400);
});

test('date of supply, payment and cash discount from real documents', opts, async () => {
  await settings({ cash_discount_enabled: true });
  const inv = await issue({ invoice_date: '2026-02-05', service_from: '2026-01-10', service_to: '2026-01-31' });
  await pay(inv, 1166.2, '2026-02-10', { cash_discount: 23.8 });
  await issue({ invoice_date: '2026-01-20', status: 'draft' });
  const january = await report('2026-01');
  assert.deepEqual([figures(january), january.notices.invoiced_later.map((x) => x.number)], [{ 81: [1000, 190] }, [inv.number]]);
  const february = await report('2026-02');
  assert.deepEqual([figures(february), february.notices.earlier_periods], [{ 81: [-20, -3.8] }, [{ id: inv.id, number: inv.number, month: '2026-01', locked: false }]]);
  await settings({ vat_on_receipts: true });
  assert.deepEqual(figures(await report('2026-01')), {});
  assert.deepEqual(figures(await report('2026-02')), { 81: [980, 186.2] });
  await settings({ vat_on_receipts: false });
  const entries = await db.all("SELECT message FROM activity_log WHERE company_id=? AND action='vat_on_receipts' ORDER BY id", companyId);
  assert.equal(entries.length, 2, 'each change of the method is logged');
});

test('deposit from a quote and its final invoice', opts, async () => {
  const quote = ok(await a.post('/api/quotes', { client_id: client, status: 'sent', items: [line(1000)] }), 201);
  const deposit = ok(await a.post(`/api/quotes/${quote.id}/deposit`, { percent: 40 }), 201);
  await db.run("UPDATE invoices SET invoice_date='2026-04-02', status='sent' WHERE id=?", deposit.id);
  assert.deepEqual(figures(await report('2026-04')), {});
  await pay({ id: deposit.id, client_id: client }, 476, '2026-04-20');
  assert.deepEqual(figures(await report('2026-04')), { 81: [400, 76] });
  const final = ok(await a.post(`/api/quotes/${quote.id}/convert`, {}));
  await db.run("UPDATE invoices SET invoice_date='2026-05-28', service_from='2026-05-20', service_to='2026-05-20', status='sent' WHERE id=?", final.id);
  assert.deepEqual(figures(await report('2026-05')), { 81: [600, 114] });
  assert.deepEqual(figures(await report('2026-Q2')), { 81: [1000, 190] });
});

test('credit note and payments without an issued invoice', opts, async () => {
  const inv = await issue({ invoice_date: '2026-06-01' });
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  await db.run("UPDATE invoices SET invoice_date='2026-07-01', status='sent' WHERE id=?", credit.id);
  await db.run("INSERT INTO payments (company_id, client_id, number, payment_date, amount) VALUES (?,?,'ZA-X','2026-07-02',50)", companyId, client);
  const july = await report('2026-07');
  assert.deepEqual([figures(july), july.notices.open_payments], [{ 81: [-1000, -190] }, { count: 1, total: 50 }]);
});

test('credit note in a foreign currency counts at the exchange rate of its invoice', opts, async () => {
  const inv = await issue({ invoice_date: '2026-10-01', currency: 'USD', exchange_rate: 0.5 });
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  await db.run("UPDATE invoices SET invoice_date='2026-11-01', status='sent' WHERE id=?", credit.id);
  const november = await report('2026-11');
  assert.deepEqual([figures(november), november.skipped], [{ 81: [-500, -95] }, []]);
});

test('expenses: VAT case on create, change, recurring; the wrong combination is refused', opts, async () => {
  const make = async (body, status = 201) => ok(await a.post('/api/expenses', { expense_date: '2026-08-03', ...body }), status);
  assert.equal((await a.post('/api/expenses', { amount: 119, tax_amount: 19, vat_case: 'eu_service' })).status, 400);
  const abroad = await make({ amount: 100, vat_case: 'eu_service' });
  assert.deepEqual([abroad.vat_case, abroad.vat_case_rate], ['eu_service', 19]);
  const ordinary = await make({ amount: 119, tax_amount: 19 });
  assert.deepEqual(figures(await report('2026-08')), { 46: [100, 19], 66: [null, 19], 67: [null, 19] });
  assert.equal((await a.put(`/api/expenses/${ordinary.id}`, { vat_case: 'eu_goods' })).status, 400);
  const changed = ok(await a.put(`/api/expenses/${abroad.id}`, { vat_case: 'eu_goods', vat_case_rate: 7 }));
  assert.deepEqual([changed.vat_case, changed.vat_case_rate], ['eu_goods', 7]);
  assert.deepEqual([ok(await a.put(`/api/expenses/${abroad.id}`, { vat_case: '' })).vat_case_rate], [null]);
  const template = ok(await a.post('/api/recurring-expenses', { vendor: 'Cloud', amount: 50, vat_case: 'reverse_charge', next_run_date: '2026-09-01', end_date: '2026-09-02' }), 201);
  assert.equal(template.vat_case, 'reverse_charge');
  ok(await a.post('/api/recurring-expenses/run', {}));
  assert.deepEqual(figures(await report('2026-09')), { 84: [50, 9.5], 67: [null, 9.5] });
});

test('CSV lists the documents behind the figures', opts, async () => {
  const res = await a.get('/api/reports/vat-return?period=2026-08&format=csv');
  assert.equal(res.status, 200);
  const lines = String(res.text || res.data).replace(/^\ufeff/, '').trim().split(/\r?\n/);
  assert.match(lines[0], /Datum.*Kennzahl.*Bemessungsgrundlage.*Steuer/);
  assert.equal(lines.length, 2);
});

test('another company sees nothing of it; without the right for expenses there is no report', opts, async () => {
  ok(await b.put('/api/settings/company', { vat_return_report: true }));
  const r = await report('2026-Q1', b);
  assert.deepEqual([r.rows, r.skipped, r.notices.open_payments.count], [[], [], 0]);
  const user = await db.get('SELECT id FROM users WHERE email=?', 'vat-b@test.de');
  await db.run(`UPDATE company_users SET role='member', permissions=?::jsonb WHERE user_id=?`, JSON.stringify({ expenses: 'none' }), user.id);
  assert.equal((await b.get('/api/reports/vat-return')).status, 403);
});

test('an offset credit note for a deposit counts in the month of the final invoice, whatever its own date', opts, async () => {
  const turnover = async () => figures(await report('2026-12'))[81];
  assert.equal(await turnover(), undefined);
  const post = async (url, body, status) => ok(await a.post(url, body), status);
  const quote = await post('/api/quotes', { client_id: client, items: [line(1000)] }, 201);
  const deposit = await post(`/api/quotes/${quote.id}/deposit`, { amount: 200 }, 201);
  ok(await a.post(`/api/invoices/${deposit.id}/status`, { status: 'sent' }));
  const credit = await post(`/api/invoices/${deposit.id}/credit`, {}, 201);
  ok(await a.put(`/api/invoices/${credit.id}`, { client_id: client, items: [line(100)] }));
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  const final = ok(await a.post(`/api/quotes/${quote.id}/convert`));
  ok(await a.put(`/api/invoices/${final.id}`, { client_id: client, items: [line(1000)], service_from: '2026-12-10', service_to: '2026-12-10' }));
  ok(await a.post(`/api/invoices/${final.id}/status`, { status: 'sent' }));
  // 900 from the final invoice, 200 from the deposit, less the credited 100
  assert.deepEqual(await turnover(), [1000, 190]);
});

test('credit note for a paid invoice: with the refund, and money that arrives after the credit note is taxed until then', opts, async () => {
  const turnover = async (period) => figures(await report(period))[81] || null;
  const credit = async (inv, date) => {
    const doc = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
    ok(await a.put(`/api/invoices/${doc.id}`, { invoice_date: date, items: doc.items }));
    return ok(await a.post(`/api/invoices/${doc.id}/status`, { status: 'sent' }));
  };
  const months = ['2027-04', '2027-06', '2027-07', '2027-08'];
  const all = async () => Promise.all(months.map(turnover));
  const paid = await issue({ invoice_date: '2027-04-14', items: [line(250)] });
  await pay(paid, 297.5, '2027-04-28');
  const first = await credit(paid, '2027-06-11');
  assert.deepEqual(await all(), [[250, 47.5], null, null, null]);
  assert.deepEqual((await report('2027-06')).notices.credits_not_paid_out, [first.number]);
  await pay(first, 297.5, '2027-07-16');
  assert.deepEqual(await all(), [[250, 47.5], null, [-250, -47.5], null]);
  assert.deepEqual((await report('2027-06')).notices.credits_not_paid_out, []);
  // Unpaid, credited in June, paid all the same in August: only the payment on the invoice lies in August
  const late = await issue({ invoice_date: '2027-04-14', items: [line(100)] });
  await credit(late, '2027-06-12');
  await pay(late, 119, '2027-08-02');
  assert.deepEqual(await all(), [[350, 66.5], [-100, -19], [-250, -47.5], [100, 19]]);
});

test('two credit notes for one invoice: a refund of the first moves the second, also in a month in which only the first has a document', opts, async () => {
  const inv = await issue({ invoice_date: '2027-09-01' });
  await pay(inv, 595, '2027-09-05');
  const half = async () => {
    const doc = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
    ok(await a.put(`/api/invoices/${doc.id}`, { invoice_date: '2027-10-01', items: [line(500)] }));
    return ok(await a.post(`/api/invoices/${doc.id}/status`, { status: 'sent' }));
  };
  const first = await half();
  ok(await a.post(`/api/invoices/${first.id}/status`, { status: 'cancelled' }));
  await half();
  ok(await a.post(`/api/invoices/${first.id}/status`, { status: 'sent' }));
  const turnover = async (period) => figures(await report(period))[81] || null;
  assert.deepEqual([await turnover('2027-10'), await turnover('2027-11')], [[-500, -95], null]);
  await pay(first, 595, '2027-11-08');
  assert.deepEqual([await turnover('2027-10'), await turnover('2027-11')], [[-500, -95], [-500, -95]]);
});

test('the check after an update does not blame a credit note for money that came after the update', opts, async () => {
  const { creditsDeductedEarly } = require('../../src/vatReturn');
  const inv = await issue({ invoice_date: '2026-10-05', items: [line(10)] });
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  const company = await db.get('SELECT * FROM companies WHERE id=?', companyId);
  const named = async (before) => (await creditsDeductedEarly(company, before)).some((d) => d.id === credit.id);
  const { now } = await db.get('SELECT now()::timestamp::text AS now');
  await pay(inv, 11.9, '2026-10-20');
  assert.deepEqual([await named(now), await named('2100-01-01 00:00:00')], [false, true]);
});
