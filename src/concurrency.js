'use strict';

/**
 * Konfliktprüfung für schreibende Anfragen (ADR-0011): Eine App, die offline gearbeitet hat, schickt mit, welchen Stand
 * sie geändert hat. Hat sich der Datensatz inzwischen geändert, lehnt der Server mit 409 ab und liefert den aktuellen Stand
 * mit (`current`), statt still zu überschreiben.
 *
 * Der Stand ist `updated_at` genau so, wie die API ihn ausliefert (Text, unverändert zurückschicken). Er kommt als
 * `If-Match`-Header (mit oder ohne Anführungszeichen) oder als `expected_updated_at` im Körper. Ohne Angabe gilt wie bisher
 * „letzter Schreiber gewinnt“; Browser und Skripte bleiben also unberührt.
 *
 * `updated_at` setzt ein Datenbank-Trigger bei jedem Update (Migration 0039): Auch Änderungen, die die Routen nicht selbst
 * vermerken (Zahlung, Statuswechsel), ändern den Stand.
 */
const MAX_VERSION_LENGTH = 64;

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Der erwartete Stand aus der Anfrage oder `null`.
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

/** Der Stand einer Zeile so, wie die API ihn ausliefert. */
const versionOf = (row) => String(row.updated_at);

/** Der Konfliktfehler: 409 mit dem aktuellen Stand des Datensatzes. */
function conflict(current) {
  return Object.assign(new Error('Der Datensatz wurde inzwischen geändert.'), { status: 409, details: { code: 'conflict', current } });
}

/**
 * Zusatzbedingung für ein einzelnes `UPDATE … WHERE id=? …`: nur zu aktualisieren, wenn der Stand noch stimmt. Zusammen mit
 * [resolveStaleUpdate] atomar, ohne Sperre. Ohne erwarteten Stand ist `sql` leer.
 * @param {*} req
 * @param {string} [column]
 */
function versionClause(req, column = 'updated_at') {
  const version = expectedVersion(req);
  return version ? { sql: ` AND ${column}::text = ?`, params: [version] } : { sql: '', params: [] };
}

/**
 * Nach einem `UPDATE`, das wegen [versionClause] keine Zeile getroffen hat: 404, wenn es den Datensatz nicht gibt, sonst 409
 * mit dem aktuellen Stand. `load` liefert den Datensatz in der Form der API (oder `null`).
 */
async function resolveStaleUpdate(load, notFoundMessage) {
  const row = await load();
  if (!row) throw Object.assign(new Error(notFoundMessage), { status: 404 });
  throw conflict(row);
}

/**
 * Prüft den Stand an einer Zeile, die der Aufrufer schon unter Sperre gelesen hat (`SELECT … FOR UPDATE`).
 * @param {*} req
 * @param {{ updated_at: unknown }} row
 * @param {() => any} [present] liefert den Datensatz in der Form der API für `current` (Standard: die Zeile)
 */
function assertVersion(req, row, present = () => row) {
  const version = expectedVersion(req);
  if (version && versionOf(row) !== version) throw conflict(present());
}

module.exports = { expectedVersion, versionOf, conflict, versionClause, resolveStaleUpdate, assertVersion };
