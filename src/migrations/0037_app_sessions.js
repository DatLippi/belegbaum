'use strict';

/**
 * App sessions (mobile app, ADR-0010): one row per device with a rotating refresh token (only as SHA-256).
 * `prev_hash` holds the token replaced last – if it turns up again, it was stolen and the session is
 * blocked. `token_version` is the state of `users.token_version` at sign-in (revocation as with the login JWT).
 */
module.exports = {
  id: '0037_app_sessions',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS app_sessions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_name TEXT NOT NULL DEFAULT '',
        refresh_hash TEXT NOT NULL,
        prev_hash TEXT,
        token_version INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ
      );
      CREATE UNIQUE INDEX IF NOT EXISTS app_sessions_refresh_hash ON app_sessions (refresh_hash);
      CREATE INDEX IF NOT EXISTS app_sessions_prev_hash ON app_sessions (prev_hash);
      CREATE INDEX IF NOT EXISTS app_sessions_user ON app_sessions (user_id);
    `);
  },
};
