'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePagination } = require('../src/pagination');

test('parsePagination: unlimited without limit (backwards compatible)', () => {
  const p = parsePagination({});
  assert.equal(p.paginated, false);
  assert.equal(p.limit, 0);
  assert.equal(p.offset, 0);
});

test('parsePagination: limit/offset are read', () => {
  const p = parsePagination({ limit: '25', offset: '50' });
  assert.deepEqual(p, { limit: 25, offset: 50, paginated: true });
});

test('parsePagination: invalid/negative values are limited', () => {
  assert.equal(parsePagination({ limit: '-5' }).paginated, false);
  assert.equal(parsePagination({ limit: 'abc' }).limit, 0);
  assert.equal(parsePagination({ limit: '9999' }).limit, 500);
  assert.equal(parsePagination({ limit: '10', offset: '-3' }).offset, 0);
});
