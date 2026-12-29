'use strict';

/**
 * Passkeys (WebAuthn) as a further way to sign in to the administration (ADR-0016).
 *
 * - `passkeys`: one row per passkey with its public key (SPKI, not a secret). `rp_id` is the host name it was created
 *   for; after a change of address it no longer works, but stays visible in the list. `user_handle` is a random value
 *   the device stores instead of the account number.
 * - `passkey_challenges`: open requests, valid for a few minutes and exactly once, only as SHA-256. `user_id` is set for
 *   adding a passkey and empty for signing in; `token_version` is the state of the account at that moment, so that a request
 *   does not outlive a password change or "sign out everywhere".
 */
module.exports = {
  id: '0060_passkeys',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS passkeys (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        rp_id TEXT NOT NULL,
        credential_id TEXT NOT NULL UNIQUE,
        user_handle TEXT NOT NULL,
        public_key TEXT NOT NULL,
        sign_count BIGINT NOT NULL DEFAULT 0,
        name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);
      CREATE TABLE IF NOT EXISTS passkey_challenges (
        hash TEXT PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        user_handle TEXT,
        token_version INTEGER,
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS passkey_challenges_expires ON passkey_challenges (expires_at);
    `);
  },
};
