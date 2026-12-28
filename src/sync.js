'use strict';

/**
 * Delta sync for the mobile app (ADR-0011): `updated_since` on the lists, and deletion notes.
 *
 * The sync is time-based via `updated_at`. `serverNow()` returns the point in time BEFORE the query (the database
 * clock,
 * the same one that writes `updated_at`): whatever changes during the query comes with the next sync. In PostgreSQL
 * `now()`
 * is the start of the transaction; a longer transaction can therefore release its rows with an older point in time than
 * another sync has already seen. That is why the app asks with a safety margin (`SAFETY_SECONDS`) before its remembered
 * point in time; rows delivered twice do no harm (they replace each other).
 */
const db = require('./db');

/** How long deletion notes are kept; with older sync states the app must load everything again. */
const RETENTION_DAYS = 90;
/** Recommended margin by which the app goes back before its remembered point in time. */
const SAFETY_SECONDS = 60;

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

/** Current time of the database clock as ISO 8601 in UTC with microseconds, e.g. `2026-10-07T09:00:00.123456Z`. */
async function serverNow() {
  const row = await db.get(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t`);
  return String(row.t);
}

/** Date, optionally time (up to microseconds) and optionally zone (`Z`, `+02`, `+02:00`, `+0200`). */
const ISO_TIMESTAMP = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])([T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,6})?)?)?([Zz]|[+-]([01]\d)(:?[0-5]\d)?)?$/;

/**
 * Reads `updated_since` from the query: an ISO 8601 point in time. Returns `null` if not given, otherwise the point in
 * time for use as `?::timestamptz` (PostgreSQL checks the rest, e.g. 31 February). Invalid input yields 400.
 */
function parseSince(value) {
  if (value === undefined || value === '') return null;
  const text = String(value);
  if (text.length > 40 || !ISO_TIMESTAMP.test(text)) {
    throw badInput('Ungültiger Zeitpunkt (erwartet ISO 8601, z. B. 2026-10-07T09:00:00Z).');
  }
  return text;
}

/**
 * Condition "changed since `updated_since`" for a list. Returns `{ sql, params, serverTime }`; if not given,
 * `sql` is empty and `serverTime` is `null`. `column` is the (qualified) column, e.g. `i.updated_at`.
 * @param {{ query?: Record<string, unknown> }} req
 * @param {string} column
 */
async function updatedSince(req, column) {
  const since = parseSince(req.query && req.query.updated_since);
  if (!since) return { sql: '', params: [], serverTime: null };
  const serverTime = await serverNow();
  return { sql: ` AND ${column} > ?::timestamptz`, params: [since], serverTime };
}

/** Response field `server_time` for lists with `updated_since` (otherwise empty): the state for the next sync. */
function serverTimeField(since) {
  return since && since.serverTime ? { server_time: since.serverTime } : {};
}

/** Remove deletion notes older than the retention period (scheduler). */
async function purgeTombstones() {
  const res = await db.run(`DELETE FROM sync_tombstones WHERE deleted_at < now() - (?::int * interval '1 day')`, RETENTION_DAYS);
  return res.changes;
}

/**
 * Records that the data was reset without deletion notes (backup restore, seed reset): rows may have disappeared
 * or gone back to an older state. Apps with a sync state from before must load everything again.
 * @param {string} reason
 * @param {{ run: Function }} [executor] database or transaction
 */
async function markReset(reason, executor = db) {
  await executor.run('INSERT INTO sync_resets (reason) VALUES (?)', reason);
}

module.exports = { markReset, RETENTION_DAYS, SAFETY_SECONDS, serverNow, parseSince, updatedSince, serverTimeField, purgeTombstones };
