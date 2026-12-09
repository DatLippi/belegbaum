'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const archive = require('../src/archive');

test('canonical: Objektschlüssel werden rekursiv sortiert', () => {
  assert.equal(archive.canonical({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(archive.canonical({ z: { y: 1, x: 2 }, a: [3, 2, 1] }), '{"a":[3,2,1],"z":{"x":2,"y":1}}');
  assert.equal(archive.canonical(null), 'null');
  assert.equal(archive.canonical(undefined), 'null');
  assert.equal(archive.canonical('x'), '"x"');
});

test('sha256: bekannter Testvektor', () => {
  assert.equal(archive.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('hashPayload: stabil unabhängig von der Schlüsselreihenfolge', () => {
  assert.equal(archive.hashPayload({ a: 1, b: 2 }), archive.hashPayload({ b: 2, a: 1 }));
  assert.notEqual(archive.hashPayload({ a: 1 }), archive.hashPayload({ a: 2 }));
});

test('Verifikationsfunktionen sind vorhanden', () => {
  assert.equal(typeof archive.verifyChain, 'function');
  assert.equal(typeof archive.verifyArchive, 'function');
  assert.equal(typeof archive.appendAuditEntry, 'function');
  assert.equal(typeof archive.archiveDocument, 'function');
});
