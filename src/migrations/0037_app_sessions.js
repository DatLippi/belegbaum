'use strict';

/**
 * App-Sitzungen (Mobile App, ADR-0010): je Gerät eine Zeile mit rotierendem Refresh-Token (nur als SHA-256).
 * `prev_hash` hält das zuletzt ersetzte Token – taucht es erneut auf, wurde es abgegriffen und die Sitzung wird
 * gesperrt. `token_version` ist der Stand von `users.token_version` beim Anmelden (Widerruf wie beim Login-JWT).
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
