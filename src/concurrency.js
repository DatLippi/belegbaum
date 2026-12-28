'use strict';

/**
 * Conflict check for writing requests (ADR-0011): an app that worked offline sends along which state it changed. If the
 * record has changed in the meantime, the server refuses with 409 and includes the current state (`current`) instead of
 * silently overwriting.
 *
 * The state is `updated_at` exactly as the API delivers it (text, send it back unchanged). It comes as the `If-Match`
 * header (with or without quotation marks) or as `expected_updated_at` in the body. Without it, "last writer wins"
 * applies as before; browsers and scripts therefore stay unaffected.
 *
 * A database trigger sets `updated_at` on every update (migration 0039): changes that the routes do not note themselves
 * (payment, status change) change the state too.
 */
const MAX_VERSION_LENGTH = 64;

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * The expected state from the request or `null`.
 * @param {{ get?: (name: string) => string | undefined, body?: any }} req
 */
function expectedVersion(req) {
  let raw = typeof req.get === 'function' ? req.get('if-match') : undefined;
  if (raw === undefined || raw === '') raw = req.body && typeof req.body === 'object' ? req.body.expected_updated_at : undefined;
  if (raw === undefined || raw === null || raw === '' || raw === '*') return null;
  if (typeof raw !== 'string') throw badInput('expected_updated_at muss ein Text sein.');
  const value = raw.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
  if (!value || value.length > MAX_VERSION_LENGTH || !/^[0-9T:. +\-Zz]+$/.test(value)) throw badInput('Ungültiger Stand (If-Match bzw. expected_updated_at).');
  return value;
}

/** The state of a row as the API delivers it. */
const versionOf = (row) => String(row.updated_at);

/** The conflict error: 409 with the current state of the record. */
function conflict(current) {
  return Object.assign(new Error('Der Datensatz wurde inzwischen geändert.'), { status: 409, details: { code: 'conflict', current } });
}

/**
 * Extra condition for a single `UPDATE … WHERE id=? …`: update only if the state still matches. Atomic together with
 * [resolveStaleUpdate], without a lock. Without an expected state `sql` is empty.
 * @param {*} req
 * @param {string} [column]
 */
function versionClause(req, column = 'updated_at') {
  const version = expectedVersion(req);
  return version ? { sql: ` AND ${column}::text = ?`, params: [version] } : { sql: '', params: [] };
}

/**
 * After an `UPDATE` that hit no row because of [versionClause]: 404 if the record does not exist, otherwise 409
 * with the current state. `load` returns the record in the form of the API (or `null`).
 */
async function resolveStaleUpdate(load, notFoundMessage) {
  const row = await load();
  if (!row) throw Object.assign(new Error(notFoundMessage), { status: 404 });
  throw conflict(row);
}

/**
 * Checks the state on a row that the caller has already read under a lock (`SELECT … FOR UPDATE`).
 * @param {*} req
 * @param {{ updated_at: unknown }} row
 * @param {() => any} [present] returns the record in the form of the API for `current` (default: the row)
 */
function assertVersion(req, row, present = () => row) {
  const version = expectedVersion(req);
  if (version && versionOf(row) !== version) throw conflict(present());
}

module.exports = { expectedVersion, versionOf, conflict, versionClause, resolveStaleUpdate, assertVersion };
