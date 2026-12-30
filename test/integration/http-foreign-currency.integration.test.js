'use strict';

/**
 * E2E: invoices and expenses in another currency. Every report shows the same amounts in the company currency. A document without an
 * exchange rate (invoice) or converted amount (expense) counts nowhere and is named everywhere, until somebody enters it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let db;
let client;
let today;
let year;

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const invoice = async (total, extra = {}) => ok(await a.post('/api/invoices', {
  client_id: client, status: 'sent', invoice_date: today, due_date: today, currency: 'USD',
  items: [{ description: 'X', quantity: 1, unit_price: total, tax_rate: 0 }], tax_mode: 'reverse_charge', ...extra,
}), 201);
const pay = async (inv, amount) => ok(await a.post('/api/payments', { client_id: client, invoice_id: inv.id, amount, payment_date: today }), 201);
const expense = async (amount, extra = {}) => ok(await a.post('/api/expenses', {
  vendor: 'Cloud Inc.', category: 'Software/Abos', amount, expense_date: today, payment_date: today, currency: 'USD', ...extra,
}), 201);
const report = async (path) => ok(await a.get(`/api/reports/${path}`));
const run = async (definition) => (await a.post('/api/reports/builder/run', { definition })).data;
const names = (skipped) => [...new Set(skipped.map((s) => `${s.type} ${s.number}`))].sort();

/** Income and expenses of the year in every report that shows them, and what each one leaves out. */
async function everywhere() {
  const range = `from=${year}-01-01&to=${year}-12-31`;
  const dash = ok(await a.get('/api/dashboard'));
  const pl = await report(`profit-loss?year=${year}`);
  const cash = await report(`cash-basis?year=${year}`);
  const categories = await report(`expenses-by-category?${range}`);
  const sales = await report(`sales-by-client?${range}`);
  const paid = await run({ entity: 'payments', metrics: [{ fn: 'sum', field: 'amount' }] });
  const spent = await run({ entity: 'expenses', metrics: [{ fn: 'sum', field: 'amount' }] });
  const list = await a.get('/api/expenses');
  const datev = await a.get(`/api/exports/datev/check?${range}`);
  const sum = (r) => Number(r.data[0]?.[r.columns[0].key] ?? 0);
  return {
    income: [dash.kpis.totalRevenue, pl.totals.revenue, cash.totals.income, sales.rows.reduce((s, r) => s + r.paid, 0), sum(paid)],
    expenses: [dash.kpis.expensesYear, pl.totals.expenses, cash.totals.expenses, categories.total, sum(spent), list.data.total],
    skipped: {
      dashboard: names(dash.skipped), pl: names(pl.skipped), cash: names(cash.skipped), categories: names(categories.skipped),
      sales: names(sales.skipped), paid: names(paid.skipped), spent: names(spent.skipped), datev: names(datev.data.data.skipped),
    },
    without_rate: list.data.without_rate,
  };
}
const all = (values, expected) => assert.deepEqual(values, values.map(() => expected));

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../../src/db');
  today = require('../../src/utils').businessToday();
  year = today.slice(0, 4);
});

test.beforeEach(async () => {
  if (!enabled) return;
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'usd@test.de', companyName: 'Dollar' });
  a = app.client();
  await a.login('usd@test.de');
  ok(await a.put('/api/settings/company', { cash_basis_report: true, vat_return_report: true, asset_register: true }));
  client = ok(await a.post('/api/clients', { name: 'Harbor Inc.', country: 'USA' }), 201).id;
});

test.after(async () => {
  if (app) await app.close();
});

