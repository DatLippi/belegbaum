'use strict';

/**
 * `node src/seed.js --force` empties the database including the hash chain and the WORM archive. That may only hit a
 * pure demo database: if it contains another account or a foreign company, or NODE_ENV=production is set, the seed
 * aborts and leaves everything in place (src/seed.js, forceResetRefusal). In production the seed does not create a demo
 * account in an empty database either (productionRefusal): its password is publicly known.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const SEED = path.join(__dirname, '..', '..', 'src', 'seed.js');

let tdb;

/** Seed as a process of its own against the test database of this run. */
function seed(args = [], env = {}) {
  return spawnSync(process.execPath, [SEED, ...args], {
    env: { ...process.env, ...env, PGDATABASE: process.env.PGDATABASE },
    encoding: 'utf8',
    timeout: 120000,
  });
}

test.before(async () => {
  if (!enabled) return;
  tdb = require('../helpers/testDb');
  await tdb.init();
  await tdb.reset();
});

test.after(async () => {
  if (enabled) await tdb.reset();
});

const count = async (sql) => Number((await tdb.db.get(sql)).n);

test('seed --force setzt eine reine Demo-Datenbank zurück', opts, async () => {
  assert.equal(seed().status, 0);
  assert.equal(seed(['--force']).status, 0);
  assert.equal(await count('SELECT count(*) AS n FROM users'), 1);
});

test('seed --force lässt eine Datenbank mit weiterem Konto samt Kette unberührt', opts, async () => {
  const fremd = await tdb.db.run("INSERT INTO users (email, password_hash, name) VALUES ('kunde@example.org','x','Kunde')");
  await tdb.db.run('INSERT INTO companies (user_id, name, currency) VALUES (?,?,?)', fremd.lastInsertRowid, 'Echte GmbH', 'EUR');
  const vorher = { users: await count('SELECT count(*) AS n FROM users'), kette: await count('SELECT count(*) AS n FROM audit_chain') };
  const r = seed(['--force']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /reine Demo-Datenbank/);
  assert.equal(await count('SELECT count(*) AS n FROM users'), vorher.users);
  assert.equal(await count('SELECT count(*) AS n FROM audit_chain'), vorher.kette);
  assert.equal(await count("SELECT count(*) AS n FROM companies WHERE name='Echte GmbH'"), 1);
});

test('seed legt in Produktion auf einer leeren Datenbank kein Demo-Konto an', opts, async () => {
  await tdb.reset();
  const r = seed([], { NODE_ENV: 'production', BELEGBAUM_SECRET: 'x'.repeat(64) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Produktion/);
  assert.equal(await count('SELECT count(*) AS n FROM users'), 0);
});

test('seed --force verweigert in Produktion auch bei reiner Demo', opts, async () => {
  await tdb.reset();
  assert.equal(seed().status, 0);
  const r = seed(['--force'], { NODE_ENV: 'production', BELEGBAUM_SECRET: 'x'.repeat(64) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Produktion/);
  assert.equal(await count('SELECT count(*) AS n FROM users'), 1);
});
