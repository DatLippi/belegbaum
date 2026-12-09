'use strict';

/**
 * Unit-Tests für Delta-Sync und Konfliktprüfung (ADR-0011): Zeitpunkt-Parser, Stand aus Header/Körper, Konfliktfehler.
 * Das Zusammenspiel mit der Datenbank prüft `test/integration/http-sync.integration.test.js`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSince, serverTimeField } = require('../src/sync');
const { expectedVersion, versionOf, versionClause, assertVersion, conflict, resolveStaleUpdate } = require('../src/concurrency');
const { createErrorHandler } = require('../src/errorHandler');

/** Prüft, dass ein Fehler den HTTP-Status [code] trägt. */
const withStatus = (/** @type {number} */ code) => (/** @type {any} */ e) => e.status === code;

/**
 * Anfrage-Attrappe mit Header und Körper.
 * @param {{ header?: string, body?: any }} [opts]
 */
const request = ({ header, body } = {}) => ({ get: (name) => (name.toLowerCase() === 'if-match' ? header : undefined), body });

test('parseSince: ISO-Zeitpunkte in den Formen von JavaScript und PostgreSQL', () => {
  for (const value of [
    '2026-10-07',
    '2026-10-07T09:00:00Z',
    '2026-10-07T09:00:00.123456Z',
    '2026-10-07 09:00:00.123456+00', // so liefert PostgreSQL `timestamptz` aus
    '2026-10-07 09:00:00+02',
    '2026-10-07T09:00+0200',
    '2026-10-07 09:00:00.5+05:30',
  ]) {
    assert.equal(parseSince(value), value, value);
  }
});

test('parseSince: leer ist „nicht angegeben“, Ungültiges und Einschleusungsversuche ergeben 400', () => {
  assert.equal(parseSince(undefined), null);
  assert.equal(parseSince(''), null);
  for (const value of ['abc', '2026-13-01', '2026-10-32', '2026-10-07T25:00:00Z', '2026-10-07; DROP TABLE clients', '2026-10-07 09:00:00 00', "2026-10-07'--", 'x'.repeat(100)]) {
    assert.throws(() => parseSince(value), withStatus(400), value);
  }
});

test('serverTimeField: nur mit updated_since', () => {
  assert.deepEqual(serverTimeField({ serverTime: '2026-10-07T09:00:00.000001Z' }), { server_time: '2026-10-07T09:00:00.000001Z' });
  assert.deepEqual(serverTimeField({ serverTime: null }), {});
  assert.deepEqual(serverTimeField(undefined), {});
});

test('expectedVersion: If-Match mit und ohne Anführungszeichen, schwaches Etikett, Körperfeld, kein Stand', () => {
  const v = '2026-10-07 09:00:00.123456+00';
  assert.equal(expectedVersion(request({ header: `"${v}"` })), v);
  assert.equal(expectedVersion(request({ header: v })), v);
  assert.equal(expectedVersion(request({ header: `W/"${v}"` })), v);
  assert.equal(expectedVersion(request({ body: { expected_updated_at: v } })), v);
  assert.equal(expectedVersion(request({ header: `"${v}"`, body: { expected_updated_at: '2000-01-01' } })), v, 'Der Header geht vor');
  assert.equal(expectedVersion(request()), null);
  assert.equal(expectedVersion(request({ body: {} })), null);
  assert.equal(expectedVersion(request({ header: '*' })), null, '„*“ heißt: jeder Stand');
  assert.equal(expectedVersion(request({ header: '' })), null);
});

test('expectedVersion: Ungültiges ergibt 400, nichts davon gelangt in SQL', () => {
  for (const header of ['x', "2026-10-07'; DROP TABLE x;--", 'a'.repeat(100), '"; --"']) {
    assert.throws(() => expectedVersion(request({ header })), withStatus(400), header);
  }
  assert.throws(() => expectedVersion(request({ body: { expected_updated_at: 42 } })), withStatus(400));
  assert.throws(() => expectedVersion(request({ body: { expected_updated_at: { $ne: 1 } } })), withStatus(400));
});

test('versionClause: ohne Stand leer, mit Stand ein Vergleich als Parameter', () => {
  assert.deepEqual(versionClause(request()), { sql: '', params: [] });
  const clause = versionClause(request({ header: '"2026-10-07 09:00:00+00"' }), 'e.updated_at');
  assert.equal(clause.sql, ' AND e.updated_at::text = ?');
  assert.deepEqual(clause.params, ['2026-10-07 09:00:00+00']);
});

test('assertVersion: gleicher Stand ok, anderer Stand wirft 409 mit dem aktuellen Datensatz', () => {
  const row = { id: 7, updated_at: '2026-10-07 09:00:00.5+00' };
  assert.doesNotThrow(() => assertVersion(request({ header: '"2026-10-07 09:00:00.5+00"' }), row));
  assert.doesNotThrow(() => assertVersion(request(), row), 'ohne Angabe: letzter Schreiber gewinnt');
  assert.throws(
    () => assertVersion(request({ header: '"2026-10-07 08:00:00+00"' }), row),
    (/** @type {any} */ e) => e.status === 409 && e.details.code === 'conflict' && e.details.current === row
  );
  assert.equal(versionOf(row), '2026-10-07 09:00:00.5+00');
});

test('resolveStaleUpdate: fehlender Datensatz ist 404, vorhandener 409', async () => {
  await assert.rejects(resolveStaleUpdate(async () => null, 'Kunde nicht gefunden'), (/** @type {any} */ e) => e.status === 404 && e.message === 'Kunde nicht gefunden');
  await assert.rejects(resolveStaleUpdate(async () => ({ id: 1 }), 'x'), (/** @type {any} */ e) => e.status === 409 && e.details.current.id === 1);
});

test('Fehlerhandler liefert bei 409 `code` und `current`, bei anderen Fehlern nie Zusatzfelder', () => {
  const handler = createErrorHandler();
  const respond = (err) => {
    let sent;
    const res = { headersSent: false, status: (code) => ({ json: (body) => (sent = { code, body }) }) };
    handler(err, { id: 'r1' }, res, () => {});
    return sent;
  };
  const stale = respond(conflict({ id: 3, name: 'Aktuell' }));
  assert.equal(stale.code, 409);
  assert.deepEqual(stale.body, { error: 'Der Datensatz wurde inzwischen geändert.', code: 'conflict', current: { id: 3, name: 'Aktuell' } });

  // `details` an einem anderen Status (z. B. 400) wird nicht ausgeliefert
  const other = respond(Object.assign(new Error('Ungültig'), { status: 400, details: { code: 'conflict', current: { geheim: true } } }));
  assert.deepEqual(other.body, { error: 'Ungültig' });
  // und bei 409 nur mit dem Code „conflict“
  const foreign = respond(Object.assign(new Error('Doppelt'), { status: 409, details: { code: 'anderes', current: { geheim: true } } }));
  assert.deepEqual(foreign.body, { error: 'Doppelt' });
});
