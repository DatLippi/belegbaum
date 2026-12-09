'use strict';

/**
 * App-Sitzungen für die Mobile App (ADR-0010): kurzlebiges Zugriffs-JWT (15 min, mit `sid`) plus rotierendes
 * Refresh-Token je Gerät. Gespeichert wird nur der SHA-256 des Refresh-Tokens. Jede Erneuerung ersetzt das Token;
 * wird ein bereits ersetztes Token erneut vorgelegt, gilt es als abgegriffen und die ganze Sitzung wird gesperrt.
 * Widerruf wie beim Login-JWT über `users.token_version` (Passwort-/E-Mail-Wechsel, 2FA, „überall abmelden“).
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('./db');

const ACCESS_TTL_SECONDS = 15 * 60;
/** Ohne Nutzung läuft die Sitzung nach 30 Tagen ab, spätestens 180 Tage nach der Anmeldung. */
const IDLE_DAYS = 30;
const MAX_AGE_DAYS = 180;
const DEVICE_NAME_MAX = 100;
const REFRESH_PREFIX = 'blr_';

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const newRefreshToken = () => REFRESH_PREFIX + crypto.randomBytes(32).toString('base64url');

function unauthorized(message) {
  return Object.assign(new Error(message), { status: 401 });
}

/** @param {{ id: number, email: string, token_version?: number }} user @param {number} sessionId */
function signAccessToken(user, sessionId) {
  const { JWT_SECRET } = require('./auth');
  return jwt.sign({ uid: user.id, email: user.email, tv: Number(user.token_version) || 0, sid: sessionId }, JWT_SECRET, {
    expiresIn: ACCESS_TTL_SECONDS,
    jwtid: require('./sessions').newJti(),
  });
}

/** Antwort für Login und Erneuerung (ohne Benutzerdaten). */
function tokenPair(user, sessionId, refreshToken) {
  return { access_token: signAccessToken(user, sessionId), refresh_token: refreshToken, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS };
}

/**
 * Neue Sitzung nach erfolgreicher Anmeldung (Passwort und ggf. 2FA sind geprüft).
 * @param {{ id: number, email: string, token_version?: number }} user
 * @param {unknown} deviceName
 */
async function createSession(user, deviceName) {
  const name = String(deviceName || '').trim().slice(0, DEVICE_NAME_MAX);
  const refreshToken = newRefreshToken();
  await db.run(`DELETE FROM app_sessions WHERE expires_at < now() - interval '${IDLE_DAYS} days'`);
  const row = await db.get(
    `INSERT INTO app_sessions (user_id, device_name, refresh_hash, token_version, expires_at)
     VALUES (?, ?, ?, ?, now() + interval '${IDLE_DAYS} days') RETURNING id`,
    user.id,
    name,
    sha256(refreshToken),
    Number(user.token_version) || 0
  );
  return tokenPair(user, row.id, refreshToken);
}

/**
 * Refresh-Token einlösen: liefert ein neues Paar oder wirft 401. Die Rotation ist ein einziges UPDATE – bei
 * gleichzeitigen Anfragen mit demselben Token gewinnt genau eine, die andere gilt als Wiederverwendung.
 * @param {unknown} token
 */
async function refreshSession(token) {
  const presented = String(token || '');
  if (!presented.startsWith(REFRESH_PREFIX)) throw unauthorized('Sitzung abgelaufen');
  const hash = sha256(presented);
  const next = newRefreshToken();
  const row = await db.get(
    `UPDATE app_sessions SET prev_hash=refresh_hash, refresh_hash=?, last_used_at=now(), expires_at=now() + interval '${IDLE_DAYS} days'
     WHERE refresh_hash=? AND revoked_at IS NULL AND expires_at > now() AND created_at > now() - interval '${MAX_AGE_DAYS} days'
     RETURNING id, user_id, token_version`,
    sha256(next),
    hash
  );
  if (!row) {
    // Bereits ersetztes Token (auch aus älteren Rotationen): abgegriffen oder doppelt eingelöst → Sitzung sperren
    await db.run(
      `UPDATE app_sessions SET revoked_at=now()
       WHERE revoked_at IS NULL AND (prev_hash=? OR id IN (SELECT session_id FROM app_session_used_hashes WHERE hash=?))`,
      hash,
      hash
    );
    throw unauthorized('Sitzung abgelaufen');
  }
  await db.run('INSERT INTO app_session_used_hashes (hash, session_id) VALUES (?, ?) ON CONFLICT (hash) DO NOTHING RETURNING session_id', hash, row.id);
  const user = await db.get('SELECT id, email, name, token_version FROM users WHERE id=?', row.user_id);
  if (!user || (Number(user.token_version) || 0) !== (Number(row.token_version) || 0)) {
    await db.run('UPDATE app_sessions SET revoked_at=now() WHERE id=?', row.id);
    throw unauthorized('Sitzung abgelaufen');
  }
  return tokenPair(user, row.id, next);
}

/** Abmelden mit dem Refresh-Token (funktioniert auch, wenn das Zugriffs-Token schon abgelaufen ist). */
async function revokeByRefresh(token) {
  const hash = sha256(String(token || ''));
  await db.run('UPDATE app_sessions SET revoked_at=now() WHERE (refresh_hash=? OR prev_hash=?) AND revoked_at IS NULL', hash, hash);
}

/** Eine eigene Sitzung beenden; liefert false, wenn sie nicht (mehr) zum Benutzer gehört. */
async function revokeById(userId, id) {
  const row = await db.get('UPDATE app_sessions SET revoked_at=now() WHERE id=? AND user_id=? AND revoked_at IS NULL RETURNING id', id, userId);
  return !!row;
}

/** Alle App-Sitzungen beenden (Teil von `bumpTokenVersion`, gleiche Transaktion). */
function revokeAllForUser(userId, q = db) {
  return q.run('UPDATE app_sessions SET revoked_at=now() WHERE user_id=? AND revoked_at IS NULL', userId);
}

/**
 * Aktive Sitzungen des Benutzers (Geräteliste), ohne Token-Hashes. Sitzungen mit veralteter Token-Version (z. B. nach
 * einer Wiederherstellung, die `token_version` instanzweit erhöht) sind tot und erscheinen nicht.
 */
function listForUser(userId) {
  return db.all(
    `SELECT s.id, s.device_name, s.created_at, s.last_used_at, s.expires_at FROM app_sessions s
     JOIN users u ON u.id = s.user_id AND u.token_version = s.token_version
     WHERE s.user_id=? AND s.revoked_at IS NULL AND s.expires_at > now() AND s.created_at > now() - interval '${MAX_AGE_DAYS} days'
     ORDER BY s.last_used_at DESC`,
    userId
  );
}

/** Für `sessionUser`: Ist die Sitzung hinter einem Zugriffs-JWT noch aktiv? */
async function isActive(sessionId, userId) {
  const row = await db.get('SELECT 1 AS x FROM app_sessions WHERE id=? AND user_id=? AND revoked_at IS NULL', sessionId, userId);
  return !!row;
}

module.exports = {
  ACCESS_TTL_SECONDS,
  MAX_AGE_DAYS,
  DEVICE_NAME_MAX,
  createSession,
  refreshSession,
  revokeByRefresh,
  revokeById,
  revokeAllForUser,
  listForUser,
  isActive,
};
