'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const offline = require('../src/offline');

test('offline: the switch recognises the usual notations', () => {
  for (const v of ['1', 'true', 'JA', ' on ']) assert.equal(offline.isOffline({ BELEGBAUM_OFFLINE: v }), true, v);
  for (const v of ['', '0', 'nein', undefined]) assert.equal(offline.isOffline({ BELEGBAUM_OFFLINE: v }), false, String(v));
});

test('offline: assertOnline throws 503 with a message', () => {
  assert.doesNotThrow(() => offline.assertOnline({}));
  assert.throws(() => offline.assertOnline({ BELEGBAUM_OFFLINE: '1' }), (/** @type {any} */ err) => err.status === 503 && err.message === offline.OFFLINE_MESSAGE);
});

test('offline: install blocks fetch only in offline mode', async () => {
  const original = globalThis.fetch;
  try {
    offline.install({});
    assert.equal(globalThis.fetch, original);
    offline.install({ BELEGBAUM_OFFLINE: '1' });
    assert.notEqual(globalThis.fetch, original);
    await assert.rejects(() => globalThis.fetch('https://example.org/'), (/** @type {any} */ err) => err.status === 503);
  } finally {
    globalThis.fetch = original;
  }
});

test('offline: netGuard refuses every target in offline mode', async () => {
  const netGuard = require('../src/netGuard');
  const before = process.env.BELEGBAUM_OFFLINE;
  process.env.BELEGBAUM_OFFLINE = '1';
  try {
    await assert.rejects(() => netGuard.resolvePublic('8.8.8.8'), (/** @type {any} */ err) => err.status === 503);
    const err = /** @type {any} */ (await new Promise((resolve) => netGuard.lookup('example.org', {}, (e) => resolve(e))));
    assert.equal(err.status, 503);
  } finally {
    if (before === undefined) delete process.env.BELEGBAUM_OFFLINE;
    else process.env.BELEGBAUM_OFFLINE = before;
  }
});

test('offline: the notice line is shortened and put on one line', () => {
  assert.equal(offline.notice({}), '');
  assert.equal(offline.notice({ BELEGBAUM_NOTICE: '  Beta-Testlauf\n· keine Transaktionen  ' }), 'Beta-Testlauf · keine Transaktionen');
  assert.equal(offline.notice({ BELEGBAUM_NOTICE: 'x'.repeat(300) }).length, 200);
});

test('offline: blocked text with a default', () => {
  assert.equal(offline.blockedText({}), offline.DEFAULT_BLOCKED);
  assert.equal(offline.blockedText({ BELEGBAUM_BLOCKED_TEXT: ' Beta:\n nicht möglich ' }), 'Beta: nicht möglich');
});

test('offline: a blocked request carries the marker for the pop-up', () => {
  assert.throws(() => offline.assertOnline({ BELEGBAUM_OFFLINE: '1' }), (/** @type {any} */ err) => err.offline === true);
});

test('feedback: target from BELEGBAUM_FEEDBACK', () => {
  const { target } = require('../src/feedback');
  assert.deepEqual(target({}), { mode: 'intern' });
  assert.deepEqual(target({ BELEGBAUM_FEEDBACK: 'off' }), { mode: 'aus' });
  assert.deepEqual(target({ BELEGBAUM_FEEDBACK: 'https://github.com/x/y/issues/new' }), { mode: 'link', url: 'https://github.com/x/y/issues/new' });
  assert.deepEqual(target({ BELEGBAUM_FEEDBACK: 'javascript:alert(1)' }), { mode: 'intern' });
});
