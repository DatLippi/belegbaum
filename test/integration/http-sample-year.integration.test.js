'use strict';

/**
 * E2E: a made-up business with a whole financial year (2026), entered day by day through the API like a user would. Every report
 * has to show the amounts of `docs/musterbetrieb.md`, to the cent. The tables there are worked out by hand from the
 * amounts on the documents and the official rules. If a report differs, find out which side is wrong first; never copy a figure from
 * Belegbaum into the tables.
 *
 * Only the clock of the server is set; the database keeps its own, so nothing here may depend on now() in SQL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startApp, seedUser } = require('../helpers/httpApp');
const { readZip } = require('../helpers/zipReader');
const { smtpServer } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const { mock } = test;

/* --- The tables --- */

const DOC = fs.readFileSync(path.join(__dirname, '../../docs/musterbetrieb.md'), 'utf8');
/** `1.234,50` with a typographic minus → 1234.5, an empty cell → null */
const num = (s) => (s === '' ? null : Number(s.replace(/\./g, '').replace(',', '.').replace('−', '-')));
const cents = (n) => Math.round(n * 100) / 100;

/** Rows of the table below `<!-- table: name -->`, without its head. */
function table(name) {
  const part = DOC.split(`<!-- table: ${name} -->\n`)[1];
  assert.ok(part, `table ${name}`);
  return part.split('\n\n')[0].trim().split('\n').slice(2).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
}

/** Result of a derivation such as `839,65 (M) − 20,00 (S3)`. */
const worked = (text) => cents([...text.matchAll(/(−|\+)? ?([\d.]+,\d\d)/g)].reduce((s, [, sign, n]) => s + (sign === '−' ? -1 : 1) * num(n), 0));

const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);

test('the derivations in the tables add up to their results', () => {
  /** @type {[string, number, number][]} name, column of the derivation, column of the result */
  const columns = [
    ['cash-basis-income', 1, 2], ['cash-basis-expenses', 1, 2], ['profit-loss', 1, 2], ['profit-loss', 3, 4], ['vat-report', 1, 2], ['vat-report', 3, 4],
    ['clients', 1, 2], ['categories', 1, 2], ['datev-accounts', 2, 3], ['datev-months', 1, 2], ['totals', 1, 2],
  ];
  for (const [name, from, to] of columns) for (const row of table(name)) assert.equal(worked(row[from]), num(row[to]), `${name}: ${row[0]}`);
  for (const name of ['vat-supplies', 'vat-receipts']) {
    const due = new Map(MONTHS.map((m) => [m, { output: 0, input: 0 }]));
    for (const [month, code, way, base, tax] of table(name)) {
      const input = ['66', '61', '62', '67'].includes(code);
      assert.equal(input ? num(tax) : num(base), input ? worked(way) : Math.trunc(worked(way)), `${name}: ${month} ${code}`);
      due.get(month)[input ? 'input' : 'output'] += num(tax) || 0;
    }
    for (const [month, output, input, payable] of table(`${name}-payable`)) {
      assert.deepEqual([num(output), num(input), num(payable)], [due.get(month).output, due.get(month).input, due.get(month).output - due.get(month).input].map(cents), `${name}: ${month}`);
    }
  }
  let balance = 0;
  for (const [month, opening, way, closing] of table('cash-book')) {
    assert.equal(num(opening), balance, month);
    balance = cents(balance + worked(way));
    assert.equal(num(closing), balance, month);
  }
});

/* --- The business --- */

let app;
let a;
/** Without a mail server no reminder goes out, and none costs a fee. */
let smtp;
let today = '';
let count = 0;
/** Clients, invoices and expenses by label. @type {Record<string, any>} */
const clients = {};
const invoices = {};
const expenses = {};

async function ok(request) {
  const res = await request;
  assert.ok(res.status < 300, `${today}: ${res.status} ${JSON.stringify(res.data)}`);
  return res.data.data;
}
const line = (net, rate, more = {}) => ({ description: 'Leistung', quantity: 1, unit_price: net, tax_rate: rate, ...more });
const plusDays = (days) => new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 10);

