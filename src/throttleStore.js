'use strict';

/**
 * Database store for `LoginThrottle` (src/http.js): the memory in the process stays the fast path, every change is
 * additionally written to `login_throttle`. On start `restore()` loads running locks and counters back, and the login
 * check asks the table when needed (locks of other instances). Errors of the store never disturb the sign-in –
 * then only the memory applies, as before.
 */
const db = require('./db');

let warned = false;
function warn(err) {
  if (warned) return;
  warned = true;
  console.warn(JSON.stringify({ level: 'warn', msg: 'Login-Sperren: Datenbank-Ablage nicht verfügbar', error: err && err.message }));
}

const toDate = (ms) => (ms ? new Date(ms) : null);
const toMs = (d) => (d ? new Date(d).getTime() : 0);

module.exports = {
  /** @param {string} keyHash @param {{ count: number, lockedUntil: number, lastSeen: number }} e */
  async save(keyHash, e) {
    try {
      await db.run(
        `INSERT INTO login_throttle (key_hash, count, locked_until, last_seen) VALUES (?,?,?,?)
         ON CONFLICT (key_hash) DO UPDATE SET count=EXCLUDED.count,
           locked_until=GREATEST(login_throttle.locked_until, EXCLUDED.locked_until), last_seen=EXCLUDED.last_seen
         RETURNING key_hash`,
        keyHash,
        e.count,
        toDate(e.lockedUntil),
        toDate(e.lastSeen)
      );
    } catch (err) {
      warn(err);
    }
  },
  async remove(keyHash) {
    try {
      await db.run('DELETE FROM login_throttle WHERE key_hash=?', keyHash);
    } catch (err) {
      warn(err);
    }
  },
  /** Entry of a key (or null). */
  async get(keyHash) {
    try {
      const row = await db.get('SELECT count, locked_until, last_seen FROM login_throttle WHERE key_hash=?', keyHash);
      return row ? { count: Number(row.count) || 0, lockedUntil: toMs(row.locked_until), lastSeen: toMs(row.last_seen) } : null;
    } catch (err) {
      warn(err);
      return null;
    }
  },
  /** All entries that still matter (locked or younger than `sinceMs`); expired ones are deleted along the way. */
  async load(sinceMs, limit) {
    try {
      const since = new Date(sinceMs);
      await db.run('DELETE FROM login_throttle WHERE (locked_until IS NULL OR locked_until < now()) AND last_seen < ?', since);
      const rows = await db.all(
        `SELECT key_hash, count, locked_until, last_seen FROM login_throttle
         WHERE locked_until > now() OR last_seen >= ? ORDER BY last_seen DESC LIMIT ?`,
        since,
        limit
      );
      return rows.map((r) => ({ keyHash: r.key_hash, count: Number(r.count) || 0, lockedUntil: toMs(r.locked_until), lastSeen: toMs(r.last_seen) }));
    } catch (err) {
      warn(err);
      return [];
    }
  },
  /** Remove expired entries. */
  async prune(sinceMs) {
    try {
      await db.run('DELETE FROM login_throttle WHERE (locked_until IS NULL OR locked_until < now()) AND last_seen < ?', new Date(sinceMs));
    } catch (err) {
      warn(err);
    }
  },
};
