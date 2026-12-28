'use strict';

// Regression tests for smaller findings from the security audit 2026-12-09 (without a database).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

test('throttleKey: führende Leerzeichen ergeben keinen neuen Sperrschlüssel', () => {
  const { throttleKey } = require('../src/security');
  const req = (email) => /** @type {any} */ ({ body: { email }, headers: {}, ip: '203.0.113.5', socket: { remoteAddress: '203.0.113.5' } });
  const plain = throttleKey(req('chef@firma.de'));
  for (const pad of [1, 300, 400, 5000]) assert.equal(throttleKey(req(' '.repeat(pad) + 'Chef@Firma.de')), plain, `pad ${pad}`);
});

test('Webhook-Versand an ein IP-Literal beachtet BELEGBAUM_OFFLINE', async () => {
  const { postJson } = require('../src/webhooks');
  let hits = 0;
  const server = http.createServer((q, r) => {
    hits += 1;
    r.end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
  const { port } = /** @type {import('net').AddressInfo} */ (server.address());
  const prev = { off: process.env.BELEGBAUM_OFFLINE, allow: process.env.BELEGBAUM_OUTBOUND_ALLOW };
  process.env.BELEGBAUM_OFFLINE = '1';
  process.env.BELEGBAUM_OUTBOUND_ALLOW = '127.0.0.1';
  try {
    await assert.rejects(postJson(`http://127.0.0.1:${port}/hook`, '{}', {}), (/** @type {any} */ e) => e.offline === true);
    assert.equal(hits, 0);
  } finally {
    for (const [k, v] of [['BELEGBAUM_OFFLINE', prev.off], ['BELEGBAUM_OUTBOUND_ALLOW', prev.allow]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    server.close();
  }
});
