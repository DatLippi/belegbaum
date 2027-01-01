'use strict';

/**
 * First account with the setup code while the mail server is entered wrongly: it can sign in at once. The code is used up by then, so an
 * account waiting for a mail that never arrives would lock the operator out for good.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const SETTINGS = {
  BELEGBAUM_REGISTRATION: 'closed',
  BELEGBAUM_SETUP_CODE: 'Setup0123456789Code',
  BELEGBAUM_SMTP_HOST: '127.0.0.1',
  BELEGBAUM_SMTP_PORT: '1', // nobody answers here
  BELEGBAUM_SMTP_USER: 'apikey',
};
let app;

test.before(async () => {
  if (!enabled) return;
  app = await startApp(SETTINGS);
  await require('../helpers/testDb').reset();
});
test.after(async () => {
  if (app) await app.close();
  for (const key of Object.keys(SETTINGS)) delete process.env[key];
});

const register = (email, code) => app.client().post('/api/auth/register', { email, password: PASSWORD, company_name: 'Muster GmbH', setup_code: code });

test('the setup code opens exactly one account, which needs no confirmation by mail', opts, async () => {
  assert.equal((await register('owner@example.org', 'wrong')).status, 403);
  const first = await register('owner@example.org', SETTINGS.BELEGBAUM_SETUP_CODE);
  assert.equal(first.status, 200);
  assert.equal(first.data.verify_required, undefined);
  await app.client().login('owner@example.org');
  assert.equal((await register('second@example.org', SETTINGS.BELEGBAUM_SETUP_CODE)).status, 403, 'the code is used up');
});

test('with open registration the address still has to be confirmed', opts, async () => {
  process.env.BELEGBAUM_REGISTRATION = 'open';
  try {
    const res = await register('guest@example.org', SETTINGS.BELEGBAUM_SETUP_CODE);
    assert.equal(res.data.verify_required, true);
    assert.equal((await app.client().post('/api/auth/login', { email: 'guest@example.org', password: PASSWORD })).status === 200, false);
  } finally {
    process.env.BELEGBAUM_REGISTRATION = 'closed';
  }
});

test('the start warns about a mail server without a sender address', opts, async () => {
  const { startupWarnings } = require('../../src/securityChecks');
  const warned = async () => (await startupWarnings()).some((w) => w.includes('BELEGBAUM_SMTP_FROM'));
  assert.equal(await warned(), true);
  process.env.BELEGBAUM_SMTP_FROM = 'Belegbaum <belegbaum@example.org>';
  try {
    assert.equal(await warned(), false);
  } finally {
    delete process.env.BELEGBAUM_SMTP_FROM;
  }
});

test('the start warns if addresses have to be confirmed but no mail server can send the links', opts, async () => {
  const { startupWarnings } = require('../../src/securityChecks');
  const warned = async () => (await startupWarnings()).some((w) => w.includes('BELEGBAUM_REGISTRATION_VERIFY'));
  assert.equal(await warned(), false);
  delete process.env.BELEGBAUM_SMTP_HOST;
  process.env.BELEGBAUM_REGISTRATION_VERIFY = '1';
  try {
    assert.equal(await warned(), true);
  } finally {
    process.env.BELEGBAUM_SMTP_HOST = SETTINGS.BELEGBAUM_SMTP_HOST;
    delete process.env.BELEGBAUM_REGISTRATION_VERIFY;
  }
});

test('wrong setup codes are limited, whatever address the request names', opts, async () => {
  await require('../helpers/testDb').reset();
  // One wrong attempt from the first test already counts
  for (let i = 0; i < 4; i++) assert.equal((await register(`guess-${i}@example.org`, 'wrong')).status, 403);
  assert.equal((await register('guess-5@example.org', SETTINGS.BELEGBAUM_SETUP_CODE)).status, 429);
});
