'use strict';

/**
 * E2E: Login-Sperren liegen zusätzlich in der Datenbank – nach einem Neustart (leerer Speicher) bleibt
 * eine Sperre bestehen, die Tabelle enthält keine Klartext-Adressen/IPs, erfolgreiche Anmeldung löscht den Zähler.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let security;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_LOGIN_MAX_ATTEMPTS: '3' });
  db = require('../helpers/testDb').db;
  security = require('../../src/security');
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'sperre@test.de' });
  await seedUser({ email: 'frei@test.de' });
});

test.after(async () => {
  if (app) await app.close();
});

test('Sperre übersteht einen Neustart und steht nur gehasht in der Datenbank', opts, async () => {
  const c = app.client();
  for (let i = 0; i < 3; i++) assert.equal((await c.post('/api/auth/login', { email: 'sperre@test.de', password: 'falsch' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: 'sperre@test.de', password: 'geheim123' })).status, 429);
  await security.throttle.flush();

  const rows = await db.all('SELECT * FROM login_throttle');
  assert.ok(rows.length >= 1);
  const dump = JSON.stringify(rows);
  assert.ok(!dump.includes('sperre@test.de') && !dump.includes('127.0.0.1'), 'nur Hashes');

  // „Neustart“: Speicher leer – die Sperre kommt aus der Datenbank (Login-Prüfung und restore())
  security.throttle.state.clear();
  assert.equal((await c.post('/api/auth/login', { email: 'sperre@test.de', password: 'geheim123' })).status, 429);
  security.throttle.state.clear();
  assert.ok((await security.throttle.restore()) >= 1);
  assert.equal((await c.post('/api/auth/login', { email: 'sperre@test.de', password: 'geheim123' })).status, 429);
});

test('Erfolgreiche Anmeldung löscht den Fehlzähler auch in der Datenbank', opts, async () => {
  const c = app.client();
  assert.equal((await c.post('/api/auth/login', { email: 'frei@test.de', password: 'falsch' })).status, 401);
  await security.throttle.flush();
  const before = (await db.get('SELECT COUNT(*)::int AS n FROM login_throttle')).n;
  await c.login('frei@test.de');
  await security.throttle.flush();
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM login_throttle')).n, before - 1);
});
