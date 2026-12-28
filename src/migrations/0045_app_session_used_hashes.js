'use strict';

/**
 * Remember all refresh tokens of an app session already redeemed (only as a hash). If any earlier token turns up
 * again, the session is blocked – until now the rotation only recognised the token directly before it, and a thief
 * who rotated twice kept the session (security audit 2026-12-09).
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
