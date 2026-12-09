'use strict';

/**
 * Die enge Bremse auf /api/auth gilt nur für Anmeldevorgänge (POST). Die Sitzungsabfrage /api/auth/me läuft bei jedem
 * Seitenaufruf und darf eine gültige Sitzung nicht beenden, auch wenn viele Nutzer hinter einer IP sitzen.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const AUTH_MAX = 4;

let app;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_RATELIMIT_AUTH_MAX: String(AUTH_MAX) });
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'limit@test.de', companyName: 'Limit GmbH' });
});

test.after(async () => {
  if (app) await app.close();
});

test('/api/auth/me zählt nicht gegen die Anmeldebremse, Logins schon', opts, async () => {
  const c = app.client();
  await c.login('limit@test.de');
  for (let i = 0; i < AUTH_MAX * 5; i++) {
    assert.equal((await c.get('/api/auth/me')).status, 200, `Aufruf ${i + 1} von /me`);
  }
  const statuses = [];
  for (let i = 0; i < AUTH_MAX + 1; i++) {
    statuses.push((await app.client().post('/api/auth/login', { email: 'limit@test.de', password: PASSWORD })).status);
  }
  assert.ok(statuses.includes(429), `Login-Bremse greift: ${statuses.join(',')}`);
});
