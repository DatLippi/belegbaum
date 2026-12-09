'use strict';

/**
 * Delta-Sync für die Mobile App (ADR-0011): `updated_since` an den Listen und Löschvermerke.
 *
 * Der Abgleich läuft zeitbasiert über `updated_at`. `serverNow()` liefert den Zeitpunkt VOR der Abfrage (die Datenbankuhr,
 * dieselbe, die `updated_at` schreibt): Was während der Abfrage geändert wird, kommt beim nächsten Abgleich. `now()` ist in
 * PostgreSQL der Transaktionsbeginn; eine länger laufende Transaktion kann ihre Zeilen daher mit einem älteren Zeitpunkt
 * freigeben, als ein anderer Abgleich schon gesehen hat. Die App fragt deshalb mit einem Sicherheitsabstand
 * (`SAFETY_SECONDS`) vor ihrem gemerkten Zeitpunkt nach; doppelt gelieferte Zeilen sind unschädlich (sie ersetzen sich).
 */
const db = require('./db');

/** Wie lange Löschvermerke aufbewahrt werden; ältere Abgleichstände muss die App komplett neu laden. */
const RETENTION_DAYS = 90;
/** Empfohlener Abstand, mit dem die App vor ihren gemerkten Zeitpunkt zurückgeht. */
const SAFETY_SECONDS = 60;

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

/** Aktueller Zeitpunkt der Datenbankuhr als ISO 8601 in UTC mit Mikrosekunden, z. B. `2026-10-07T09:00:00.123456Z`. */
async function serverNow() {
  const row = await db.get(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t`);
  return String(row.t);
}

/** Datum, optional Uhrzeit (bis Mikrosekunden) und optional Zone (`Z`, `+02`, `+02:00`, `+0200`). */
const ISO_TIMESTAMP = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])([T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,6})?)?)?([Zz]|[+-]([01]\d)(:?[0-5]\d)?)?$/;

/**
 * Liest `updated_since` aus der Query: ein ISO-8601-Zeitpunkt. Liefert `null` ohne Angabe, sonst den Zeitpunkt zum
 * Einsetzen als `?::timestamptz` (PostgreSQL prüft den Rest, z. B. den 31. Februar). Ungültiges ergibt 400.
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
 * Bedingung „seit `updated_since` geändert“ für eine Liste. Gibt `{ sql, params, serverTime }` zurück; ohne Angabe ist
 * `sql` leer und `serverTime` `null`. `column` ist die (qualifizierte) Spalte, z. B. `i.updated_at`.
 * @param {{ query?: Record<string, unknown> }} req
 * @param {string} column
 */
async function updatedSince(req, column) {
  const since = parseSince(req.query && req.query.updated_since);
  if (!since) return { sql: '', params: [], serverTime: null };
  const serverTime = await serverNow();
  return { sql: ` AND ${column} > ?::timestamptz`, params: [since], serverTime };
}

/** Antwortfeld `server_time` für Listen mit `updated_since` (sonst leer): der Stand für den nächsten Abgleich. */
function serverTimeField(since) {
  return since && since.serverTime ? { server_time: since.serverTime } : {};
}

/** Löschvermerke älter als die Aufbewahrungszeit entfernen (Scheduler). */
async function purgeTombstones() {
  const res = await db.run(`DELETE FROM sync_tombstones WHERE deleted_at < now() - (?::int * interval '1 day')`, RETENTION_DAYS);
  return res.changes;
}

/**
 * Vermerkt, dass der Bestand ohne Löschvermerke zurückgesetzt wurde (Backup-Restore, Seed-Reset): Zeilen können verschwunden
 * oder auf einen älteren Stand zurückgegangen sein. Apps mit einem Abgleichstand davor müssen alles neu laden.
 * @param {string} reason
 * @param {{ run: Function }} [executor] Datenbank oder Transaktion
 */
async function markReset(reason, executor = db) {
  await executor.run('INSERT INTO sync_resets (reason) VALUES (?)', reason);
}

module.exports = { markReset, RETENTION_DAYS, SAFETY_SECONDS, serverNow, parseSince, updatedSince, serverTimeField, purgeTombstones };
