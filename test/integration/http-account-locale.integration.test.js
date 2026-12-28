'use strict';

/**
 * E2E: an account takes over the interface language in which it is created (header X-UI-Locale of the interface):
 * registration (without and with mail confirmation) and accepting a team invitation. Whoever registers in English
 * sees English after the sign-in and gets account mails in English; without it, German stays. The language of the
 * company (documents, client mails) does not change because of this.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, inviteMember, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const EN = { 'X-UI-Locale': 'en' };

let app;
let db;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_REGISTRATION: '1' });
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
});

test.after(async () => {
  if (app) await app.close();
  delete process.env.BELEGBAUM_REGISTRATION;
});

const locale = async (email) => (await db.get('SELECT locale FROM users WHERE lower(email)=?', email)).locale;

test('registration in English creates an English account, the company keeps its language', opts, async () => {
  const c = app.client();
  const r = await c.request('POST', '/api/auth/register', { body: { email: 'reg-en@example.org', password: PASSWORD, name: 'Eve' }, headers: EN });
  assert.equal(r.status, 200);
  assert.equal(await locale('reg-en@example.org'), 'en');
  const company = await db.get('SELECT c.locale FROM companies c JOIN users u ON u.id=c.user_id WHERE u.email=?', 'reg-en@example.org');
  assert.equal(company.locale, 'de');
  const login = await app.client().post('/api/auth/login', { email: 'reg-en@example.org', password: PASSWORD });
  assert.equal(login.data.user.locale, 'en');
});

test('registration without a language stays German', opts, async () => {
  const r = await app.client().post('/api/auth/register', { email: 'reg-de@example.org', password: PASSWORD, name: 'Dora' });
  assert.equal(r.status, 200);
  assert.equal(await locale('reg-de@example.org'), 'de');
});

test('an unknown language in the header gives German', opts, async () => {
  const r = await app.client().request('POST', '/api/auth/register', { body: { email: 'reg-xx@example.org', password: PASSWORD }, headers: { 'X-UI-Locale': 'xx' } });
  assert.equal(r.status, 200);
  assert.equal(await locale('reg-xx@example.org'), 'de');
});

test('an invitation accepted in English gives an English account', opts, async () => {
  await seedUser({ email: 'chef@example.org', companyName: 'Team GmbH' });
  const boss = app.client();
  await boss.login('chef@example.org');
  const invite = await boss.post('/api/companies/users', { email: 'neu-en@example.org', role: 'member' });
  assert.equal(invite.status, 202);
  const token = invite.data.data.link.split('/invite/')[1];
  const joined = await app.client().request('POST', '/api/auth/invite/register', { body: { token, password: PASSWORD, name: 'Neo' }, headers: EN });
  assert.equal(joined.status, 201);
  assert.equal(await locale('neu-en@example.org'), 'en');
  const de = await inviteMember(app, boss, { email: 'neu-de@example.org' });
  assert.equal(de.joined.status, 201);
  assert.equal(await locale('neu-de@example.org'), 'de');
});
