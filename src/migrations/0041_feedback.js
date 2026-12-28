'use strict';

/**
 * Feedback from the interface (button "Feedback"): errors, annoyances, ideas. It stays in the instance; the operator
 * reads it with `deploy/belegbaum-host feedback` or in the database. On deletion, company and user are set to NULL,
 * so that the feedback is kept.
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
