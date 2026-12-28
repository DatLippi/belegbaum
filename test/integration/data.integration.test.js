'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const { db, init } = require('../helpers/testDb');
const { nextNumber, calculateTotals } = require('../../src/utils');

test.before(async () => {
  if (enabled) await init();
});

// Close the pool, otherwise the process waits 30 s for the idle timeout of the connections.
test.after(async () => {
  if (enabled) await db.pool.end();
});

test('schema_migrations contains the baseline and the index migration', { skip: !enabled }, async () => {
  const rows = await db.all('SELECT id FROM schema_migrations ORDER BY id');
  const ids = rows.map((r) => r.id);
  assert.ok(ids.includes('0001_baseline'));
  assert.ok(ids.includes('0002_performance_indexes'));
});

test('the indexes from migration 0002 exist', { skip: !enabled }, async () => {
  const rows = await db.all("SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_invoices_company_date','idx_payments_company_date')");
  assert.equal(rows.length, 2);
});

test('nextNumber: consecutive, unique numbers', { skip: !enabled }, async () => {
  const u = await db.run('INSERT INTO users (email, password_hash) VALUES (?,?)', `n${Date.now()}@x.de`, 'x');
  const c = await db.run('INSERT INTO companies (user_id, name) VALUES (?,?)', u.lastInsertRowid, 'Nummern GmbH');
  const company = await db.get('SELECT * FROM companies WHERE id=?', c.lastInsertRowid);
  const n1 = await nextNumber(company, 'invoice');
  const n2 = await nextNumber(company, 'invoice');
  assert.notEqual(n1, n2);
  assert.ok(n1.startsWith('RE-'));
  assert.ok(n2.endsWith('0002') || Number(n2.slice(-4)) === Number(n1.slice(-4)) + 1);
});

test('calculateTotals is deterministic (independent of the database, here to be safe)', () => {
  const a = calculateTotals([{ quantity: 3, unit_price: 19.99, tax_rate: 7 }], 5, false);
  const b = calculateTotals([{ quantity: 3, unit_price: 19.99, tax_rate: 7 }], 5, false);
  assert.deepEqual(a, b);
});