test('invoice without a rate: counts nowhere, is named everywhere, and counts the same everywhere with its rate', opts, async () => {
  const inv = await invoice(100);
  await pay(inv, 100);
  let r = await everywhere();
  all(r.income, 0);
  const doc = `invoice ${inv.number}`;
  const payment = `payment ${inv.number}`;
  assert.deepEqual(r.skipped, { dashboard: [doc], pl: [payment], cash: [payment], categories: [], sales: [doc], paid: [payment], spent: [], datev: [doc] });

  ok(await a.put(`/api/invoices/${inv.id}/exchange-rate`, { exchange_rate: 0.9137 }));
  r = await everywhere();
  all(r.income, 91.37);
  for (const list of Object.values(r.skipped)) assert.deepEqual(list, []);
  // Issued and paid: the document itself stays as it is
  const after = ok(await a.get(`/api/invoices/${inv.id}`));
  assert.deepEqual([after.total, after.status, after.number, Number(after.exchange_rate)], [100, 'paid', inv.number, 0.9137]);
  assert.equal((await a.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('expense without a converted amount: counts nowhere, is named everywhere, and counts the same everywhere with it', opts, async () => {
  const e = await expense(100);
  assert.equal(e.base_amount, null);
  await expense(40, { currency: 'EUR', vendor: 'Papier' });
  let r = await everywhere();
  all(r.expenses, 40);
  const doc = ['expense Cloud Inc.'];
  assert.deepEqual(r.skipped, { dashboard: doc, pl: doc, cash: doc, categories: doc, sales: [], paid: [], spent: doc, datev: doc });
  assert.equal(r.without_rate, 1);
  assert.deepEqual((await a.get('/api/expenses?rate=missing')).data.data.map((x) => x.id), [e.id]);

  assert.equal(ok(await a.put(`/api/expenses/${e.id}`, { base_amount: 92.35 })).base_amount, 92.35);
  r = await everywhere();
  all(r.expenses, 132.35);
  for (const list of Object.values(r.skipped)) assert.deepEqual(list, []);
  assert.equal(r.without_rate, 0);
});

test('open items: without a rate named instead of 1:1; the client pages show them in their own currency', opts, async () => {
  const usd = await invoice(100);
  await invoice(50, { currency: 'EUR' });
  const aged = await report('aged-receivables');
  assert.deepEqual([aged.total, aged.count, names(aged.skipped)], [50, 1, [`invoice ${usd.number}`]]);
  assert.equal(ok(await a.get('/api/dashboard')).kpis.openBalance, 50);
  const one = ok(await a.get(`/api/clients/${client}`));
  assert.deepEqual([one.open_balance, one.without_rate], [50, [{ currency: 'USD', total: 100, open: 100, paid: 0 }]]);
  const listed = (await a.get('/api/clients')).data.data[0];
  assert.deepEqual([listed.open_balance, listed.open_without_rate], [50, 1]);
  ok(await a.put(`/api/invoices/${usd.id}/exchange-rate`, { exchange_rate: 0.5 }));
  assert.equal((await report('aged-receivables')).total, 100);
  assert.deepEqual(ok(await a.get(`/api/clients/${client}`)).without_rate, []);
});

test('VAT: report and return leave a document without a rate out and convert the tax with it', opts, async () => {
  // Swiss franc receipt with German VAT, for example from a trade fair
  const e = await expense(119, { tax_amount: 19, currency: 'CHF', document_number: 'CH-1' });
  const inv = await invoice(200, { tax_mode: 'standard', items: [{ description: 'X', quantity: 1, unit_price: 200, tax_rate: 19 }] });
  const range = `from=${year}-01-01&to=${year}-12-31`;
  let sum = await report(`tax-summary?${range}`);
  let ret = await report(`vat-return?period=${today.slice(0, 7)}`);
  const missing = ['expense CH-1', `invoice ${inv.number}`];
  assert.deepEqual([sum.totals.tax, sum.expenseTax, names(sum.skipped)], [0, 0, missing]);
  assert.deepEqual([ret.rows, names(ret.skipped)], [[], missing]);

  ok(await a.put(`/api/expenses/${e.id}`, { base_amount: 130.9 }));
  ok(await a.put(`/api/invoices/${inv.id}/exchange-rate`, { exchange_rate: 0.5 }));
  sum = await report(`tax-summary?${range}`);
  ret = await report(`vat-return?period=${today.slice(0, 7)}`);
  // 19.00 × 130.90 / 119.00 = 20.90
  assert.deepEqual([sum.totals.tax, sum.expenseTax, sum.skipped], [19, 20.9, []]);
  assert.deepEqual([ret.totals.output_tax, ret.totals.input_tax, ret.skipped], [19, 20.9, []]);
  assert.deepEqual(ret.notices.foreign_input_tax, ['CH-1'], 'foreign VAT would not belong there');
  const file = (await a.get(`/api/exports/datev.csv?${range}`)).data.trim().split('\r\n').slice(2).map((l) => l.split(';'));
  assert.deepEqual(file.map((f) => [f[0], f[8]]).sort(), [['119,00', ''], ['130,90', '"9"']]);
});

test('report builder: filters on an unknown amount do not hide the document', opts, async () => {
  await expense(100);
  await expense(300, { base_amount: 280, vendor: 'Fair' });
  const r = await run({ entity: 'expenses', columns: ['vendor', 'amount', 'document_amount'], filters: [{ field: 'amount', op: 'gt', value: 50 }] });
  assert.deepEqual(r.data, [{ vendor: 'Fair', amount: 280, document_amount: 300 }]);
  assert.deepEqual(names(r.skipped), ['expense Cloud Inc.']);
  const other = await run({ entity: 'expenses', columns: ['vendor'], filters: [{ field: 'vendor', op: 'eq', value: 'Fair' }] });
  assert.deepEqual(other.skipped, []);
  const items = await run({ entity: 'invoice_items', metrics: [{ fn: 'sum', field: 'net' }] });
  assert.deepEqual(items.skipped, []);
  const inv = await invoice(10);
  assert.deepEqual(names((await run({ entity: 'invoice_items', metrics: [{ fn: 'sum', field: 'net' }] })).skipped), [`invoice ${inv.number}`]);
});

test('converted amount: belongs to amount and currency, only for another currency', opts, async () => {
  const e = await expense(100, { base_amount: 90 });
  const put = async (body) => ok(await a.put(`/api/expenses/${e.id}`, body)).base_amount;
  assert.equal(await put({ notes: 'x' }), 90, 'other changes keep it');
  assert.equal(await put({ amount: 100, currency: 'USD' }), 90, 'nothing changed');
  assert.equal(await put({ amount: 110 }), null, 'of the old amount');
  assert.equal(await put({ amount: 120, base_amount: 108 }), 108);
  assert.equal(await put({ currency: 'CHF' }), null, 'of the old currency');
  assert.equal(await put({ base_amount: 110 }), 110);
  assert.equal(await put({ currency: 'EUR', base_amount: 5 }), null, 'the amount is already in euros');
  assert.equal((await expense(10, { currency: 'EUR', base_amount: 9 })).base_amount, null);
  for (const base_amount of ['abc', 0, -5, true]) {
    assert.equal((await a.post('/api/expenses', { amount: 10, currency: 'USD', base_amount })).status, 400, String(base_amount));
  }
  assert.equal((await expense(-10, { base_amount: -9 })).base_amount, -9, 'credit note of a vendor');
});

test('exchange rate: checks, locked period, other companies', opts, async () => {
  const inv = await invoice(100);
  const put = (rate, id = inv.id, c = a) => c.put(`/api/invoices/${id}/exchange-rate`, { exchange_rate: rate });
  for (const rate of [0, -1, 'x', null, 1, 1.0000001]) assert.equal((await put(rate)).status, 400, String(rate));
  assert.equal((await put(0.9, (await invoice(5, { currency: 'EUR' })).id)).status, 400);
  const gone = await invoice(7);
  ok(await a.post(`/api/invoices/${gone.id}/status`, { status: 'cancelled' }));
  assert.equal((await put(0.9, gone.id)).status, 409);

  await seedUser({ email: 'other@test.de', companyName: 'Other' });
  const b = app.client();
  await b.login('other@test.de');
  assert.equal((await put(0.9, inv.id, b)).status, 404);

  const e = await expense(10);
  await db.run('UPDATE companies SET lock_date=? WHERE name=?', today, 'Dollar');
  assert.equal((await put(0.9)).status, 423);
  assert.equal((await a.put(`/api/expenses/${e.id}`, { base_amount: 9 })).status, 423);
});

test('exchange rate: invoice and credit note cancel out, from either side and from the form', opts, async () => {
  const inv = await invoice(1000);
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  const rates = async () => [Number(ok(await a.get(`/api/invoices/${inv.id}`)).exchange_rate), Number(ok(await a.get(`/api/invoices/${credit.id}`)).exchange_rate)];
  const versions = async (id) => (await db.get("SELECT COUNT(*)::int AS n FROM archive_documents WHERE entity='invoice' AND entity_id=?", id)).n;
  const before = await versions(credit.id);
  ok(await a.put(`/api/invoices/${inv.id}/exchange-rate`, { exchange_rate: 0.9 }));
  assert.deepEqual(await rates(), [0.9, 0.9]);
  assert.equal(await versions(credit.id), before + 1, 'the credit note is archived too');
  ok(await a.put(`/api/invoices/${credit.id}/exchange-rate`, { exchange_rate: 0.95 }));
  assert.deepEqual(await rates(), [0.95, 0.95]);
  const items = [{ description: 'X', quantity: 1, unit_price: 1000, tax_rate: 0 }];
  ok(await a.put(`/api/invoices/${inv.id}`, { client_id: client, items, tax_mode: 'reverse_charge', exchange_rate: 0.8 }));
  assert.deepEqual(await rates(), [0.8, 0.8]);
  const range = `from=${year}-01-01&to=${year}-12-31`;
  assert.deepEqual((await report(`sales-by-client?${range}`)).rows.map((r) => r.total), [0]);
  assert.equal((await a.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('exchange rate in the form: a supply in the locked period keeps it, other changes stay possible', opts, async () => {
  const { addDays } = require('../../src/utils');
  const supply = addDays(today, -40);
  const inv = await invoice(100, { service_from: supply, service_to: supply, exchange_rate: 0.9 });
  await db.run('UPDATE companies SET lock_date=? WHERE name=?', supply, 'Dollar');
  const items = [{ description: 'X', quantity: 1, unit_price: 100, tax_rate: 0 }];
  const put = (extra) => a.put(`/api/invoices/${inv.id}`, { client_id: client, items, tax_mode: 'reverse_charge', ...extra });
  assert.equal((await put({ exchange_rate: 0.8 })).status, 423);
  assert.equal((await a.put(`/api/invoices/${inv.id}/exchange-rate`, { exchange_rate: 0.8 })).status, 423);
  assert.equal(Number(ok(await put({ exchange_rate: 0.9, notes: 'x' })).exchange_rate), 0.9);
});

test('asset, currency of the company, import and export', opts, async () => {
  const e = await expense(1000);
  const asset = { name: 'Laptop', kind: 'office', method: 'digital', acquired_on: today, cost: 900, expense_id: e.id };
  assert.equal((await a.post('/api/assets', asset)).status, 409, 'cost unknown');
  ok(await a.put(`/api/expenses/${e.id}`, { base_amount: 900 }));
  ok(await a.post('/api/assets', asset), 201);
  assert.equal((await a.put(`/api/expenses/${e.id}`, { base_amount: null })).status, 409, 'the asset needs it');
  assert.equal((await a.put('/api/settings/company', { currency: 'CHF' })).status, 409);

  const csv = `Datum;Lieferant;Betrag;Währung;Betrag in Firmenwährung\n${today};Import A;50,00;USD;46,10\n${today};Import B;60,00;USD;`;
  assert.deepEqual(ok(await a.post('/api/import/expenses', { csv })).errors, []);
  const rows = (await a.get('/api/expenses?q=Import')).data.data;
  assert.deepEqual(rows.map((r) => [r.vendor, r.base_amount]).sort(), [['Import A', 46.1], ['Import B', null]]);
});