/** Issues an invoice today, due in 14 days. */
async function invoice(label, client, items, more = {}) {
  count++;
  invoices[label] = await ok(a.post('/api/invoices', { client_id: clients[client], status: 'sent', invoice_date: today, due_date: plusDays(14), items, ...more }));
}
/** Payment today, the open amount if none is given. */
async function pay(label, amount = null, more = {}) {
  count++;
  const inv = await ok(a.get(`/api/invoices/${invoices[label].id}`));
  await ok(a.post('/api/payments', { client_id: inv.client_id, invoice_id: inv.id, payment_date: today, amount: amount ?? inv.balance, ...more }));
}
const cash = { method: 'cash' };
/** Credit note for an invoice, issued today; `items` for a part of it. */
async function credit(label, name, items = null) {
  count++;
  const draft = await ok(a.post(`/api/invoices/${invoices[name].id}/credit`));
  if (items) await ok(a.put(`/api/invoices/${draft.id}`, { items }));
  invoices[label] = await ok(a.post(`/api/invoices/${draft.id}/status`, { status: 'sent' }));
}
/** Expense of today, paid today by bank transfer unless stated otherwise. */
async function expense(label, category, amount, tax, more = {}) {
  count++;
  expenses[label] = await ok(a.post('/api/expenses', {
    vendor: label, category, amount, tax_amount: tax, expense_date: today, payment_date: today, payment_method: 'bank_transfer', document_number: label, ...more,
  }));
}
const payExpense = (label) => { count++; return ok(a.put(`/api/expenses/${expenses[label].id}`, { payment_date: today })); };
const cashEntry = (kind, amount) => { count++; return ok(a.post('/api/cash-book/entries', { kind, amount, date: today })); };
const remind = (label) => { count++; return ok(a.post(`/api/dunning/invoice/${invoices[label].id}`)); };
const asset = (body) => { count++; return ok(a.post('/api/assets', body)); };

const LEGACY = [
  'Rechnungsnummer;Kunde;Datum;Fällig;Netto;Steuersatz;Brutto;Bezahlt',
  'A1;Bäckerei Sommer;08.12.2025;22.12.2025;1.000,00;19;1.190,00;0',
  'A2;Praxis Winter;10.12.2025;24.12.2025;200,00;19;238,00;91,50',
  'A2;;;;50,00;7;53,50;',
  'A3;Praxis Winter;12.12.2025;26.12.2025;100,00;19;119,00;119,00',
  'A4;Atelier Nordlicht;20.11.2025;04.12.2025;300,00;19;357,00;0',
].join('\n');

/** What happens every month (M in the tables): day → actions. */
function everyMonth(month) {
  const m = Number(month.slice(5));
  const key = (letter, of = m) => `${letter}${of}`;
  return [
    ['01', () => expense(key('Miete'), 'Miete', 773.5, 123.5)],
    ['02', () => (m > 1 ? payExpense(key('Holz', m - 1)) : null)],
    ['03', () => invoice(key('MA'), 'Bäckerei Sommer', [line(420, 19)])],
    ['04', () => (m > 1 ? pay(key('MD', m - 1)) : null)],
    ['05', () => invoice(key('MB'), 'Praxis Winter', [line(33.33, 19, { quantity: 3 }), line(12.45, 7, { quantity: 2 })])],
    ['06', () => pay(key('MB'), null, cash)],
    ['08', () => expense(key('Telefon'), 'Telefon/Internet', 47.6, 7.6)],
    ['10', () => (m > 1 ? pay(key('MF', m - 1)) : null)],
    ['12', () => invoice(key('MC'), 'Atelier Nordlicht', [line(18.9, 7, { quantity: 5 })])],
    ['14', () => expense(key('Holz'), 'Material', 238, 38, { payment_date: null })],
    ['17', () => pay(key('MA'))],
    ['18', () => expense(key('Papier'), 'Bürobedarf', 21.4, 1.4, { payment_method: 'cash' })],
    ['20', () => invoice(key('MD'), 'Bäckerei Sommer', [line(80, 19)])],
    ['22', () => expense(key('Cloud'), 'Software/Abos', 30, 0, { vat_case: 'eu_service', vat_case_rate: 19 })],
    ['24', () => invoice(key('ME'), 'Familie Berger', [line(59.66, 19)])],
    ['24', () => pay(key('ME'), null, cash)],
    ['26', () => pay(key('MC'))],
    ['27', () => cashEntry('bank_out', 150)],
    ['28', () => invoice(key('MF'), 'Praxis Winter', [line(200, 19), line(50, 7)], { discount: 10 })],
  ].map(([day, run]) => [`${month}-${day}`, run]);
}

