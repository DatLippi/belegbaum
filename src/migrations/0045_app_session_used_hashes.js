'use strict';

/**
 * Alle bereits eingelösten Refresh-Tokens einer App-Sitzung merken (nur als Hash). Taucht irgendein früheres Token
 * wieder auf, wird die Sitzung gesperrt – bisher erkannte die Rotation nur das unmittelbar vorige Token, ein Dieb, der
 * zweimal rotierte, behielt die Sitzung (Security-Audit 2026-12-09).
 */
module.exports = {
  id: '0045_app_session_used_hashes',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS app_session_used_hashes (
        hash TEXT PRIMARY KEY,
        session_id INTEGER NOT NULL REFERENCES app_sessions(id) ON DELETE CASCADE,
        used_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS app_session_used_hashes_session ON app_session_used_hashes (session_id);
    `);
  },
};
