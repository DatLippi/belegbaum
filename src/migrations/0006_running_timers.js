'use strict';

/**
 * Live-Zeit-Timer: je Benutzer und Firma höchstens ein laufender Timer.
 * Beim Stoppen entsteht ein normaler Eintrag in `time_entries`.
 */
module.exports = {
  id: '0006_running_timers',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS running_timers (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
        description TEXT NOT NULL DEFAULT '',
        billable BOOLEAN NOT NULL DEFAULT true,
        hourly_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
        started_at TIMESTAMP NOT NULL DEFAULT now(),
        UNIQUE (company_id, user_id)
      );
    `);
  },
};
