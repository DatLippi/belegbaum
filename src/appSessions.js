'use strict';

/**
 * App sessions for the mobile app (ADR-0010): short-lived access JWT (15 min, with `sid`) plus a rotating refresh
 * token per device. Only the SHA-256 of the refresh token is stored. Every renewal replaces the token; if an already
 * replaced token is presented again, it counts as stolen and the whole session is blocked.
 * Revocation as with the login JWT via `users.token_version` (password/email change, 2FA, "sign out everywhere").
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('./db');

const ACCESS_TTL_SECONDS = 15 * 60;
/** Without use the session expires after 30 days, at the latest 180 days after sign-in. */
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

/** Response for login and renewal (without user data). */
function tokenPair(user, sessionId, refreshToken) {
  return { access_token: signAccessToken(user, sessionId), refresh_token: refreshToken, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS };
}

/**
 * New session after a successful sign-in (password and, if used, 2FA have been checked).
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
 * Redeem a refresh token: returns a new pair or throws 401. The rotation is a single UPDATE – of simultaneous
 * requests with the same token exactly one wins, the other counts as reuse.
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
    // Token already replaced (also from older rotations): stolen or redeemed twice → block the session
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

/** Sign out with the refresh token (also works when the access token has already expired). */
async function revokeByRefresh(token) {
  const hash = sha256(String(token || ''));
  await db.run('UPDATE app_sessions SET revoked_at=now() WHERE (refresh_hash=? OR prev_hash=?) AND revoked_at IS NULL', hash, hash);
}

/** End one of the user's own sessions; returns false if it does not belong to the user (any more). */
async function revokeById(userId, id) {
  const row = await db.get('UPDATE app_sessions SET revoked_at=now() WHERE id=? AND user_id=? AND revoked_at IS NULL RETURNING id', id, userId);
  return !!row;
}

/** End all app sessions (part of `bumpTokenVersion`, same transaction). */
function revokeAllForUser(userId, q = db) {
  return q.run('UPDATE app_sessions SET revoked_at=now() WHERE user_id=? AND revoked_at IS NULL', userId);
}

/**
 * Active sessions of the user (device list), without token hashes. Sessions with an outdated token version (e.g. after
 * a restore, which raises `token_version` across the instance) are dead and do not appear.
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

/** For `sessionUser`: is the session behind an access JWT still active? */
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
