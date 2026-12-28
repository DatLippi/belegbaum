'use strict';

/**
 * The tight brake on /api/auth applies only to sign-in operations (POST). The session query /api/auth/me runs on every
 * page view and must not end a valid session, even if many users sit behind one IP.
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

test('/api/auth/me does not count towards the sign-in limit, sign-ins do', opts, async () => {
  const c = app.client();
  await c.login('limit@test.de');
  for (let i = 0; i < AUTH_MAX * 5; i++) {
    assert.equal((await c.get('/api/auth/me')).status, 200, `call ${i + 1} of /me`);
  }
  const statuses = [];
  for (let i = 0; i < AUTH_MAX + 1; i++) {
    statuses.push((await app.client().post('/api/auth/login', { email: 'limit@test.de', password: PASSWORD })).status);
  }
  assert.ok(statuses.includes(429), `the sign-in limit applies: ${statuses.join(',')}`);
});
