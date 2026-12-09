'use strict';

/**
 * Rückmeldungen aus der Oberfläche (Knopf „Feedback“): Fehler, Störendes, Ideen. Bleiben in der Instanz; der Betreiber
 * liest sie mit `deploy/belegbaum-host feedback` oder in der Datenbank. Firma und Benutzer werden beim Löschen auf NULL
 * gesetzt, damit die Rückmeldung erhalten bleibt.
 */
module.exports = {
  id: '0041_feedback',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS feedback (
        id SERIAL PRIMARY KEY,
        company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'bug',
        message TEXT NOT NULL,
        page TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        app_version TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS feedback_created ON feedback (created_at DESC);
    `);
  },
};