/** What happens once, with the labels of the tables. */
const ONCE = [
  ['2026-01-01', () => ok(a.post('/api/cash-book/start', { date: today, amount: 200 }))],
  ['2026-01-02', async () => {
    const res = await ok(a.post('/api/import/legacy_invoices', { csv: LEGACY }));
    assert.deepEqual([res.created, res.errors], [4, []]);
    count += 4;
    for (const d of res.documents) invoices[d.number] = d;
  }],
  ['2026-01-08', () => expense('U0', 'Umsatzsteuer ans Finanzamt', 410, 0)],
  ['2026-01-14', () => pay('A1', 1190)],
  ['2026-01-20', () => pay('A2', 200, cash)],
  ['2026-01-27', () => invoice('S1', 'Bäckerei Sommer', [line(84.5, 19, { quantity: 2.5, discount: 5 })])],
  ['2026-02-09', () => pay('S1')],
  // Never counts: a draft, a cancelled and a pro forma invoice
  ['2026-02-03', async () => {
    await invoice('S2', 'Praxis Winter', [line(500, 19)]);
    await ok(a.post(`/api/invoices/${invoices.S2.id}/status`, { status: 'cancelled' }));
    await invoice('S2', 'Praxis Winter', [line(700, 19)], { status: 'draft' });
    await invoice('S2', 'Praxis Winter', [line(300, 19)], { invoice_type: 'proforma' });
  }],
  ['2026-02-20', () => invoice('S3', 'Bäckerei Sommer', [line(1000, 19)], { cash_discount_percent: 2, cash_discount_days: 10 })],
  ['2026-03-01', () => pay('S3', 1166.2, { cash_discount: 23.8 })],
  ['2026-03-04', async () => {
    await expense('X1', 'Material', 2856, 456);
    await asset({ name: 'Hobelmaschine', kind: 'other', method: 'linear', acquired_on: today, cost: 2400, useful_life: 6, expense_id: expenses.X1.id });
  }],
  ['2026-03-10', () => invoice('S5', 'Atelier Nordlicht', [line(10.02, 19), line(10.06, 7)])],
  ['2026-03-24', () => pay('S5', 22.68)],
  ['2026-03-15', () => invoice('S4', 'Praxis Winter', [line(500, 19), line(200, 7)])],
  ['2026-04-10', () => pay('S4', 300)],
  ['2026-05-12', () => pay('S4', 309)],
  ['2026-06-09', () => pay('S4', 200)],
  ['2026-04-08', () => invoice('S6', 'Bäckerei Sommer', [line(300, 19), line(100, 7)], { cash_discount_percent: 3, cash_discount_days: 14 })],
  ['2026-04-20', () => pay('S6', 450.08, { cash_discount: 13.92 })],
  ['2026-04-10', () => expense('U1', 'Umsatzsteuer ans Finanzamt', 600, 0)],
  ['2026-04-14', () => invoice('S7', 'Atelier Nordlicht', [line(250, 19)])],
  ['2026-04-28', () => pay('S7')],
  ['2026-06-11', () => credit('S7-credit', 'S7')],
  ['2026-06-16', () => pay('S7-credit', 297.5)],
  ['2026-04-22', async () => {
    await expense('X2', 'Bürobedarf', 595, 95);
    await asset({ name: 'Bürostuhl', kind: 'office', method: 'immediate', acquired_on: today, cost: 500, expense_id: expenses.X2.id });
  }],
  ['2026-05-02', () => cashEntry('private_in', 50)],
  ['2026-05-06', async () => {
    await invoice('S8', 'Familie Berger', [line(60, 19, { quantity: 2 })]);
    await pay('S8', null, cash);
  }],
  ['2026-05-19', async () => {
    await credit('S8-credit', 'S8', [line(60, 19)]);
    await pay('S8-credit', 71.4, cash);
  }],
  ['2026-05-13', async () => {
    invoices.quote = await ok(a.post('/api/quotes', { client_id: clients['Atelier Nordlicht'], items: [line(2000, 19), line(300, 7)] }));
    invoices['S9-deposit'] = await ok(a.post(`/api/quotes/${invoices.quote.id}/deposit`, { percent: 30 }));
    await ok(a.post(`/api/invoices/${invoices['S9-deposit'].id}/status`, { status: 'sent' }));
    count += 2;
  }],
  ['2026-06-05', () => pay('S9-deposit', 810.3)],
  ['2026-08-25', async () => {
    invoices.S9 = await ok(a.post(`/api/quotes/${invoices.quote.id}/convert`));
    await ok(a.post(`/api/invoices/${invoices.S9.id}/status`, { status: 'sent' }));
    count++;
  }],
  ['2026-09-15', () => pay('S9', 1890.7)],
  ['2026-05-20', async () => {
    await expense('X3', 'Bürobedarf', 1368.5, 218.5);
    await asset({ name: 'Laptop', kind: 'office', method: 'digital', acquired_on: today, cost: 1150, expense_id: expenses.X3.id });
  }],
  ['2026-05-28', () => expense('X4', 'Bürobedarf', 226, 26)],
  ['2026-06-03', () => invoice('S10', 'Kaffeehaus Wien GmbH', [line(600, 0)], { tax_mode: 'reverse_charge' })],
  ['2026-07-02', () => pay('S10', 600)],
  ['2026-06-30', async () => {
    await invoice('S11', 'Praxis Winter', [line(2800, 19)]);
    await pay('S11');
    await asset({
      name: 'Lieferwagen', kind: 'vehicle', method: 'linear', acquired_on: '2023-01-10', cost: 6000, useful_life: 6, opening_year: 2026, opening_value: 3000,
      disposed_on: today, disposal_kind: 'sold', disposal_invoice_id: invoices.S11.id,
    });
  }],
  ['2026-07-02', () => invoice('S12', 'Bäckerei Sommer', [line(500, 19)], { service_from: '2026-06-01', service_to: '2026-06-30' })],
  ['2026-07-20', () => pay('S12')],
  ['2026-07-07', () => invoice('S13', 'Praxis Winter', [line(180, 19)])],
  ['2026-08-04', () => credit('S13-credit', 'S13')],
  ['2026-07-01', () => invoice('S14', 'Praxis Winter', [line(300, 19)])],
  ['2026-08-03', () => remind('S14')],
  ['2026-08-10', () => pay('S14', 362)],
  ['2026-07-10', () => expense('U2', 'Umsatzsteuer ans Finanzamt', -75.5, 0)],
  ['2026-07-15', () => expense('X5', 'Bewirtung', 119, 19)],
  ['2026-07-30', () => cashEntry('bank_in', 80)],
  ['2026-08-12', () => invoice('S15', 'Café Lyon SARL', [line(450.5, 0)], { tax_mode: 'intra_eu' })],
  ['2026-09-02', () => pay('S15', 450.5)],
  ['2026-08-18', () => expense('X6', 'Material', 200.4, 0, { vat_case: 'eu_goods', vat_case_rate: 19 })],
  ['2026-09-01', () => invoice('S16', 'Atelier Nordlicht', [line(100, 19), line(100, 7)])],
  ['2026-09-20', () => pay('S16', 113)],
  ['2026-10-01', () => remind('S16')],
  ['2026-11-03', () => pay('S16', 118)],
  ['2026-09-09', () => invoice('S17', 'Alpen Design AG', [line(800, 0)], { tax_mode: 'reverse_charge', currency: 'CHF', exchange_rate: 1.0512 })],
  ['2026-09-30', () => pay('S17', 800)],
  ['2026-10-07', () => invoice('S18', 'Harbor Design Inc.', [line(333.33, 0)], { tax_mode: 'reverse_charge', currency: 'USD', exchange_rate: 0.9137 })],
  ['2026-10-29', () => pay('S18', 333.33)],
  ['2026-10-06', () => invoice('S19', 'Bäckerei Sommer', [line(1200, 0)], { tax_mode: 'reverse_charge' })],
  ['2026-10-20', () => pay('S19', 1200)],
  ['2026-10-08', () => expense('X7', 'Material', -59.5, -9.5)],
  ['2026-10-10', () => expense('U3', 'Umsatzsteuer ans Finanzamt', 900, 0)],
  ['2026-10-14', () => expense('X8', 'Fremdleistungen', 1000, 0, { vat_case: 'reverse_charge', vat_case_rate: 19 })],
  ['2026-11-02', () => invoice('S20', 'Atelier Nordlicht', [line(200, 19)])],
  ['2026-12-01', () => pay('S20', 119)],
  ['2026-12-08', () => remind('S20')],
  ['2026-11-05', () => invoice('S21', 'Harbor Design Inc.', [line(275, 0)], { tax_mode: 'export' })],
  ['2026-12-03', () => pay('S21', 275)],
  ['2026-11-10', () => expense('X9', 'Material', 38, 38, { vat_case: 'import_vat' })],
  ['2026-11-12', () => cashEntry('private_out', 100)],
  ['2026-11-30', () => expense('X10', 'Steuer- und Rechtsberatung', 357, 57, { payment_date: null })],
  // In dollars, with the amount in euros from the bank statement
  ['2026-12-10', () => expense('X11', 'Software/Abos', 250, 0, { currency: 'USD', base_amount: 231.45, vat_case: 'reverse_charge', vat_case_rate: 19 })],
  ['2026-12-15', () => expense('X12', 'Material', 119, 19, { currency: 'USD', base_amount: 110.67 })],
];

