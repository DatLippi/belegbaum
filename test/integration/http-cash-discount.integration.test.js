'use strict';

/**
 * E2E: cash discount (src/cashDiscount.js): switch, terms on the invoice, payment with discount, VAT in the period of the
 * payment, DATEV, bank matching, credit note, limits, period lock, tenants, public link.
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
  companyId = (await seedUser({ email: 'skonto-a@test.de', companyName: 'Skonto A' })).company.id;
  await seedUser({ email: 'skonto-b@test.de', companyName: 'Skonto B' });
  a = app.client();
  await a.login('skonto-a@test.de');
  b = app.client();
  await b.login('skonto-b@test.de');
  client = (await a.post('/api/clients', { name: 'Muster Handel' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const settings = (body) => a.put('/api/settings/company', body);
const invoice = async (extra = {}) =>
  ok(await a.post('/api/invoices', { client_id: client, status: 'sent', invoice_date: '2026-03-20', items: [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }], ...extra }), 201);
const load = async (id) => ok(await a.get(`/api/invoices/${id}`));
const pay = (inv, amount, cash_discount, extra = {}) =>
  a.post('/api/payments', { client_id: client, invoice_id: inv.id, amount, cash_discount, payment_date: '2026-04-02', ...extra });
const vat = async (from, to) => ok(await a.get(`/api/reports/tax-summary?from=${from}&to=${to}`));

test('off by default: no terms, no discount on payments', opts, async () => {
  const inv = await invoice();
  assert.deepEqual([inv.cash_discount_percent, inv.cash_discount], [null, null]);
  assert.equal((await a.post('/api/invoices', { client_id: client, cash_discount_percent: 2, cash_discount_days: 10, items: [] })).status, 409);
  assert.equal((await pay(inv, 116.62, 2.38)).status, 409);
  assert.equal((await settings({ cash_discount_enabled: true, cash_discount_percent: 2 })).status, 400);
  ok(await settings({ cash_discount_enabled: true, cash_discount_percent: '2', cash_discount_days: '14', invoice_terms: 'Zahlbar innerhalb von 30 Tagen.' }));
  ok(await a.post(`/api/invoices/${inv.id}/status`, { status: 'cancelled' }));
});

test('invoice in March, payment in April: paid, VAT corrected in April only (§ 17 (1) UStG)', opts, async () => {
  const inv = await invoice();
  assert.deepEqual(inv.cash_discount, { percent: 2, days: 14, until: '2026-04-03', amount: 2.38, payable: 116.62, available: true });
  // A change that does not name the terms keeps them
  assert.equal(ok(await a.put(`/api/invoices/${inv.id}`, { items: inv.items, notes: 'x' })).cash_discount_percent, 2);

  ok(await pay(inv, 116.62, 2.38), 201);
  const paid = await load(inv.id);
  assert.deepEqual([paid.status, paid.amount_paid, paid.cash_discount_taken, paid.balance], ['paid', 116.62, 2.38, 0]);

  const march = await vat('2026-03-01', '2026-03-31');
  assert.deepEqual([march.rows, march.cash_discount], [[{ tax_rate: 19, net: 100, tax: 19 }], { net: 0, tax: 0 }]);
  const april = await vat('2026-04-01', '2026-04-30');
  assert.deepEqual([april.rows, april.cash_discount], [[{ tax_rate: 19, net: -2, tax: -0.38 }], { net: 2, tax: 0.38 }]);
  assert.deepEqual((await vat('2026-01-01', '2026-12-31')).totals, { net: 98, tax: 18.62 });

  const csv = (await a.get('/api/exports/datev.csv?from=2026-04-01&to=2026-04-30')).data;
  assert.match(String(csv), /\r\n2,38;"H";.*;1410;8736;;0204;"RE-/);
  assert.match(String((await a.get('/api/exports/payments.csv')).data), /2\.38/);

  // The log names the discount and the archive stays intact
  const entry = await db.get("SELECT message FROM activity_log WHERE company_id=? AND entity='payment' ORDER BY id DESC LIMIT 1", companyId);
  assert.match(entry.message, /116\.62 EUR und Skonto 2\.38 EUR/);
  assert.equal((await a.get('/api/audit/verify?deep=1')).data.data.ok, true);

  // Credit note for everything: nothing is left of net and VAT
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  assert.deepEqual([credit.total, credit.tax_total, credit.cash_discount_percent], [116.62, 18.62, null]);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  // The credit note is from today
  assert.deepEqual((await vat('2026-01-01', require('../../src/utils').businessToday())).totals, { net: 0, tax: 0 });

  // Removing the payment reopens the invoice in full
  const [p] = paid.payments;
  ok({ ...(await a.del(`/api/payments/${p.id}`)), data: { data: true } });
  const open = await load(inv.id);
  assert.deepEqual([open.status !== 'paid', open.cash_discount_taken, open.balance], [true, 0, 119]);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'cancelled' }));
  ok(await a.post(`/api/invoices/${inv.id}/status`, { status: 'cancelled' }));
});

test('limits: more than the open amount, no invoice, negative, deposit, foreign invoice', opts, async () => {
  const inv = await invoice();
  assert.equal((await pay(inv, 117, 2.38)).status, 400);
  assert.equal((await pay(inv, 116.62, -1)).status, 400);
  assert.equal((await pay(inv, 116.62, 'x')).status, 400);
  assert.equal((await a.post('/api/payments', { client_id: client, amount: 116.62, cash_discount: 2.38 })).status, 400);
  assert.equal((await load(inv.id)).balance, 119);
  assert.equal((await b.get(`/api/invoices/${inv.id}`)).status, 404);

  // Changing the payment follows the same rules
  ok(await pay(inv, 100, 0), 201);
  const [p] = (await load(inv.id)).payments;
  assert.equal((await a.put(`/api/payments/${p.id}`, { cash_discount: 20 })).status, 400);
  ok(await a.put(`/api/payments/${p.id}`, { amount: 116.62, cash_discount: 2.38 }));
  assert.equal((await load(inv.id)).status, 'paid');
  assert.equal((await a.put(`/api/payments/${p.id}`, { invoice_id: null })).status, 400);
  assert.equal((await b.put(`/api/payments/${p.id}`, { cash_discount: 0 })).status, 404);

  const quote = ok(await a.post('/api/quotes', { client_id: client, items: [{ description: 'Projekt', quantity: 1, unit_price: 1000, tax_rate: 19 }] }), 201);
  const deposit = ok(await a.post(`/api/quotes/${quote.id}/deposit`, { percent: 30 }), 201);
  assert.equal(deposit.cash_discount_percent, null);
  ok(await a.post(`/api/invoices/${deposit.id}/status`, { status: 'sent' }));
  assert.equal((await pay(deposit, 350, 7)).status, 400);
});

test('bank matching: reduced amount within the period, not after it; manually with the rest', opts, async () => {
  const intime = await invoice({ number: 'SK-100' });
  const late = await invoice({ number: 'SK-200' });
  const csv = 'Datum;Betrag;Empfänger;Verwendungszweck\n2026-04-03;116,62;;SK-100\n2026-04-04;116,62;;SK-200';
  ok(await a.post('/api/banks/import', { csv }), 201);
  assert.deepEqual(ok(await a.post('/api/banks/auto-match')).matched.map((m) => m.invoice), ['SK-100']);
  const matched = await load(intime.id);
  assert.deepEqual([matched.status, matched.cash_discount_taken], ['paid', 2.38]);

  const [open] = ok(await a.get('/api/banks?status=open'));
  assert.equal((await a.post(`/api/banks/${open.id}/match`, { invoice_id: late.id, cash_discount: 3 })).status, 400);
  assert.equal((await load(late.id)).balance, 119);
  assert.equal((await a.post(`/api/banks/${open.id}/match`, { invoice_id: late.id, cash_discount: 2.38 })).status, 200);
  assert.equal((await load(late.id)).status, 'paid');
});

test('auto-match: half a cent, and two runs at once book each transaction once', opts, async () => {
  // 43.07 + 8.18 = 51.25; 2 % = 1.025, rounded to 1.03
  const inv = await invoice({ number: 'SK-400', items: [{ description: 'X', quantity: 1, unit_price: 43.07, tax_rate: 19 }] });
  assert.deepEqual([inv.total, inv.cash_discount.payable], [51.25, 50.22]);
  ok(await a.post('/api/banks/import', { csv: 'Datum;Betrag;Empfänger;Verwendungszweck\n2026-04-01;50,22;;SK-400' }), 201);
  const runs = await Promise.all([a.post('/api/banks/auto-match'), a.post('/api/banks/auto-match'), a.post('/api/banks/auto-match')]);
  assert.deepEqual(runs.map((r) => r.status), [200, 200, 200]);
  assert.equal(runs.reduce((s, r) => s + r.data.data.matched_count, 0), 1);
  const paid = await load(inv.id);
  assert.deepEqual([paid.status, paid.payments.length, paid.cash_discount_taken], ['paid', 1, 1.03]);
});

test('dunning fee: no discount on it, also in the VAT', opts, async () => {
  const inv = await invoice({ invoice_date: '2026-08-03' });
  await require('../../src/dunning').addFee(inv.id, 5);
  const reminded = await load(inv.id);
  assert.deepEqual([reminded.total, reminded.cash_discount.amount, reminded.cash_discount.payable], [124, 2.38, 121.62]);
  assert.equal(ok(await a.put(`/api/invoices/${inv.id}`, { items: reminded.items })).cash_discount.amount, 2.38);
  ok(await pay(inv, 121.62, 2.38, { payment_date: '2026-09-02' }), 201);
  assert.deepEqual((await vat('2026-09-01', '2026-09-30')).cash_discount, { net: 2, tax: 0.38 });
});

test('an existing credit note for everything rules out a discount; one for a part does not', opts, async () => {
  const inv = await invoice({ invoice_date: '2026-08-04' });
  const credit = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  assert.equal((await pay(inv, 116.62, 2.38)).status, 409);
  ok(await a.put(`/api/invoices/${credit.id}`, { items: [{ description: 'Teil', quantity: 1, unit_price: 50, tax_rate: 19 }] }));
  ok(await pay(inv, 116.62, 2.38), 201);
});

test('payment terms: emptied terms stay empty, company terms without deduction create no discount by themselves', opts, async () => {
  ok(await settings({ invoice_terms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.' }));
  const plain = await invoice({ status: 'draft' });
  assert.deepEqual([plain.cash_discount, plain.terms], [null, 'Zahlbar innerhalb von 14 Tagen ohne Abzug.']);
  const chosen = await invoice({ status: 'draft', terms: '', cash_discount_percent: 2, cash_discount_days: 14 });
  assert.deepEqual([chosen.cash_discount.amount, chosen.terms], [2.38, '']);
  ok(await settings({ invoice_terms: 'Zahlbar innerhalb von 30 Tagen.' }));
});

test('CSV import takes the discount, imported invoices promise none', opts, async () => {
  const inv = await invoice({ number: 'SK-300' });
  const csv = 'Rechnungsnummer;Betrag;Datum;Skonto\nSK-300;116,62;2026-04-01;2,38';
  const res = await a.post('/api/import/payments', { csv });
  assert.equal(res.status < 300, true, JSON.stringify(res.data));
  assert.equal((await load(inv.id)).status, 'paid');
  await a.post('/api/import/invoices', { csv: 'Rechnungsnummer;Kunde;Datum;Beschreibung;Menge;Einzelpreis;Steuersatz\nALT-1;Muster Handel;2026-03-01;Alt;1;100;19' });
  const old = await db.get("SELECT cash_discount_percent FROM invoices WHERE company_id=? AND notes LIKE '%ALT-1%'", companyId);
  assert.deepEqual(old, { cash_discount_percent: null });
});

test('public link shows the terms, the PDF is created, dunning skips the paid invoice', opts, async () => {
  const inv = await invoice({ due_date: '2026-04-19' });
  const doc = ok(await app.client().get(`/api/public/invoice/${inv.public_token}`)).invoice;
  assert.equal(doc.cash_discount.payable, 116.62);
  assert.equal((await a.get(`/api/invoices/${inv.id}/pdf`)).status, 200);
  assert.equal((await a.get(`/api/clients/${client}/statement.pdf`)).status, 200);
  ok(await pay(inv, 116.62, 2.38), 201);
  assert.equal(ok(await a.get('/api/dunning/preview')).some((x) => (x.invoice || x).id === inv.id), false);
});

test('period lock: a discount in a locked period is refused; terms survive switching off', opts, async () => {
  const inv = await invoice({ invoice_date: '2026-06-01' });
  ok(await settings({ cash_discount_enabled: false }));
  assert.equal((await load(inv.id)).cash_discount.amount, 2.38);
  assert.equal((await pay(inv, 116.62, 2.38, { payment_date: '2026-06-05' })).status, 409);
  // Switched off, a payment keeps its discount on its own invoice but does not take it to another one
  const taken = await db.get('SELECT id, invoice_id FROM payments WHERE company_id=? AND cash_discount > 0 ORDER BY id DESC LIMIT 1', companyId);
  ok(await a.put(`/api/payments/${taken.id}`, { notes: 'x' }));
  assert.equal((await a.put(`/api/payments/${taken.id}`, { invoice_id: inv.id })).status, 409);
  ok(await settings({ cash_discount_enabled: true, lock_date: '2026-05-31' }));
  assert.equal((await pay(inv, 116.62, 2.38, { payment_date: '2026-05-31' })).status, 423);
  ok(await pay(inv, 116.62, 2.38, { payment_date: '2026-06-05' }), 201);
});
