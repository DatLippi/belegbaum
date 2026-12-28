'use strict';

/**
 * Every documented endpoint runs behind a rate limit. The limits are attached to the mounts in src/server.js, so a new
 * route outside them would go unnoticed. Needs no database: the limit comes first, and the port below leads nowhere, so
 * that no request reaches a real one.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.BELEGBAUM_RATELIMIT_MAX = '100000';
process.env.BELEGBAUM_RATELIMIT_AUTH_MAX = '100000';
process.env.BELEGBAUM_RATELIMIT_PUBLIC_MAX = '100000';
process.env.BELEGBAUM_SCHEDULER = '0';
process.env.PGHOST = '127.0.0.1';
process.env.PGPORT = '1';

const db = require('../src/db');
const { app } = require('../src/server');
const spec = require('../src/openapi');

// The probe and the metrics are answered from memory and called all the time; the tracking pixel has a limit of its own
// that stops counting instead of answering 429
const WITHOUT_HEADER = ['/api/health', '/api/metrics', '/api/public/track/{token}.gif'];

test.after(() => db.pool.end());

test('rate limit: every documented endpoint sits behind one', async () => {
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => { server.once('listening', () => resolve(undefined)); });
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const paths = [...Object.keys(spec.paths).map((p) => (p.startsWith('/api') ? p : `/api${p}`)), '/api/openapi.json', '/api/instance'];
    assert.ok(paths.length > 100, 'the specification lists the endpoints');
    const missing = [];
    for (const p of paths) {
      const res = await fetch(`http://127.0.0.1:${port}${p.replace(/\{\w+\}/g, '1')}`);
      await res.arrayBuffer();
      if (!res.headers.get('x-ratelimit-limit') && !WITHOUT_HEADER.includes(p)) missing.push(p);
    }
    assert.deepEqual(missing, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