const CLIENTS = [
  { name: 'Bäckerei Sommer', vat_number: 'DE123456788' }, { name: 'Praxis Winter' }, { name: 'Atelier Nordlicht' }, { name: 'Familie Berger' },
  { name: 'Kaffeehaus Wien GmbH', country: 'Österreich', vat_number: 'ATU12345678' }, { name: 'Alpen Design AG', country: 'Schweiz' },
  { name: 'Café Lyon SARL', country: 'Frankreich', vat_number: 'FR12345678901' }, { name: 'Harbor Design Inc.', country: 'USA' },
];

let signedIn = '';
/** Sets the clock to noon in Germany and signs in again every week, because a session does not outlive a month. */
async function goTo(date) {
  today = date;
  mock.timers.setTime(Date.parse(`${date}T11:00:00Z`));
  if (signedIn && plusDays(-7) < signedIn) return;
  a = app.client();
  await a.login('muster@test.de');
  signedIn = date;
}

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer();
  app = await startApp({ BELEGBAUM_TIMEZONE: 'Europe/Berlin', BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1' });
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'muster@test.de', companyName: 'Tischlerei Muster' });
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T11:00:00Z') });
  await goTo('2026-01-01');
  await ok(a.put('/api/settings/company', {
    cash_basis_report: true, vat_return_report: true, asset_register: true, cash_book: true, cash_discount_enabled: true, datev_chart: '03',
  }));
  await ok(a.put('/api/email/settings', { mail_from: 'muster@test.de', smtp_host: '127.0.0.1', smtp_port: smtp.port }));
  await ok(a.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 14, fee: 5 }] }));
  for (const c of CLIENTS) clients[c.name] = (await ok(a.post('/api/clients', { ...c, email: 'kunde@test.de' }))).id;
  /** @type {[string, () => any][]} */
  const events = [...ONCE, ...MONTHS.flatMap(everyMonth)].map(([date, run]) => [String(date), /** @type {() => any} */ (run)]);
  events.sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  for (const [date, run] of events) {
    await goTo(date);
    await run();
  }
  await goTo('2026-12-31');
});

