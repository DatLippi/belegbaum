'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sentry = require('../src/sentry');

const DSN = 'https://abc123@o1.ingest.sentry.io/42';

function recorder() {
  const calls = [];
  return { calls, transport: async (url, init) => calls.push({ url, init }) };
}

test('sentry: DSN wird zu Envelope-URL und Schlüssel', () => {
  assert.deepEqual(sentry.parseDsn(DSN), {
    publicKey: 'abc123',
    projectId: '42',
    envelopeUrl: 'https://o1.ingest.sentry.io/api/42/envelope/',
  });
  assert.equal(sentry.parseDsn('https://key@sentry.example.com/unter/7').envelopeUrl, 'https://sentry.example.com/unter/api/7/envelope/');
  assert.equal(sentry.parseDsn(''), null);
  assert.equal(sentry.parseDsn('kein-dsn'), null);
  assert.equal(sentry.parseDsn('https://o1.ingest.sentry.io/42'), null, 'ohne Schlüssel');
  assert.equal(sentry.parseDsn('ftp://k@host/1'), null);
});

test('sentry: ohne DSN deaktiviert – nichts wird gesendet', async () => {
  const r = recorder();
  const client = sentry.createClient({ dsn: '', transport: r.transport });
  assert.equal(client.enabled, false);
  assert.equal(await client.send(new Error('x')), false);
  assert.equal(r.calls.length, 0);
});

test('sentry: Envelope mit Auth-Header und datensparsamem Event', async () => {
  const r = recorder();
  const client = sentry.createClient({ dsn: DSN, transport: r.transport });
  const ctx = {
    source: 'http',
    requestId: 'req-9',
    status: 500,
    userId: 5,
    companyId: 2,
    method: 'GET',
    path: '/api/clients?q=Max%20Mustermann',
    fingerprint: 'fp1',
    // Felder, die nie übertragen werden dürfen:
    email: 'max@example.com',
    cookie: 'belegbaum_token=geheim',
    body: { password: 'geheim' },
  };
  assert.equal(await client.send(new TypeError('kaputt'), ctx), true);
  assert.equal(r.calls.length, 1);
  const { url, init } = r.calls[0];
  assert.equal(url, 'https://o1.ingest.sentry.io/api/42/envelope/');
  assert.equal(init.method, 'POST');
  assert.match(init.headers['X-Sentry-Auth'], /sentry_version=7, sentry_key=abc123, sentry_client=belegbaum\//);
  const lines = init.body.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.equal(JSON.parse(lines[1]).type, 'event');
  const event = JSON.parse(lines[2]);
  assert.equal(event.exception.values[0].type, 'TypeError');
  assert.equal(event.exception.values[0].value, 'kaputt');
  assert.equal(event.tags.request_id, 'req-9');
  assert.equal(event.tags.company_id, '2');
  assert.deepEqual(event.user, { id: '5' });
  assert.deepEqual(event.request, { method: 'GET', url: '/api/clients' }, 'Query (Suchbegriffe) wird entfernt');
  assert.deepEqual(event.fingerprint, ['fp1']);
  assert.match(event.event_id, /^[0-9a-f]{32}$/);
  for (const secret of ['max@example.com', 'geheim', 'Mustermann']) {
    assert.ok(!init.body.includes(secret), `darf nicht übertragen werden: ${secret}`);
  }
});

test('sentry: gleiche Fehler werden gedrosselt', async () => {
  const r = recorder();
  let now = 1_000_000;
  const client = sentry.createClient({ dsn: DSN, transport: r.transport, throttleMs: 60000, now: () => now });
  assert.equal(await client.send(new Error('a'), { fingerprint: 'x' }), true);
  assert.equal(await client.send(new Error('a'), { fingerprint: 'x' }), false);
  assert.equal(await client.send(new Error('b'), { fingerprint: 'y' }), true);
  now += 60001;
  assert.equal(await client.send(new Error('a'), { fingerprint: 'x' }), true);
  assert.equal(r.calls.length, 3);
});

test('sentry: Übertragungsfehler werfen nicht', async () => {
  const client = sentry.createClient({
    dsn: DSN,
    transport: async () => {
      throw new Error('Netz weg');
    },
  });
  const origError = console.error;
  console.error = () => {};
  try {
    assert.equal(await client.send(new Error('x')), false);
  } finally {
    console.error = origError;
  }
});

test('sentry: Stackframes älteste zuerst, eigene Dateien relativ und in_app', () => {
  const frames = sentry.parseFrames(new Error('x').stack);
  const own = frames.filter((f) => f.in_app);
  assert.ok(own.length >= 1);
  assert.equal(own[own.length - 1].filename, 'test/sentry.test.js', 'jüngster eigener Frame zuletzt');
  assert.ok(frames.every((f) => Number.isInteger(f.lineno)));
});
