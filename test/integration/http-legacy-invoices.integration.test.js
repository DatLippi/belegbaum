'use strict';

/**
 * E2E: invoices taken over from another program (ADR-0018). Import with dry run, what is refused, and for every report that
 * nothing the other program already recorded counts again, while everything after the take-over does.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

const HEAD = 'Rechnungsnummer;Kunde;Datum;Fällig;Netto;Steuersatz;Brutto;Bezahlt;Status';
/** Open (1190.00), partly paid with two rates (291.50, of which 91.50) and paid (119.00). */
const CSV = [
  HEAD,
  'ALT-1;Altkunde;10.03.2026;24.03.2026;1.000,00;19;1.190,00;0;offen',
  'ALT-2;Altkunde;12.03.2026;26.03.2026;200,00;19;238,00;91,50;teilbezahlt',
  'ALT-2;;;;50,00;7;53,50;;',
  'ALT-3;Altkunde;15.03.2026;29.03.2026;100,00;19;119,00;;bezahlt',
].join('\n');

let app;
let db;
let a;
let b;
let viewer;
let company;
let client;
let today;
let addDays;
/** Imported invoices by number. @type {Record<string, any>} */
const legacy = {};

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const imp = async (csv, { dry = false, c = a } = {}) => ok(await c.post(`/api/import/legacy_invoices${dry ? '?dry_run=1' : ''}`, { csv }));
const settings = async (body) => ok(await a.put('/api/settings/company', body));
const report = async (path) => ok(await a.get(`/api/reports/${path}`));
const figures = (r) => Object.fromEntries(r.rows.map((x) => [x.code, [x.base, x.tax]]));
const vat = async (period) => { const r = await report(`vat-return?period=${period}`); return { ...figures(r), legacy: r.notices.legacy.numbers }; };
const receipts = async (on) => settings({ vat_on_receipts: on });
const income = async () => {
  const r = await report('cash-basis?year=2026');
  return { ...Object.fromEntries(r.income.map((x) => [x.code, x.amount])), legacy: r.notices.legacy };
};
const run = async (definition) => ok(await a.post('/api/reports/builder/run', { definition }));
const batch = async (from, to) => {
  const res = await a.get(`/api/exports/datev.csv?from=${from}&to=${to}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.trim().split('\r\n').slice(2).map((l) => l.split(';')).map((f) => [f[0], f[1], f[6], f[7], f[10]].map((x) => x.replaceAll('"', '')));
};
const invoices = async () => ok(await a.get('/api/invoices?limit=100'));
const revenue = async () => (await report('profit-loss?year=2026')).totals.revenue;
const kpis = async () => ok(await a.get('/api/dashboard')).kpis;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../../src/db');
  ({ addDays } = require('../../src/utils'));
  today = require('../../src/utils').businessToday();
  company = (await seedUser({ email: 'alt-a@test.de', companyName: 'Umstieg A' })).company;
  await seedUser({ email: 'alt-b@test.de', companyName: 'Umstieg B' });
  await seedUser({ email: 'alt-viewer@test.de', companyId: company.id, role: 'viewer' });
  a = app.client();
  await a.login('alt-a@test.de');
  b = app.client();
  await b.login('alt-b@test.de');
  viewer = app.client();
  await viewer.login('alt-viewer@test.de');
  client = ok(await a.post('/api/clients', { name: 'Altkunde', email: 'alt@kunde.test' }), 201).id;
  await b.post('/api/clients', { name: 'Altkunde' });
  await settings({ vat_return_report: true, cash_basis_report: true, cash_discount_enabled: true });
});

test.after(async () => {
  if (app) await app.close();
});

test('dry run: names the sums and writes nothing', opts, async () => {
  const res = await imp(CSV, { dry: true });
  assert.deepEqual([res.created, res.skipped, res.errors, res.warnings, res.dry_run, res.documents], [3, 0, [], [], true, []]);
  assert.deepEqual(res.totals, { total: 1600.5, paid: 210.5, open: 1390 });
  assert.equal((await invoices()).length, 0);
  assert.equal((await db.get("SELECT COUNT(*)::int AS n FROM archive_documents WHERE company_id=? AND entity='invoice'", company.id)).n, 0);
});

test('template and column assignment', opts, async () => {
  const template = (await a.get('/api/import/templates/legacy_invoices')).data;
  const csv = template.replaceAll('Musterfirma GmbH', 'Altkunde');
  const dry = await imp(csv, { dry: true });
  assert.deepEqual([dry.created, dry.errors], [2, []]);
  const columns = ok(await a.post('/api/import/legacy_invoices/columns', { csv: 'Rechnungsnr;Wer;Wann;Summe;Rest\nA-1;Altkunde;2026-03-01;119;19' }));
  assert.equal(columns.fields.find((f) => f.key === 'paid').required_any.length, 3);
  const mapped = ok(await a.post('/api/import/legacy_invoices?dry_run=1', {
    csv: 'Rechnungsnr;Wer;Wann;Summe;Satz;Rest\nA-1;Altkunde;2026-03-01;119;19;19', mapping: { number: 0, client: 1, date: 2, gross: 3, tax_rate: 4, open: 5 }, header_row: 0,
  }));
  assert.deepEqual([mapped.created, mapped.totals], [1, { total: 119, paid: 100, open: 19 }]);
  assert.equal((await a.post('/api/import/legacy_invoices', { csv: 'Nummer;Kunde;Datum;Brutto\nA-1;Altkunde;2026-03-01;119' })).status, 400, 'a column for what was paid is required');
});

test('rights and tenants', opts, async () => {
  assert.equal((await viewer.post('/api/import/legacy_invoices', { csv: CSV })).status, 403);
  assert.equal((await app.client().post('/api/import/legacy_invoices', { csv: CSV })).status, 401);
  assert.equal((await imp(CSV, { c: b })).created, 3, 'the same numbers in another company');
  assert.equal((await invoices()).length, 0);
});

test('import: open, partly paid and paid invoices keep number, date and payment state', opts, async () => {
  const res = await imp(CSV);
  assert.deepEqual([res.created, res.errors, res.documents.map((d) => d.number)], [3, [], ['ALT-1', 'ALT-2', 'ALT-3']]);
  for (const d of res.documents) legacy[d.number] = ok(await a.get(`/api/invoices/${d.id}`));
  const state = ({ invoice_date, due_date, total, tax_total, amount_paid, balance, status, is_legacy, legacy_paid, legacy_since }) =>
    [String(invoice_date).slice(0, 10), String(due_date).slice(0, 10), ...[total, tax_total, amount_paid, balance].map(Number), status, is_legacy, Number(legacy_paid), String(legacy_since).slice(0, 10)];
  assert.deepEqual(state(legacy['ALT-1']), ['2026-03-10', '2026-03-24', 1190, 190, 0, 1190, 'overdue', true, 0, today]);
  assert.deepEqual(state(legacy['ALT-2']), ['2026-03-12', '2026-03-26', 291.5, 41.5, 91.5, 200, 'partial', true, 91.5, today]);
  assert.deepEqual(state(legacy['ALT-3']), ['2026-03-15', '2026-03-29', 119, 19, 119, 0, 'paid', true, 119, today]);
  assert.equal(ok(await a.get('/api/payments')).length, 0, 'what was paid before is no payment here');
  assert.ok((await invoices()).every((i) => i.is_legacy === true), 'marked in the list');
  assert.equal((await b.get(`/api/invoices/${legacy['ALT-1'].id}`)).status, 404);
});

test('duplicates: taken over once, own numbers are refused, the number range goes on', opts, async () => {
  const again = await imp(CSV.replaceAll('ALT-1', 'alt-1'));
  assert.deepEqual([again.created, again.skipped, again.errors.length, again.warnings.length], [0, 3, 0, 3]);
  const own = ok(await a.post('/api/invoices', { client_id: client, invoice_date: '2026-04-01', items: [{ description: 'Neu', quantity: 1, unit_price: 10, tax_rate: 19 }] }), 201);
  assert.match(own.number, /1$/, 'legacy invoices use no number');
  const next = own.number.replace(/1$/, '2');
  const res = await imp([HEAD, `${own.number};Altkunde;01.03.2026;;100;19;119;0;`, `${next};Altkunde;01.03.2026;01.04.2026;100;19;119;0;`].join('\n'));
  assert.deepEqual([res.created, res.errors.map((e) => e.row)], [1, [1]]);
  assert.match(res.errors[0].message, /gehört schon zu einer Rechnung/);
  const after = ok(await a.post('/api/invoices', { client_id: client, invoice_date: '2026-04-01', items: [{ description: 'Neu', quantity: 1, unit_price: 10, tax_rate: 19 }] }), 201);
  assert.equal(after.number, own.number.replace(/1$/, '3'), 'a number of a legacy invoice is not given again');
  for (const id of [own.id, after.id]) ok(await a.del(`/api/invoices/${id}`));
  ok(await a.post(`/api/invoices/${res.documents[0].id}/status`, { status: 'cancelled' }));
});

test('faulty rows are left out and named, the others are imported', opts, async () => {
  const rows = [
    'F-1;Unbekannt;01.03.2026;;100;19;119;0;',
    'F-2;Altkunde;;;100;19;119;0;',
    `F-3;Altkunde;${addDays(today, 1)};;100;19;119;0;`,
    'F-4;Altkunde;01.03.2026;;100;19;120;0;',
    'F-5;Altkunde;01.03.2026;;100;19;119;200;',
    'F-6;Altkunde;01.03.2026;;-100;19;-119;0;',
    'F-7;Altkunde;01.03.2026;;100;19;119;;teilweise',
    'F-8;Altkunde;01.03.2026;;100;19;119;0;bezahlt',
    'F-9;Altkunde;01.03.2026;;100;19;119;0;',
    'F-9;Altkunde;02.03.2026;;50;7;53,50;;',
    ';Altkunde;01.03.2026;;100;19;119;0;',
    'F-10;Altkunde;01.03.2026;;100;19;119;0;storniert',
    'F-11;Altkunde;01.03.2026;;100;19;119;0;',
  ];
  const res = await imp([HEAD, ...rows].join('\n'), { dry: true });
  assert.equal(res.created, 1);
  assert.deepEqual(res.errors.map((e) => e.row), [1, 2, 3, 4, 5, 6, 7, 8, 9, 11]);
  assert.deepEqual(res.warnings.map((w) => w.row), [12, 13], 'cancelled; open without a due date');
});

test('the payment state is never guessed: settled invoices must not be reminded', opts, async () => {
  const due = ';01.03.2026;01.04.2026;100;19;119;';
  const rows = ['P-1;Altkunde' + due + ';', 'P-2;Altkunde' + due + '0;gutgeschrieben', 'P-3;Altkunde' + due + '119;offen', 'P-4;Altkunde' + due + '0;Phase 7', 'P-5;Altkunde' + due + '119;versendet'];
  const res = await imp([HEAD, ...rows].join('\n'), { dry: true });
  assert.deepEqual([res.created, res.errors.map((e) => e.row), res.warnings.map((w) => w.row), res.totals.open], [2, [1, 3], [2, 4], 119]);
});

test('open items, client balance and account statement count what is open', opts, async () => {
  const d = await report('aged-receivables');
  assert.equal(d.total, 1390);
  assert.deepEqual(d.rows.map((r) => [r.number, r.is_legacy, Number(r.balance)]), [['ALT-1', true, 1190], ['ALT-2', true, 200]]);
  assert.equal(Number(ok(await a.get(`/api/clients/${client}`)).open_balance), 1390);
  const k = await kpis();
  assert.deepEqual([k.openBalance, k.overdue, k.totalRevenue, k.revenueMonth], [1390, 1390, 0, 0]);
  const headers = { cookie: [...a.cookies].map(([key, v]) => `${key}=${v}`).join('; ') };
  const res = await fetch(`${app.base}/api/clients/${client}/statement.pdf`, { headers });
  const pdf = Buffer.from(await res.arrayBuffer());
  const raw = pdf.toString('latin1');
  const text = [...raw.matchAll(/stream\r?\n/g)].map((m) => m.index + m[0].length)
    .flatMap((start) => { try { return [zlib.inflateSync(pdf.subarray(start, raw.indexOf('endstream', start))).toString('latin1')]; } catch (_) { return []; } })
    .flatMap((s) => [...s.matchAll(/\[([^\]]*)\] TJ/g)])
    .map((x) => [...x[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''));
  assert.equal(text[text.indexOf('Offener Saldo') + 1].replace(/\s/g, ' '), '1.390,00 EUR');
  assert.ok(text.some((l) => /bernahme/.test(l)), 'what was paid before is a line of its own');
});

test('no report counts the revenue or VAT of the other program', opts, async () => {
  const march = '?from=2026-03-01&to=2026-03-31';
  assert.deepEqual((await report(`sales-by-client${march}`)).rows, []);
  assert.deepEqual(ok(await a.get('/api/dashboard')).topClients, []);
  assert.equal(await revenue(), 0);

  const tax = await report(`tax-summary${march}`);
  assert.deepEqual([tax.rows, tax.totals, tax.legacy], [[], { net: 0, tax: 0 }, { count: 3, numbers: ['ALT-1', 'ALT-2', 'ALT-3'] }]);

  assert.deepEqual(await vat('2026-03'), { legacy: ['ALT-1', 'ALT-2', 'ALT-3'] }, 'by supplies');
  await receipts(true);
  assert.deepEqual(await vat('2026-03'), { legacy: ['ALT-2', 'ALT-3'] }, 'on receipts only what had been paid');
  await receipts(false);

  assert.deepEqual(await income(), { legacy: { count: 2, total: 210.5 } });

  assert.deepEqual(await batch('2026-01-01', '2026-12-31'), []);
  const check = ok(await a.get('/api/exports/datev/check?from=2026-03-01&to=2026-03-31'));
  assert.deepEqual([check.bookings, check.skipped, check.legacy.count], [0, [], 3]);

  const sum = { entity: 'invoices', metrics: [{ fn: 'sum', field: 'total' }, { fn: 'count' }] };
  assert.deepEqual((await run(sum)).map((r) => Object.values(r).map(Number)), [[0, 0]]);
  assert.deepEqual((await run({ entity: 'invoice_items', metrics: [{ fn: 'count' }] })).map((r) => Object.values(r).map(Number)), [[0]]);
  const marked = await run({ ...sum, filters: [{ field: 'is_legacy', op: 'eq', value: true }] });
  assert.deepEqual(marked.map((r) => Object.values(r).map(Number)), [[1600.5, 3]], 'a report that names the field sees them');
});

test('no second original: no PDF, e-invoice, mail or editing', opts, async () => {
  const { id, public_token } = legacy['ALT-1'];
  for (const path of ['pdf', 'xrechnung', 'xrechnung/check', 'email']) assert.equal((await a.get(`/api/invoices/${id}/${path}`)).status, 409, path);
  assert.equal((await a.post(`/api/invoices/${id}/email`, {})).status, 409);
  assert.equal((await a.put(`/api/invoices/${id}`, { notes: 'x' })).status, 409);
  assert.equal((await a.del(`/api/invoices/${id}`)).status, 409);
  assert.equal((await a.post(`/api/invoices/${id}/status`, { status: 'draft' })).status >= 400, true);
  assert.equal((await a.post('/api/delivery-notes', { invoice_id: id })).status, 400, 'its items are only amounts');
  const bulk = ok(await a.post('/api/invoices/bulk', { action: 'email', ids: [id] }));
  assert.equal(bulk.failed, 1);
  const shown = await app.client().get(`/api/public/invoice/${public_token}`);
  assert.equal(shown.status, 200);
  assert.doesNotMatch(JSON.stringify(shown.data), /legacy_since/);
  assert.equal((await app.client().get(`/api/public/invoice/${public_token}/pdf`)).status, 409);
});

test('customer portal: shown and payable, but without a PDF', opts, async () => {
  const login = { email: 'alt@kunde.test', password: 'Portal-Kunde-4711' };
  ok(await a.post(`/api/clients/${client}/portal`, { enabled: true, password: login.password }));
  const portal = app.client();
  assert.equal((await portal.post('/api/portal/login', login)).status, 200);
  const rows = ok(await portal.get('/api/portal/invoices'));
  assert.deepEqual(rows.map((r) => [r.number, r.is_legacy, Number(r.payable)]).sort(), [['ALT-1', true, 1190], ['ALT-2', true, 200], ['ALT-3', true, 0]]);
  assert.equal((await portal.get(`/api/portal/invoices/${legacy['ALT-1'].id}/pdf`)).status, 409);
});

test('payments after the take-over count: 1166.20 with 23.80 cash discount, and the rest of 200.00', opts, async () => {
  const pay = (number, amount, payment_date, extra = {}) => a.post('/api/payments', { client_id: client, invoice_id: legacy[number].id, amount, payment_date, ...extra });
  assert.ok((await pay('ALT-2', 200.01, '2026-05-11')).status >= 400, 'no more than what is open');
  ok(await pay('ALT-1', 1166.2, '2026-05-10', { cash_discount: 23.8 }), 201);
  ok(await pay('ALT-2', 200, '2026-05-11'), 201);
  const stored = ok(await a.get(`/api/invoices/${legacy['ALT-2'].id}`));
  assert.deepEqual([stored.amount_paid, stored.balance, stored.status].map(String), ['291.5', '0', 'paid']);

  const k = await kpis();
  assert.deepEqual([k.openBalance, k.totalRevenue], [0, 1366.2]);
  assert.equal(await revenue(), 1366.2);
  // In the month of the payment, not of the invoice; what had been paid before is in no month
  const months = (await report('profit-loss?year=2026')).months.filter((m) => m.revenue).map((m) => [m.month, m.revenue]);
  assert.deepEqual(months, [['2026-05', 1366.2]]);
  assert.deepEqual(ok(await a.get('/api/dashboard')).revenueByMonth.filter((m) => m.revenue).map((m) => [m.month, m.revenue]), [['2026-05', 1366.2]]);
  // By supplies only the discount: 23.80 / 1.19 = 20.00 net
  assert.deepEqual(await vat('2026-05'), { 81: [-20, -3.8], legacy: [] });
  const tax = await report('tax-summary?from=2026-05-01&to=2026-05-31');
  assert.deepEqual(tax.totals, { net: -20, tax: -3.8 });
  // On receipts: 980.00 + 186.20 and of the 200.00 137.22 + 26.07 at 19 %, 34.31 + 2.40 at 7 %. The form cuts the
  // bases to whole euros and calculates the tax from them.
  await receipts(true);
  assert.deepEqual(await vat('2026-05'), { 81: [1117, 212.23], 86: [34, 2.38], legacy: ['ALT-2', 'ALT-3'] });
  await receipts(false);
  const eur = await income();
  assert.deepEqual([eur['112'], eur['140'], eur.legacy.count], [1151.53, 214.67, 2]);
  const lines = await batch('2026-05-01', '2026-05-31');
  assert.equal(lines.length, 1, 'the discount');
  assert.equal(lines[0][0], '23,80');
});

test('a credit note after the take-over reduces revenue in its own period, the VAT when the money paid before is paid back', opts, async () => {
  const note = ok(await a.post(`/api/invoices/${legacy['ALT-3'].id}/credit`, {}), 201);
  assert.equal(note.is_legacy, false);
  ok(await a.put(`/api/invoices/${note.id}`, { invoice_date: '2026-06-05', items: note.items }));
  ok(await a.post(`/api/invoices/${note.id}/status`, { status: 'sent' }));
  // ALT-3 had been paid in full in the other program (UStAE 17.1 (2) sentence 3)
  assert.deepEqual(await vat('2026-06'), { legacy: [] });
  assert.deepEqual((await report('vat-return?period=2026-06')).notices.credits_not_paid_out, [note.number]);
  const refund = ok(await a.post('/api/payments', { client_id: client, invoice_id: note.id, amount: 119, payment_date: '2026-07-16' }), 201);
  assert.deepEqual([await vat('2026-06'), (await vat('2026-07'))[81]], [{ legacy: [] }, [-100, -19]]);
  ok(await a.del(`/api/payments/${refund.payment_id}`));
  assert.deepEqual((await report('sales-by-client?from=2026-01-01&to=2026-12-31')).rows.map((r) => r.total), [-119]);
  assert.deepEqual((await batch('2026-06-01', '2026-06-30')).map((l) => [l[0], l[1], l[4]]), [['119,00', 'H', note.number]]);
  assert.equal((await a.get(`/api/invoices/${note.id}/pdf`, { raw: true })).status, 200, 'the credit note is a document of Belegbaum');
  assert.equal((await a.post(`/api/invoices/${legacy['ALT-3'].id}/status`, { status: 'cancelled' })).status, 409, 'the take-over stays');
});

test('reminder with a fee: the fee is booked, the old amount is not', opts, async () => {
  ok(await a.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 1, fee: 5 }] }));
  const res = await imp([HEAD, `ALT-9;Altkunde;${addDays(today, -40)};${addDays(today, -20)};100;19;119;19;`].join('\n'));
  const { id } = res.documents[0];
  assert.deepEqual(ok(await a.get('/api/dunning/preview')), [], 'the days of the dunning levels count from the take-over');
  assert.equal((await a.post(`/api/dunning/invoice/${id}`)).status, 400);
  await db.run('UPDATE invoices SET legacy_since=? WHERE id=?', addDays(today, -2), id);
  const due = ok(await a.get('/api/dunning/preview'));
  assert.deepEqual(due.map((x) => [x.invoice.number, x.invoice.is_legacy, Number(x.invoice.balance)]), [['ALT-9', true, 100]]);
  const { addFee } = require('../../src/dunning');
  await db.run('INSERT INTO invoice_reminders (company_id, invoice_id, level, sent_at, fee) VALUES (?,?,1,now(),5)', company.id, id);
  await addFee(id, 5);
  const stored = ok(await a.get(`/api/invoices/${id}`));
  assert.deepEqual([stored.total, stored.tax_total, stored.amount_paid, stored.balance].map(Number), [124, 19, 19, 105]);
  const year = today.slice(0, 4);
  const fees = (await batch(`${year}-01-01`, `${year}-12-31`)).filter((l) => l[4] === 'ALT-9');
  assert.deepEqual(fees.map((l) => l[0]), ['5,00']);
  assert.equal((await a.post(`/api/invoices/${id}/status`, { status: 'cancelled' })).status, 409, 'the fee has been booked');
  // Money for the invoice and the fee: 100.00 of the 119.00 and the 5.00
  const before = await kpis();
  ok(await a.post('/api/payments', { client_id: client, invoice_id: id, amount: 105, payment_date: today }), 201);
  assert.equal(Math.round(((await kpis()).totalRevenue - before.totalRevenue) * 100), 10500);
});

test('undoing the take-over: only without payments here, final, and the number is free again', opts, async () => {
  assert.equal((await a.post(`/api/invoices/${legacy['ALT-1'].id}/status`, { status: 'cancelled' })).status, 409, 'has a payment');
  const csv = [HEAD, 'ALT-7;Altkunde;20.03.2026;;300;19;357;0;'].join('\n');
  const first = (await imp(csv)).documents[0].id;
  assert.equal((await viewer.post(`/api/invoices/${first}/status`, { status: 'cancelled' })).status, 403);
  await db.run("INSERT INTO payment_attempts (company_id, client_id, invoice_id, gateway, method, token, amount, currency, status) VALUES (?,?,?,'stripe','sepa','alt-7',357,'EUR','pending')", company.id, client, first);
  assert.equal((await a.post(`/api/invoices/${first}/status`, { status: 'cancelled' })).status, 409, 'an online payment is running');
  await db.run("UPDATE payment_attempts SET status='failed' WHERE token='alt-7'");
  ok(await a.post(`/api/invoices/${first}/status`, { status: 'cancelled' }));
  assert.equal(Number(ok(await a.get(`/api/clients/${client}`)).open_balance), -119, 'only the credit note is left');
  assert.equal((await a.post(`/api/invoices/${first}/status`, { status: 'sent' })).status, 409);
  const second = await imp(csv.replace('300;19;357', '400;19;476'));
  assert.deepEqual([second.created, second.totals.total], [1, 476]);
  const [txn] = await db.all("INSERT INTO bank_transactions (company_id, booking_date, amount, counterparty, reference, status) VALUES (?,?,476,'Altkunde','ALT-7','open') RETURNING id", company.id, today);
  const match = ok(await a.get('/api/banks/suggestions')).find((s) => s.transaction_id === txn.id);
  assert.deepEqual([match.sure, match.suggestions[0].invoice_id], [true, second.documents[0].id], 'the undone take-over does not get in the way');
  await db.run('DELETE FROM bank_transactions WHERE id=?', txn.id);
  const paid = ok(await a.post('/api/import/payments', { csv: 'Rechnungsnummer;Betrag;Datum\nALT-7;76;2026-06-10' }));
  assert.deepEqual([paid.created, paid.errors], [1, []], 'the payment goes to the invoice that counts');
  assert.equal(Number(ok(await a.get(`/api/invoices/${second.documents[0].id}`)).balance), 400);
});

test('taxed on receipts: an EU service is still named in the month of its supply', opts, async () => {
  ok(await a.post('/api/clients', { name: 'EU-Kunde', country: 'AT', vat_number: 'ATU12345675', tax_mode: 'reverse_charge' }), 201);
  const res = await imp([HEAD, 'EU-1;EU-Kunde;15.02.2026;15.03.2026;5000;0;5000;0;offen'].join('\n'));
  assert.deepEqual([res.created, ok(await a.get(`/api/invoices/${res.documents[0].id}`)).tax_mode], [1, 'reverse_charge']);
  await receipts(true);
  assert.deepEqual(await vat('2026-02'), { legacy: ['EU-1'] });
  await receipts(false);
  ok(await a.post(`/api/invoices/${res.documents[0].id}/status`, { status: 'cancelled' }));
});

test('foreign currency needs the exchange rate; sums are in the company currency', opts, async () => {
  const head = `${HEAD};Währung;Wechselkurs`;
  const res = await imp([head, 'U-1;Altkunde;01.03.2026;01.04.2026;100;0;100;0;;USD;', 'U-2;Altkunde;01.03.2026;01.04.2026;100;0;100;50;;USD;0,5'].join('\n'), { dry: true });
  assert.deepEqual([res.created, res.errors.map((e) => e.row), res.totals], [1, [1], { total: 50, paid: 25, open: 25 }]);
});

test('period lock, hash chain and archive', opts, async () => {
  const versions = await db.all("SELECT entity_id FROM archive_documents WHERE company_id=? AND entity='invoice'", company.id);
  for (const { id } of Object.values(legacy)) assert.ok(versions.some((v) => Number(v.entity_id) === id), 'every legacy invoice is archived');
  await settings({ lock_date: '2026-03-31' });
  const res = await imp([HEAD, 'L-1;Altkunde;31.03.2026;;100;19;119;0;', 'L-2;Altkunde;01.04.2026;;100;19;119;119;'].join('\n'));
  assert.deepEqual([res.created, res.errors.map((e) => e.row)], [1, [1]]);
  assert.equal((await a.post(`/api/invoices/${legacy['ALT-1'].id}/status`, { status: 'cancelled' })).status, 423);
  assert.equal(ok(await a.get('/api/audit/verify?deep=1')).ok, true);
  await assert.rejects(db.run('UPDATE invoices SET legacy_paid=1 WHERE is_legacy=false AND company_id=?', company.id), /invoices_legacy/);
});
