'use strict';

/**
 * Serverseitiger Logout (Verwaltung und Portal): Jede Sitzung trägt eine zufällige JWT-ID (`jti`). Beim Abmelden wird
 * sie bis zum Ablauf des Tokens gesperrt – ein abgegriffenes Cookie ist danach wertlos, andere Geräte bleiben angemeldet.
 */
const crypto = require('crypto');
const db = require('./db');

const newJti = () => crypto.randomBytes(16).toString('base64url');
const hash = (jti) => crypto.createHash('sha256').update(String(jti)).digest('hex');

/** Sitzung sperren (bis `exp` des Tokens, Sekunden seit 1970); abgelaufene Sperren dabei aufräumen. */
async function revoke(jti, exp) {
  if (!jti) return;
  const until = new Date((Number(exp) || Math.floor(Date.now() / 1000) + 30 * 24 * 3600) * 1000);
  await db.run('DELETE FROM revoked_sessions WHERE expires_at < now()');
  await db.run('INSERT INTO revoked_sessions (jti_hash, expires_at) VALUES (?, ?) ON CONFLICT (jti_hash) DO NOTHING RETURNING jti_hash', hash(jti), until);
}

/** true, wenn die Sitzung abgemeldet wurde. Tokens ohne jti (vor dem Update ausgestellt) gelten nicht als gesperrt. */
async function isRevoked(jti) {
  if (!jti) return false;
  return !!(await db.get('SELECT 1 AS x FROM revoked_sessions WHERE jti_hash=?', hash(jti)));
}

module.exports = { newJti, revoke, isRevoked };