test.after(async () => {
  if (smtp) smtp.server.close();
  mock.timers.reset();
  if (app) await app.close();
});

/* --- The comparison --- */

const report = (url) => ok(a.get(`/api/reports/${url}`));
const amounts = (rows) => Object.fromEntries(rows.map((r) => [r.code, r.amount]));
/** Two columns of a table as an object. */
const expected = (name, key, value) => Object.fromEntries(table(name).map((r) => [r[key], num(r[value])]));
const totals = () => expected('totals', 0, 2);

test('at least 200 business transactions', opts, () => {
  assert.ok(count >= 200, String(count));
});

test('dashboard and profit and loss', opts, async () => {
  const months = table('profit-loss').map(([month, , revenue, , expense]) => ({ month, revenue: num(revenue), expenses: num(expense) }));
  const pl = await report('profit-loss?year=2026');
  assert.deepEqual(pl.months.map(({ month, revenue, expenses: e }) => ({ month, revenue, expenses: e })), months);
  assert.deepEqual([pl.totals.revenue, pl.totals.expenses], [totals()['Einnahmen brutto'], totals()['Ausgaben brutto']]);
  const { kpis, revenueByMonth } = await ok(a.get('/api/dashboard'));
  assert.deepEqual(revenueByMonth, months);
  const december = months[11];
  assert.deepEqual(
    [kpis.totalRevenue, kpis.expensesYear, kpis.revenueMonth, kpis.expensesMonth, kpis.openBalance, kpis.overdue],
    [totals()['Einnahmen brutto'], totals()['Ausgaben brutto'], december.revenue, december.expenses, totals()['Offene Posten'], totals()['Davon überfällig']]
  );
});

