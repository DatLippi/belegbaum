'use strict';

/**
 * E2E: hardening – 2FA only with the password, webhook secret encrypted and
 * visible only once, dunning levels only with the administration right and limited, settings validated, tax report
 * without
 * drafts, timer task matches the project.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD, holdClock } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let company;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'rest2-owner@test.de', companyName: 'Rest2 GmbH' })).company;
  owner = app.client();
  await owner.login('rest2-owner@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('activating 2FA only with the password', opts, async (t) => {
  holdClock(t);
  const setup = (await owner.post('/api/2fa/setup', {})).data.data;
  const totp = require('../../src/totp');
  assert.equal((await owner.post('/api/2fa/enable', { token: totp.totp(setup.secret) })).status, 400);
  assert.equal((await owner.post('/api/2fa/enable', { token: totp.totp(setup.secret), password: PASSWORD })).status, 200);
});

test('webhook secret stored encrypted, visible only when created', opts, async () => {
  const res = await owner.post('/api/webhooks', { url: 'https://example.com/hook', event: '*', active: false });
  assert.equal(res.status, 201);
  assert.ok(res.data.data.secret.length >= 32);
  const list = (await owner.get('/api/webhooks')).data.data;
  assert.equal(list[0].secret, undefined);
  assert.ok(list[0].secret_hint.startsWith('••••'));
  const row = await db.get('SELECT secret FROM webhooks WHERE id=?', res.data.data.id);
  assert.notEqual(row.secret, res.data.data.secret, 'not in plain text');
  assert.equal((await owner.post('/api/webhooks', { url: 'https://example.com/x', event: 'gibts.nicht' })).status, 400);
});

test('reminder levels only with the administration right and within limits; settings validated', opts, async () => {
  await seedUser({ email: 'rest2-member@test.de', companyId: company.id, role: 'member' });
  const m = app.client();
  await m.login('rest2-member@test.de');
  assert.equal((await m.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 7, fee: 5 }] })).status, 403);
  assert.equal((await owner.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 7, fee: 99999 }] })).status, 400);
  assert.equal((await owner.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 7, fee: 5 }] })).status, 200);
  assert.equal((await owner.put('/api/settings/company', { invoice_next_number: -5 })).status, 400);
  assert.equal((await owner.put('/api/settings/company', { datev_account_revenue: '84;00' })).status, 400);
  assert.equal((await owner.put('/api/settings/company', { invoice_next_number: 100 })).status, 200);
});

test('tax report without drafts; the task of a timer must belong to the project', opts, async () => {
  const clientId = (await owner.post('/api/clients', { name: 'Kunde' })).data.data.id;
  const today = require('../../src/utils').businessToday();
  await owner.post('/api/invoices', { client_id: clientId, invoice_date: today, items: [{ description: 'E', quantity: 1, unit_price: 1000, tax_rate: 19 }] });
  await owner.post('/api/invoices', { client_id: clientId, invoice_date: today, status: 'sent', items: [{ description: 'S', quantity: 1, unit_price: 100, tax_rate: 19 }] });
  const tax = (await owner.get(`/api/reports/tax-summary?from=${today}&to=${today}`)).data.data;
  const row = tax.rows.find((r) => Number(r.tax_rate) === 19);
  assert.equal(row.net, 100, 'a draft does not count');

  const p1 = (await owner.post('/api/projects', { name: 'P1' })).data.data;
  const p2 = (await owner.post('/api/projects', { name: 'P2' })).data.data;
  const task = (await owner.post('/api/tasks', { project_id: p2.id, title: 'T' })).data.data;
  assert.equal((await owner.post('/api/time/timer/start', { project_id: p1.id, task_id: task.id })).status, 400);
});

test('members see no administration internals; long passwords and broken JSON are rejected cleanly', opts, async () => {
  await owner.put('/api/email/settings', { smtp_host: 'smtp.example.org', smtp_user: 'mailer' });
  const m = app.client();
  await m.login('rest2-member@test.de');
  const company = (await m.get('/api/settings/company')).data.data;
  assert.equal(company.smtp_host, undefined);
  assert.equal(company.smtp_user, undefined);
  assert.equal((await owner.get('/api/settings/company')).data.data.smtp_host, 'smtp.example.org');
  const reg = await app.client().post('/api/auth/register', { email: 'lang@test.de', password: 'ä'.repeat(40) });
  assert.equal(reg.status, 400);
  const bad = await owner.request('POST', '/api/clients', { body: '{"name":', headers: { 'Content-Type': 'application/json' } });
  assert.equal(bad.status, 400);
});
