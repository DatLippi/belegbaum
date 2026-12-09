'use strict';

/**
 * Fehler-Tracking: gruppierte Serverfehler (ein Eintrag je Fingerprint, mit Zähler).
 * Instanzweit, nicht mandantenbezogen; kein WORM – erledigte Einträge dürfen gelöscht werden.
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