test('open items by age', opts, async () => {
  const { buckets, total } = await report('aged-receivables');
  assert.equal(total, totals()['Offene Posten']);
  assert.deepEqual(buckets, { current: totals()['Noch nicht fällig'], d1_30: 0, d31_60: totals()['31 bis 60 Tage überfällig'], d61_90: 0, over90: totals()['Mehr als 90 Tage überfällig'] });
});

test('sales by client, expenses by category, report builder', opts, async () => {
  const year = 'from=2026-01-01&to=2026-12-31';
  const sales = expected('clients', 0, 2);
  assert.deepEqual(Object.fromEntries((await report(`sales-by-client?${year}`)).rows.map((r) => [r.name, r.total])), sales);
  assert.deepEqual(Object.fromEntries((await report(`expenses-by-category?${year}`)).rows.map((r) => [r.category, r.total])), expected('categories', 0, 2));
  const built = await ok(a.post('/api/reports/builder/run', { definition: { entity: 'invoices', group_by: ['client_name'], metrics: [{ fn: 'sum', field: 'total' }] } }));
  assert.deepEqual(Object.fromEntries(built.map((r) => [r.client_name, Number(r.sum_total)])), sales);
});

test('VAT report', opts, async () => {
  const r = await report('tax-summary?from=2026-01-01&to=2026-12-31');
  assert.deepEqual(Object.fromEntries(r.rows.map((x) => [x.tax_rate, [x.net, x.tax]])), Object.fromEntries(table('vat-report').map(([rate, , net, , tax]) => [rate, [num(net), num(tax)]])));
  assert.equal(r.expenseTax, totals()['Vorsteuer im Umsatzsteuer-Bericht']);
});

for (const [name, onReceipts] of /** @type {[string, boolean][]} */ ([['vat-supplies', false], ['vat-receipts', true]])) {
  test(`advance VAT return, every month: ${name}`, opts, async () => {
    await ok(a.put('/api/settings/company', { vat_on_receipts: onReceipts }));
    const rows = table(name);
    for (const [month, output, input, payable] of table(`${name}-payable`)) {
      const r = await report(`vat-return?period=${month}`);
      const byCode = (list) => Object.fromEntries(list.sort(([x], [y]) => x.localeCompare(y)));
      assert.deepEqual(byCode(r.rows.map((x) => [x.code, [x.base, x.tax]])), byCode(rows.filter((x) => x[0] === month).map(([, code, , base, tax]) => [code, [num(base), num(tax)]])), month);
      assert.deepEqual([r.totals.output_tax, r.totals.input_tax, r.totals.payable], [output, input, payable].map(num), month);
      assert.deepEqual([r.skipped, r.notices.unclear_zero.numbers], [[], []], month);
    }
    await ok(a.put('/api/settings/company', { vat_on_receipts: false }));
  });
}

test('cash book, every month', opts, async () => {
  for (const [month, opening, , closing] of table('cash-book')) {
    const r = await ok(a.get(`/api/cash-book?period=${month}`));
    assert.deepEqual([r.opening, r.closing], [num(opening), num(closing)], month);
  }
});

