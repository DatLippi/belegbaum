'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { withoutClientRecord } = require('../src/redact');

const client = { id: 7, name: 'Muster GmbH', city: 'Berlin', notes: 'internal', custom: { a: 1 } };
const reduced = { id: 7, name: 'Muster GmbH', city: 'Berlin' };

test('withoutClientRecord: the client of a document, a list, a conflict and an archive version is reduced', () => {
  assert.deepEqual(withoutClientRecord({ data: { id: 1, client }, extra: 2 }), { data: { id: 1, client: reduced }, extra: 2 });
  assert.deepEqual(withoutClientRecord({ data: [{ client }, 5, null] }), { data: [{ client: reduced }, 5, null] });
  assert.deepEqual(withoutClientRecord({ code: 'conflict', current: { client } }), { code: 'conflict', current: { client: reduced } });
  assert.deepEqual(withoutClientRecord({ data: { content: { client } } }), { data: { content: { client: reduced } } });
});

test('withoutClientRecord: other answers stay as they are, and the record itself is not changed', () => {
  for (const body of [null, undefined, 'text', 5, [1, 2], { error: 'x' }, { data: 'text' }, { data: null }, { data: { client: null } }, { data: { client: 'name' } }]) {
    assert.deepEqual(withoutClientRecord(body), body);
  }
  const doc = { data: { client } };
  withoutClientRecord(doc);
  assert.equal(doc.data.client.notes, 'internal');
});
