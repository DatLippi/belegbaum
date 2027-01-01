'use strict';

/** The demo mode is off by default, and then none of its ways exists (src/demoMode.js). Needs no database. */
const test = require('node:test');
const assert = require('node:assert/strict');

delete process.env.BELEGBAUM_DEMO_MODE;
process.env.BELEGBAUM_SCHEDULER = '0';
process.env.PGHOST = '127.0.0.1';
process.env.PGPORT = '1';

const db = require('../src/db');
const demoMode = require('../src/demoMode');
const { app } = require('../src/server');

test.after(() => db.pool.end());

test('the switch is off by default and only on for a clear yes', () => {
  for (const v of [undefined, '', '0', 'false', 'off', 'no', 'maybe']) assert.equal(demoMode.enabled({ BELEGBAUM_DEMO_MODE: v }), false, String(v));
  for (const v of ['1', 'true', ' ON ']) assert.equal(demoMode.enabled({ BELEGBAUM_DEMO_MODE: v }), true, v);
});

test('without the switch: no entrance, no session, nothing created', async () => {
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => { server.once('listening', () => resolve(undefined)); });
    const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    for (const path of ['/', '/demo', '/demo?to=dashboard']) {
      const res = await fetch(base + path, { redirect: 'manual' });
      assert.equal(res.status, 200, path); // the interface, which then shows the sign-in
      assert.equal(res.headers.get('set-cookie'), null, path);
      assert.equal(res.headers.get('x-robots-tag'), null, path);
      await res.arrayBuffer();
    }
    const res = await fetch(`${base}/api/demo/preferences`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
    await demoMode.prepare(); // would fail without a database
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
