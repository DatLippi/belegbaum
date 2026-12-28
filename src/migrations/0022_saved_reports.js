'use strict';

/**
 * Report builder: saved reports (definition as JSON, name unique per company).
 * `user_id` is the creator (kept as NULL when the user is deleted).
 */
module.exports = {
  id: '0022_saved_reports',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS saved_reports (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        definition JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        updated_at TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT saved_reports_company_name_key UNIQUE (company_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_saved_reports_company ON saved_reports(company_id);
    `);
  },
};
