'use strict';

/** E2E: date of supply on invoices, credit notes, recurring invoices and invoices from time entries; migration 0049. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let c;
let client;
let businessToday;
let addDays;
const items = [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }];
const dates = (inv) => [inv.service_from, inv.service_to];

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../helpers/testDb').db;
  await require('../helpers/testDb').reset();
  ({ businessToday, addDays } = require('../../src/utils'));
  await seedUser({ email: 'inhaber@test.de', companyName: 'Leistungs GmbH' });
  c = app.client();
  await c.login('inhaber@test.de');
  client = (await c.post('/api/clients', { name: 'Kunde AG', email: 'kunde@test.de' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('invoice: store, keep, change and remove the date of supply; credit note takes it over', opts, async () => {
  const res = await c.post('/api/invoices', { client_id: client.id, items, service_from: '2026-03-01', service_to: '2026-03-15' });
  assert.equal(res.status, 201);
  const url = `/api/invoices/${res.data.data.id}`;
  assert.deepEqual(dates(res.data.data), ['2026-03-01', '2026-03-15']);
  assert.equal(res.data.data.service_date_legacy, false);
  assert.deepEqual(dates((await c.put(url, { items })).data.data), ['2026-03-01', '2026-03-15'], 'a client without the field keeps it');
  assert.deepEqual(dates((await c.put(url, { items, service_from: '', service_to: '' })).data.data), [null, null]);
  assert.deepEqual(dates((await c.put(url, { items, service_from: '2026-03-04' })).data.data), ['2026-03-04', '2026-03-04']);
  assert.equal((await c.put(url, { items, service_from: '2026-03-04', service_to: '2026-03-01' })).status, 400);
  assert.equal((await c.put(url, { items, service_from: '2026-02-30' })).status, 400);

  await c.post(`${url}/status`, { status: 'sent' });
  const credit = (await c.post(`${url}/credit`, {})).data.data;
  assert.deepEqual(dates(credit), ['2026-03-04', '2026-03-04']);

  const none = (await c.post('/api/invoices', { client_id: client.id, items })).data.data;
  assert.deepEqual(dates(none), [null, null], 'the server invents nothing');
  assert.equal((await c.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('recurring invoice: the rule of the template sets the period', opts, async () => {
  const today = businessToday();
  const template = { client_id: client.id, frequency: 'weekly', start_date: today, items };
  assert.equal((await c.post('/api/recurring', { ...template, service_period: 'next' })).status, 400);
  const rec = (await c.post('/api/recurring', { ...template, service_period: 'previous' })).data.data;
  assert.equal(rec.service_period, 'previous');
  assert.equal((await c.put(`/api/recurring/${rec.id}`, { notes: 'x' })).data.data.service_period, 'previous');
  const silent = (await c.post('/api/recurring', template)).data.data;
  const run = (await c.post('/api/recurring/run', {})).data.data;
  assert.deepEqual(run.errors, []);
  const generated = async (id) => (await c.get(`/api/invoices/${run.created.find((x) => x.recurring_id === id).invoice_id}`)).data.data;
  assert.deepEqual(dates(await generated(rec.id)), [addDays(today, -7), addDays(today, -1)]);
  assert.deepEqual(dates(await generated(silent.id)), [null, null]);
});

test('recurring invoice: periods follow each other without gaps', opts, async () => {
  const rec = (await c.post('/api/recurring', { client_id: client.id, frequency: 'monthly', start_date: '2026-01-31', remaining_cycles: 3, items, service_period: 'previous' })).data.data;
  const spans = [];
  for (let i = 0; i < 3; i++) {
    const run = (await c.post('/api/recurring/run', {})).data.data;
    const made = run.created.find((x) => x.recurring_id === rec.id);
    spans.push(dates((await c.get(`/api/invoices/${made.invoice_id}`)).data.data));
  }
  assert.deepEqual(spans, [['2025-12-31', '2026-01-30'], ['2026-01-31', '2026-03-02'], ['2026-03-03', '2026-04-02']]);
});

test('intra-Community: a template without a period stays a draft, a credit note keeps the date of an older invoice', opts, async () => {
  const eu = (await c.post('/api/clients', { name: 'Client SARL', country: 'FR', tax_mode: 'intra_eu', vat_number: 'FR12345678901' })).data.data;
  const template = { client_id: eu.id, frequency: 'monthly', start_date: businessToday(), auto_send: true, items };
  const silent = (await c.post('/api/recurring', template)).data.data;
  const stated = (await c.post('/api/recurring', { ...template, service_period: 'date' })).data.data;
  const run = (await c.post('/api/recurring/run', {})).data.data;
  const status = async (id) => (await c.get(`/api/invoices/${run.created.find((x) => x.recurring_id === id).invoice_id}`)).data.data.status;
  assert.equal(await status(silent.id), 'draft');
  assert.equal(await status(stated.id), 'sent');

  const old = (await c.post('/api/invoices', { client_id: eu.id, items, status: 'sent', invoice_date: '2026-05-04' })).data.data;
  await db.run('UPDATE invoices SET service_date_legacy=true WHERE id=?', old.id);
  assert.deepEqual(dates((await c.post(`/api/invoices/${old.id}/credit`, {})).data.data), ['2026-05-04', '2026-05-04']);
});

test('time entries: first to last day worked', opts, async () => {
  const ids = [];
  for (const entry_date of ['2026-04-09', '2026-04-02', '2026-04-20']) {
    const res = await c.post('/api/time', { entry_date, minutes: 60, hourly_rate: 80, description: 'Analyse', billable: true });
    assert.equal(res.status, 201);
    ids.push(res.data.data.id);
  }
  const inv = await c.post('/api/time/invoice', { entry_ids: ids, client_id: client.id });
  assert.equal(inv.status, 201);
  assert.deepEqual(dates(inv.data.data), ['2026-04-02', '2026-04-20']);
});

test('migration 0049: issued invoices are marked, drafts are not', opts, async () => {
  const draft = (await c.post('/api/invoices', { client_id: client.id, items })).data.data;
  const issued = (await c.post('/api/invoices', { client_id: client.id, items, status: 'sent' })).data.data;
  const rollback = new Error('rollback');
  await assert.rejects(
    db.tx(async (t) => {
      await t.exec('ALTER TABLE invoices DROP COLUMN service_from, DROP COLUMN service_to, DROP COLUMN service_date_legacy');
      await require('../../src/migrations/0049_service_date').up((sql) => t.exec(sql));
      const flag = async (id) => (await t.get('SELECT service_date_legacy AS v FROM invoices WHERE id=?', id)).v;
      assert.equal(await flag(issued.id), true);
      assert.equal(await flag(draft.id), false);
      throw rollback;
    }),
    rollback
  );
});
