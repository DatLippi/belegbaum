'use strict';

/**
 * Error tracking: grouped server errors (one entry per fingerprint, with a counter).
 * Instance-wide, not tied to a tenant; no WORM – resolved entries may be deleted.
 */
module.exports = {
  id: '0004_error_events',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS error_events (
        id SERIAL PRIMARY KEY,
        fingerprint TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL DEFAULT 'app',
        name TEXT NOT NULL DEFAULT 'Error',
        message TEXT NOT NULL DEFAULT '',
        stack TEXT NOT NULL DEFAULT '',
        count INTEGER NOT NULL DEFAULT 1,
        first_seen TIMESTAMP NOT NULL DEFAULT now(),
        last_seen TIMESTAMP NOT NULL DEFAULT now(),
        last_request_id TEXT,
        last_method TEXT,
        last_path TEXT,
        last_status INTEGER,
        last_user_id INTEGER,
        last_company_id INTEGER,
        resolved BOOLEAN NOT NULL DEFAULT false
      );
      CREATE INDEX IF NOT EXISTS idx_error_events_open ON error_events(resolved, last_seen DESC);
    `);
  },
};
