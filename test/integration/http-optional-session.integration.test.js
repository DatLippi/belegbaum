'use strict';

/**
 * E2E: `GET /api/auth/me?optional=1` – the page start asks without a 401 error whether someone is signed in.
 * Without `optional` it stays 401; an invalid cookie or API token delivers no data with `optional=1`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'chef@optional.de', companyName: 'Optional GmbH' });
});

test.after(async () => {
  if (app) await app.close();
});

test('without signing in: optional=1 returns 200 with user null, 401 without optional', opts, async () => {
  const anon = app.client();
  const soft = await anon.get('/api/auth/me?optional=1');
  assert.equal(soft.status, 200);
  assert.deepEqual(soft.data, { user: null });
  assert.equal((await anon.get('/api/auth/me')).status, 401);
  assert.equal((await anon.get('/api/auth/me?optional=0')).status, 401);
});

test('invalid credentials: optional=1 reveals nothing', opts, async () => {
  const bad = app.client();
  bad.cookies.set('belegbaum_token', 'kaputt');
  assert.deepEqual((await bad.get('/api/auth/me?optional=1')).data, { user: null });
  const token = await bad.get('/api/auth/me?optional=1', { headers: { authorization: 'Bearer blb_falsch' } });
  assert.equal(token.status, 200);
  assert.deepEqual(token.data, { user: null });
});

test('signed in: optional=1 returns the same data as without', opts, async () => {
  const owner = app.client();
  await owner.login('chef@optional.de');
  const soft = await owner.get('/api/auth/me?optional=1');
  const hard = await owner.get('/api/auth/me');
  assert.equal(soft.status, 200);
  assert.equal(soft.data.user.email, 'chef@optional.de');
  assert.deepEqual(soft.data, hard.data);
});
