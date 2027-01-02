'use strict';

/** E2E: warning before the turnover limits of a small business on the dashboard, across the turn of the year with a set clock. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const { mock } = test;

let app;
let a;
let clientId;

async function at(time) {
  mock.timers.setTime(Date.parse(time));
  a = app.client();
  await a.login('grenze@test.de');
}
async function ok(request) {
  const res = await request;
  assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.data)}`);
  return res.data.data;
}
const settings = (body) => a.put('/api/settings/company', body);
const turnover = async () => (await ok(a.get('/api/dashboard'))).turnover;
async function paid(amount, date, extra = {}) {
  const inv = await ok(a.post('/api/invoices', { client_id: clientId, status: 'sent', invoice_date: date, items: [{ description: 'X', quantity: 1, unit_price: amount, tax_rate: 0 }], ...extra }));
  await ok(a.post('/api/payments', { client_id: clientId, invoice_id: inv.id, amount, payment_date: date }));
  return inv.id;
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_TIMEZONE: 'Europe/Berlin' });
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'grenze@test.de', companyName: 'Grenze' });
  await seedUser({ email: 'fremd@test.de', companyName: 'Fremd' });
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T12:00:00Z') });
  await at('2026-12-30T12:00:00Z');
  clientId = (await ok(a.post('/api/clients', { name: 'Kunde' }))).id;
  const b = app.client();
  await b.login('fremd@test.de');
  await ok(b.put('/api/settings/company', { small_business: true }));
  const foreign = (await ok(b.post('/api/clients', { name: 'Fremdkunde' }))).id;
  const inv = await ok(b.post('/api/invoices', { client_id: foreign, status: 'sent', invoice_date: '2026-12-01', items: [{ description: 'X', quantity: 1, unit_price: 90000, tax_rate: 0 }] }));
  await ok(b.post('/api/payments', { client_id: foreign, invoice_id: inv.id, amount: 90000, payment_date: '2026-12-01' }));
});

test.after(async () => {
  mock.timers.reset();
  if (app) await app.close();
});

test('only with the exemption, can be switched off, only for accounts in euros', opts, async () => {
  assert.equal(await turnover(), null, 'no small business');
  const saved = await ok(settings({ small_business: true, business_start: '2020-01-01' }));
  assert.deepEqual([saved.small_business_watch, String(saved.business_start).slice(0, 10)], [true, '2020-01-01']);
  const empty = await turnover();
  assert.deepEqual([empty.current.total, empty.notes], [0, []], 'payments of another company do not count');
  await ok(settings({ small_business_watch: false }));
  assert.equal(await turnover(), null);
  await ok(settings({ small_business_watch: true, currency: 'CHF' }));
  assert.equal(await turnover(), null);
  await ok(settings({ currency: 'EUR' }));
  assert.equal((await settings({ business_start: '2026-02-30' })).status, 400);
});

test('31 December and 1 January: exactly 25,000 is fine, one cent more ends the exemption', opts, async () => {
  await paid(25000, '2026-12-30');
  assert.deepEqual((await turnover()).notes, ['next_year_near']);
  await at('2026-12-31T23:30:00Z'); // 1 January, 00:30 in Berlin
  assert.deepEqual((await turnover()).notes, []);
  await paid(0.01, '2026-12-31');
  const over = await turnover();
  assert.deepEqual([over.previous.total, over.current.total, over.notes], [25000.01, 0, ['previous_over']]);
  await ok(settings({ small_business_until: '2026-12-31' }));
  assert.equal(await turnover(), null, 'the user has entered the end');
  await ok(settings({ small_business_until: '' }));
});

test('first year: 25,000 applies at once and names the payment', opts, async () => {
  await ok(settings({ business_start: '2027-01-01' }));
  await at('2027-03-01T12:00:00Z');
  await paid(25000, '2027-02-01');
  assert.deepEqual((await turnover()).notes, ['near']);
  const last = await paid(10, '2027-02-02');
  const r = await turnover();
  assert.deepEqual([r.notes, r.current.crossed.invoice_id, r.current.crossed.date], [['crossed'], last, '2027-02-02']);
  assert.match(r.current.crossed.number, /\d/);
});

test('a sold asset does not count, unless its invoice contains other items', opts, async () => {
  await ok(settings({ asset_register: true }));
  const before = (await turnover()).current.total;
  const sell = async (items, name) => {
    const inv = await ok(a.post('/api/invoices', { client_id: clientId, status: 'sent', invoice_date: '2027-02-20', items }));
    await ok(a.post('/api/payments', { client_id: clientId, invoice_id: inv.id, amount: inv.total, payment_date: '2027-02-20' }));
    await ok(a.post('/api/assets', { name, kind: 'office', method: 'linear', acquired_on: '2026-12-01', cost: 1200, useful_life: 3, disposed_on: '2027-02-20', disposal_kind: 'sold', disposal_invoice_id: inv.id }));
  };
  const camera = { description: 'Kamera', quantity: 1, unit_price: 900, tax_rate: 0 };
  await sell([camera], 'Kamera');
  assert.equal((await turnover()).current.total, before);
  await sell([camera, { description: 'Projekt', quantity: 1, unit_price: 2000, tax_rate: 0 }], 'Kamera 2');
  assert.equal((await turnover()).current.total, before + 2900);
});

test('hidden without the read right for payments', opts, async () => {
  const token = (await ok(a.post('/api/api-tokens', { password: 'geheim123', name: 't', scopes: { invoices: 'read' } }))).token;
  const res = await app.client().get('/api/dashboard', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.data.turnover, null);
});
