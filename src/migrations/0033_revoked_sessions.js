'use strict';

/**
 * Serverseitiger Logout: abgemeldete Sitzungen (JWT-ID als SHA-256) bleiben bis zu ihrem Ablauf gesperrt. Gilt für die
 * Verwaltung und das Kundenportal. Dazu Benutzer-Bestätigung der E-Mail-Adresse bei der Registrierung.
 */
module.exports = {
  id: '0033_revoked_sessions',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS revoked_sessions (
        jti_hash TEXT PRIMARY KEY,
        expires_at TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS revoked_sessions_expires ON revoked_sessions (expires_at);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP NULL;
      UPDATE users SET email_verified_at = COALESCE(email_verified_at, created_at, now());
      CREATE TABLE IF NOT EXISTS user_tokens (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        expires_at TIMESTAMP NOT NULL,
        used_at TIMESTAMP NULL
      );
    `);
  },
};
