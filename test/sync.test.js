'use strict';

/**
 * Unit tests for delta sync and conflict check (ADR-0011): point-in-time parser, state from header/body, conflict
 * error.
 * `test/integration/http-sync.integration.test.js` checks the interplay with the database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSince, serverTimeField } = require('../src/sync');
const { expectedVersion, versionOf, versionClause, assertVersion, conflict, resolveStaleUpdate } = require('../src/concurrency');
const { createErrorHandler } = require('../src/errorHandler');

/** Checks that an error carries the HTTP status [code]. */
const withStatus = (/** @type {number} */ code) => (/** @type {any} */ e) => e.status === code;

/**
 * Dummy request with header and body.
 * @param {{ header?: string, body?: any }} [opts]
 */
const request = ({ header, body } = {}) => ({ get: (name) => (name.toLowerCase() === 'if-match' ? header : undefined), body });

test('parseSince: ISO points in time in the forms of JavaScript and PostgreSQL', () => {
  for (const value of [
    '2026-10-07',
    '2026-10-07T09:00:00Z',
    '2026-10-07T09:00:00.123456Z',
    '2026-10-07 09:00:00.123456+00', // this is how PostgreSQL delivers `timestamptz`
    '2026-10-07 09:00:00+02',
    '2026-10-07T09:00+0200',
    '2026-10-07 09:00:00.5+05:30',
  ]) {
    assert.equal(parseSince(value), value, value);
  }
});

test('parseSince: empty means "not given", invalid values and injection attempts give 400', () => {
  assert.equal(parseSince(undefined), null);
  assert.equal(parseSince(''), null);
  for (const value of ['abc', '2026-13-01', '2026-10-32', '2026-10-07T25:00:00Z', '2026-10-07; DROP TABLE clients', '2026-10-07 09:00:00 00', "2026-10-07'--", 'x'.repeat(100)]) {
    assert.throws(() => parseSince(value), withStatus(400), value);
  }
});

test('serverTimeField: only with updated_since', () => {
  assert.deepEqual(serverTimeField({ serverTime: '2026-10-07T09:00:00.000001Z' }), { server_time: '2026-10-07T09:00:00.000001Z' });
  assert.deepEqual(serverTimeField({ serverTime: null }), {});
  assert.deepEqual(serverTimeField(undefined), {});
});

test('expectedVersion: If-Match with and without quotation marks, weak tag, body field, no state', () => {
  const v = '2026-10-07 09:00:00.123456+00';
  assert.equal(expectedVersion(request({ header: `"${v}"` })), v);
  assert.equal(expectedVersion(request({ header: v })), v);
  assert.equal(expectedVersion(request({ header: `W/"${v}"` })), v);
  assert.equal(expectedVersion(request({ body: { expected_updated_at: v } })), v);
  assert.equal(expectedVersion(request({ header: `"${v}"`, body: { expected_updated_at: '2000-01-01' } })), v, 'the header takes precedence');
  assert.equal(expectedVersion(request()), null);
  assert.equal(expectedVersion(request({ body: {} })), null);
  assert.equal(expectedVersion(request({ header: '*' })), null, '"*" means: any state');
  assert.equal(expectedVersion(request({ header: '' })), null);
});

test('expectedVersion: invalid values give 400, none of it reaches SQL', () => {
  for (const header of ['x', "2026-10-07'; DROP TABLE x;--", 'a'.repeat(100), '"; --"']) {
    assert.throws(() => expectedVersion(request({ header })), withStatus(400), header);
  }
  assert.throws(() => expectedVersion(request({ body: { expected_updated_at: 42 } })), withStatus(400));
  assert.throws(() => expectedVersion(request({ body: { expected_updated_at: { $ne: 1 } } })), withStatus(400));
});

test('versionClause: empty without a state, a comparison as a parameter with one', () => {
  assert.deepEqual(versionClause(request()), { sql: '', params: [] });
  const clause = versionClause(request({ header: '"2026-10-07 09:00:00+00"' }), 'e.updated_at');
  assert.equal(clause.sql, ' AND e.updated_at::text = ?');
  assert.deepEqual(clause.params, ['2026-10-07 09:00:00+00']);
});

test('assertVersion: same state ok, another state throws 409 with the current record', () => {
  const row = { id: 7, updated_at: '2026-10-07 09:00:00.5+00' };
  assert.doesNotThrow(() => assertVersion(request({ header: '"2026-10-07 09:00:00.5+00"' }), row));
  assert.doesNotThrow(() => assertVersion(request(), row), 'ohne Angabe: letzter Schreiber gewinnt');
  assert.throws(
    () => assertVersion(request({ header: '"2026-10-07 08:00:00+00"' }), row),
    (/** @type {any} */ e) => e.status === 409 && e.details.code === 'conflict' && e.details.current === row
  );
  assert.equal(versionOf(row), '2026-10-07 09:00:00.5+00');
});

test('resolveStaleUpdate: a missing record is 404, an existing one 409', async () => {
  await assert.rejects(resolveStaleUpdate(async () => null, 'Client not found'), (/** @type {any} */ e) => e.status === 404 && e.message === 'Client not found');
  await assert.rejects(resolveStaleUpdate(async () => ({ id: 1 }), 'x'), (/** @type {any} */ e) => e.status === 409 && e.details.current.id === 1);
});

test('the error handler returns `code` and `current` on 409, never extra fields with other errors', () => {
  const handler = createErrorHandler();
  const respond = (err) => {
    let sent;
    const res = { headersSent: false, status: (code) => ({ json: (body) => (sent = { code, body }) }) };
    handler(err, { id: 'r1' }, res, () => {});
    return sent;
  };
  const stale = respond(conflict({ id: 3, name: 'Aktuell' }));
  assert.equal(stale.code, 409);
  assert.deepEqual(stale.body, { error: 'The record has been changed in the meantime.', code: 'conflict', current: { id: 3, name: 'Aktuell' } });

  // `details` on another status (e.g. 400) are not delivered
  const other = respond(Object.assign(new Error('Ungültig'), { status: 400, details: { code: 'conflict', current: { geheim: true } } }));
  assert.deepEqual(other.body, { error: 'Ungültig' });
  // and for 409 only with the code "conflict"
  const foreign = respond(Object.assign(new Error('Doppelt'), { status: 409, details: { code: 'anderes', current: { geheim: true } } }));
  assert.deepEqual(foreign.body, { error: 'Doppelt' });
});
