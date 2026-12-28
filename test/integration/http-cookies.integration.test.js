'use strict';

/**
 * E2E (production mode): session cookies with the `__Host-` prefix – Secure, Path=/, without Domain;
 * sessions with the previous cookie name stay valid for a transition period, signing out deletes both names.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ NODE_ENV: 'production', BELEGBAUM_SECRET: 'e2e-cookie-test-'.padEnd(48, 'x') });
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'keks@test.de', companyName: 'Keks GmbH' });
});

test.after(async () => {
  if (app) await app.close();
});

const setCookies = (res) => res.headers.getSetCookie();

test('Login setzt __Host-Cookie (Secure, Path=/, ohne Domain) und entfernt das alte', opts, async () => {
  const c = app.client();
  const res = await c.login('keks@test.de');
  const cookies = setCookies(res);
  const session = cookies.find((s) => s.startsWith('__Host-belegbaum_token='));
  assert.ok(session, cookies.join(' | '));
  assert.match(session, /; Secure/);
  assert.match(session, /; Path=\//);
  assert.match(session, /; HttpOnly/);
  assert.doesNotMatch(session, /Domain=/i);
  assert.ok(cookies.some((s) => /^belegbaum_token=;.*Expires=Thu, 01 Jan 1970/.test(s)), 'altes Cookie wird gelöscht');
  assert.equal((await c.get('/api/auth/me')).status, 200);

  const out = setCookies(await c.post('/api/auth/logout'));
  for (const name of ['__Host-belegbaum_token', 'belegbaum_token', '__Host-belegbaum_company']) {
    assert.ok(out.some((s) => s.startsWith(`${name}=;`) && /Secure/.test(s)), `${name} gelöscht`);
  }
  assert.equal((await c.get('/api/auth/me')).status, 401);
});

test('Cookie ohne __Host-Präfix wird nicht angenommen (Cookie-Tossing von Subdomains)', opts, async () => {
  const token = (await app.client().post('/api/auth/login', { email: 'keks@test.de', password: PASSWORD })).data.token;
  const legacy = app.client();
  legacy.cookies.set('belegbaum_token', token);
  assert.equal((await legacy.get('/api/auth/me')).status, 401);
});
