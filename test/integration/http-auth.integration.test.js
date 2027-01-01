'use strict';

/**
 * E2E: sign-in via the HTTP API – registration, session, login throttling,
 * two-factor authentication and API tokens.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD, holdClock } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
});

test.after(async () => {
  if (app) await app.close();
});

test('registration creates user + company, session by cookie, logout ends it', opts, async () => {
  const c = app.client();
  const reg = await c.post('/api/auth/register', { email: 'Neu@Test.de', password: PASSWORD, name: 'Neu', company_name: 'Neu GmbH' });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  assert.equal(reg.data.user.email, 'neu@test.de', 'the email address is normalised');
  assert.ok(reg.data.token);

  const me = await c.get('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.company.name, 'Neu GmbH');
  assert.equal((await c.get('/api/clients')).status, 200);

  assert.equal((await c.post('/api/auth/logout')).status, 200);
  assert.equal((await c.get('/api/auth/me')).status, 401);
  assert.equal((await c.get('/api/clients')).status, 401);

  const dup = await app.client().post('/api/auth/register', { email: 'neu@test.de', password: PASSWORD });
  assert.equal(dup.status, 400);
  const short = await app.client().post('/api/auth/register', { email: 'kurz@test.de', password: '123' });
  assert.equal(short.status, 400);
});

test('sign-in: wrong password 401, locked after 5 failed attempts (429 + Retry-After)', opts, async () => {
  await seedUser({ email: 'sperre@test.de' });
  const c = app.client();
  for (let i = 0; i < 5; i += 1) {
    const res = await c.post('/api/auth/login', { email: 'sperre@test.de', password: 'falsch' });
    assert.equal(res.status, 401, `attempt ${i + 1}`);
  }
  const locked = await c.post('/api/auth/login', { email: 'sperre@test.de', password: PASSWORD });
  assert.equal(locked.status, 429, 'locked even with the correct password');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);

  // The lock applies per email + IP – other accounts stay usable
  await seedUser({ email: 'frei@test.de' });
  assert.equal((await c.post('/api/auth/login', { email: 'frei@test.de', password: PASSWORD })).status, 200);
});

test('two-factor: set up, afterwards sign-in only with a valid code', opts, async (t) => {
  holdClock(t);
  const totp = require('../../src/totp');
  await seedUser({ email: '2fa@test.de' });
  const c = app.client();
  await c.login('2fa@test.de');

  const setup = await c.post('/api/2fa/setup');
  assert.equal(setup.status, 200);
  const { secret } = setup.data.data;
  assert.ok(secret);
  assert.equal((await c.post('/api/2fa/enable', { password: 'geheim123', token: '000000' })).status, 400);
  const enableCode = totp.totp(secret);
  assert.equal((await c.post('/api/2fa/enable', { password: 'geheim123', token: enableCode })).status, 200);
  assert.equal((await c.get('/api/2fa/status')).data.enabled, true);
  assert.equal((await c.get('/api/auth/me')).data.user.totp_enabled, true);

  const fresh = app.client();
  const noCode = await fresh.post('/api/auth/login', { email: '2fa@test.de', password: PASSWORD });
  assert.equal(noCode.status, 401);
  assert.equal(noCode.data.totp_required, true);
  const wrongCode = await fresh.post('/api/auth/login', { email: '2fa@test.de', password: PASSWORD, totp: '000000' });
  assert.equal(wrongCode.status, 401);
  // Every code is valid only once: the activation code is used up, the code of the next time step is valid.
  const replay = await fresh.post('/api/auth/login', { email: '2fa@test.de', password: PASSWORD, totp: enableCode });
  assert.equal(replay.status, 401, 'a code already used is rejected');
  const ok = await fresh.post('/api/auth/login', { email: '2fa@test.de', password: PASSWORD, totp: totp.totp(secret, Date.now() + 30000) });
  assert.equal(ok.status, 200);
  assert.equal((await fresh.get('/api/clients')).status, 200);
});

test('API token: create, use by Bearer/X-Api-Token, revoke', opts, async () => {
  await seedUser({ email: 'api@test.de', companyName: 'API GmbH' });
  const c = app.client();
  await c.login('api@test.de');
  const created = await c.post('/api/api-tokens', { password: 'geheim123',  name: 'CI' });
  assert.equal(created.status, 201);
  const { id, token } = created.data.data;
  assert.match(token, /^blb_[0-9a-f]{48}$/);

  const bearer = app.client();
  bearer.headers.Authorization = `Bearer ${token}`;
  assert.equal((await bearer.get('/api/clients')).status, 200);
  assert.equal((await bearer.get('/api/auth/me')).data.company.name, 'API GmbH');
  const header = app.client();
  header.headers['X-Api-Token'] = token;
  assert.equal((await header.post('/api/clients', { name: 'Per Token AG' })).status, 201);
  // Instance-wide administration can never be reached with API tokens
  assert.equal((await bearer.get('/api/backups')).status, 403);

  const list = (await c.get('/api/api-tokens')).data.data;
  assert.ok(list.some((t) => t.id === id && t.last_used_at), 'the use is noted');
  assert.ok(!JSON.stringify(list).includes(token), 'the token is never delivered again');

  assert.equal((await c.del(`/api/api-tokens/${id}`)).status, 200);
  assert.equal((await bearer.get('/api/clients')).status, 401);
  const bogus = app.client();
  bogus.headers.Authorization = 'Bearer blb_ungueltig';
  assert.equal((await bogus.get('/api/clients')).status, 401);
});

test('/api/instance names the demo account only if it exists', opts, async () => {
  const c = app.client();
  const before = await c.get('/api/instance');
  assert.equal(before.data.blocked_text, 'Diese Funktion ist auf dieser Installation nicht verfügbar.');
  assert.equal(before.status, 200);
  assert.equal(before.data.demo, false, 'no demo hint without the seed');
  assert.equal(before.data.https_required, false, 'outside production the session cookie works over http');
  process.env.NODE_ENV = 'production';
  try {
    assert.equal((await c.get('/api/instance')).data.https_required, true, 'the sign-in page explains the Secure cookie');
  } finally {
    delete process.env.NODE_ENV;
  }
  const reg = await c.post('/api/auth/register', { email: 'demo@example.org', password: PASSWORD, name: 'Demo', company_name: 'Demo GmbH' });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  assert.equal((await app.client().get('/api/instance')).data.demo, true);
});

test('the sign-in names the language of the account, so that even the greeting matches', opts, async () => {
  const c = app.client();
  const reg = await c.post('/api/auth/register', { email: 'sprache@example.org', password: PASSWORD, name: 'S', company_name: 'S GmbH' });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  assert.equal((await c.put('/api/settings/profile', { locale: 'en' })).status, 200);
  const res = await app.client().login('sprache@example.org');
  assert.equal(res.data.user.locale, 'en');
});
