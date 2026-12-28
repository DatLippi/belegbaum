'use strict';

/**
 * E2E: request bodies are only parsed after the rate limit and sign-in (finding from the security audit 2026-12-09:
 * an anonymous 2 MB body used to block the event loop before the 401 came).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'koerper@test.de' });
});

test.after(async () => {
  if (app) await app.close();
});

const post = (path, body, headers = {}) =>
  fetch(app.base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

test('anonyme Anfrage an die geschützte API: 401 ohne den Körper zu lesen', opts, async () => {
  // Broken JSON: if it were parsed, the answer would be 400 instead of 401
  const r = await post('/api/clients', '{"name": ' + 'x'.repeat(1024 * 1024));
  assert.equal(r.status, 401);
});

test('angemeldet: Körper bis 2 MB werden geparst und bereinigt', opts, async () => {
  const c = app.client();
  await c.login('koerper@test.de');
  const r = await c.post('/api/clients', { name: 'Groß\u0000 GmbH', notes: 'n'.repeat(200 * 1024) });
  assert.equal(r.status, 201, JSON.stringify(r.data).slice(0, 200));
  assert.equal((r.data.data || r.data).name, 'Groß GmbH', 'NUL entfernt');
});

test('anonyme Bereiche: nur kleine, unkomprimierte Körper', opts, async () => {
  const gz = zlib.gzipSync(JSON.stringify({ email: 'a@b.de', password: 'x' }));
  const r = await post('/api/auth/login', gz, { 'content-encoding': 'gzip' });
  assert.equal(r.status, 415);
  const gross = await post('/api/auth/login', JSON.stringify({ email: 'a@b.de', password: 'p'.repeat(70 * 1024) }));
  assert.equal(gross.status, 413);
  // the parser runs before all routes: its messages are translated all the same
  assert.equal((await gross.json()).error, 'Anfrage zu groß.');
  const en = await post('/api/auth/login', JSON.stringify({ email: 'a@b.de', password: 'p'.repeat(70 * 1024) }), { 'x-ui-locale': 'en' });
  assert.equal((await en.json()).error, 'Request too large.');
});

test('Uploads: zu viele oder zu große Textfelder → 413 statt unbegrenzter Pufferung', opts, async () => {
  const c = app.client();
  await c.login('koerper@test.de');
  const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const send = async (fill) => {
    const form = new FormData();
    fill(form);
    form.append('file', new Blob(['hallo'], { type: 'text/plain' }), 'a.txt');
    return fetch(app.base + '/api/attachments', { method: 'POST', headers: { cookie, origin: app.base }, body: form });
  };
  assert.equal((await send((f) => Array.from({ length: 30 }, (_, i) => f.append(`f${i}`, 'x')))).status, 413);
  assert.equal((await send((f) => f.append('entity', 'x'.repeat(100 * 1024)))).status, 413);
  assert.equal((await send((f) => f.append('entity', 'general'))).status, 201);
});