test('DATEV booking batch', opts, async () => {
  const res = await a.get('/api/exports/datev.csv?from=2026-01-01&to=2026-12-31');
  assert.equal(res.status, 200);
  const byAccount = new Map();
  const byMonth = new Map();
  const add = (map, key, value) => map.set(key, cents((map.get(key) || 0) + value));
  for (const row of res.data.trim().split('\r\n').slice(2)) {
    const f = row.split(';').map((x) => x.replaceAll('"', ''));
    const value = num(f[0]) * (f[1] === 'S' ? 1 : -1);
    assert.equal(f[6], f[7] === '4900' ? '1610' : '1410', row);
    add(byAccount, `${f[7]} ${f[8]}`, value);
    add(byMonth, `2026-${f[9].slice(2)}`, value);
  }
  const sorted = (entries) => Object.fromEntries([...entries].sort(([x], [y]) => x.localeCompare(y)));
  assert.deepEqual(sorted(byAccount), sorted(table('datev-accounts').map(([account, key, , sum]) => [`${account} ${key}`, num(sum)])));
  assert.deepEqual(sorted(byMonth), sorted(table('datev-months').map(([month, , sum]) => [month, num(sum)])));
  const check = await ok(a.get('/api/exports/datev/check?from=2026-01-01&to=2026-12-31'));
  assert.deepEqual(check.skipped.map((s) => s.number).sort(), ['U0', 'U1', 'U2', 'U3', 'X9'], 'named, not posted');
});

test('cash basis accounting, with the VAT paid until 10 January', opts, async () => {
  await goTo('2027-01-08');
  await expense('U4', 'Umsatzsteuer ans Finanzamt', 500, 0);
  const r = await report('cash-basis?year=2026');
  assert.deepEqual(amounts(r.income), expected('cash-basis-income', 0, 2));
  assert.deepEqual(amounts(r.expenses), expected('cash-basis-expenses', 0, 2));
  assert.deepEqual([r.totals.income, r.totals.expenses, r.totals.profit], ['Betriebseinnahmen', 'Betriebsausgaben', 'Gewinn'].map((k) => totals()[k]));
  assert.equal(r.expenses.find((x) => x.code === '175').non_deductible, totals()['Bewirtung, nicht abziehbar']);
  assert.deepEqual(r.skipped, []);
});

test('hash chain and archive are intact after the year', opts, async () => {
  const res = await a.get('/api/audit/verify?deep=1');
  assert.equal(res.data.data?.ok ?? res.data.ok, true);
});

test('the company export contains every invoice, every receipt and checksums that fit', opts, async () => {
  const receipts = new Map();
  for (const label of Object.keys(expenses).slice(0, 12)) {
    const file = Buffer.from(`%PDF-1.4\nBeleg ${label}\n%%EOF`);
    const form = new FormData();
    form.append('file', new Blob([file]), `${label}.pdf`);
    await ok(a.request('POST', `/api/expenses/${expenses[label].id}/receipts`, { form }));
    receipts.set(expenses[label].id, file);
  }
  const { url } = await ok(a.post('/api/exports/company'));
  const files = readZip((await a.get(url, { raw: true })).data);
  const page = files.get('index.html').toString();
  const versions = JSON.parse(files.get('protokoll/archiv.json').toString());
  const list = JSON.parse(files.get('daten/invoices.json').toString());
  for (const [label, { id }] of Object.entries(invoices)) assert.ok(list.some((inv) => inv.id === id), label);
  assert.ok(list.length >= 100, String(list.length));
  for (const inv of list) {
    assert.ok(page.includes(`<strong>${inv.number}</strong>`), inv.number);
    const own = versions.filter((v) => v.entity === 'invoice' && v.entity_id === inv.id);
    // The original of a legacy invoice is in the old program
    if (inv.is_legacy) continue;
    assert.ok(own.some((v) => files.get(v.file)?.subarray(0, 5).toString() === '%PDF-'), inv.number);
    for (const v of own) assert.ok(page.includes(`href="${v.file.split('/').map(encodeURIComponent).join('/')}"`), v.file);
  }
  for (const [id, file] of receipts) assert.ok(versions.some((v) => v.entity === 'expense' && v.entity_id === id && files.get(v.file)?.equals(file)), String(id));
  const sums = files.get('pruefsummen.sha256').toString().trim().split('\n').map((l) => l.split('  '));
  assert.equal(sums.length, files.size - 1);
  for (const [sum, name] of sums) assert.equal(crypto.createHash('sha256').update(files.get(name)).digest('hex'), sum, name);
  assert.equal(files.get('listen/kassenbuch.csv').toString().trim().split('\r\n').length - 1, JSON.parse(files.get('daten/cash_entries.json').toString()).length);
});
