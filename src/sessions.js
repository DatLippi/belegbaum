'use strict';

/**
 * Server-side logout (administration and portal): every session carries a random JWT ID (`jti`). On sign-out it is
 * blocked until the token expires – a stolen cookie is then worthless, other devices stay signed in.
 */
const crypto = require('crypto');
const db = require('./db');

const newJti = () => crypto.randomBytes(16).toString('base64url');
const hash = (jti) => crypto.createHash('sha256').update(String(jti)).digest('hex');

/** Block a session (until `exp` of the token, seconds since 1970); tidies up expired blocks along the way. */
async function revoke(jti, exp) {
  if (!jti) return;
  const until = new Date((Number(exp) || Math.floor(Date.now() / 1000) + 30 * 24 * 3600) * 1000);
  await db.run('DELETE FROM revoked_sessions WHERE expires_at < now()');
  await db.run('INSERT INTO revoked_sessions (jti_hash, expires_at) VALUES (?, ?) ON CONFLICT (jti_hash) DO NOTHING RETURNING jti_hash', hash(jti), until);
}

/** true if the session has been signed out. Tokens without a jti (issued before the update) do not count as blocked. */
async function isRevoked(jti) {
  if (!jti) return false;
  return !!(await db.get('SELECT 1 AS x FROM revoked_sessions WHERE jti_hash=?', hash(jti)));
}

module.exports = { newJti, revoke, isRevoked };
