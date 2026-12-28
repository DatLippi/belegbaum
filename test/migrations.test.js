'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMigrations } = require('../src/migrations');

test('loadMigrations: baseline first, then the numbered migrations', () => {
  const list = loadMigrations('SELECT 1');
  assert.ok(list.length >= 2);
  assert.equal(list[0].id, '0001_baseline');
  assert.equal(typeof list[0].up, 'function');
  assert.equal(list[1].id, '0002_performance_indexes');
});

test('loadMigrations: every migration has id and up', () => {
  for (const m of loadMigrations('SELECT 1')) {
    assert.ok(m.id, 'id is missing');
    assert.equal(typeof m.up, 'function', `${m.id}: up is missing`);
  }
});

test('loadMigrations: the ids are unique and in ascending order', () => {
  const ids = loadMigrations('SELECT 1').map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids');
  const sorted = [...ids].sort();
  assert.deepEqual(ids, sorted, 'not sorted');
});
