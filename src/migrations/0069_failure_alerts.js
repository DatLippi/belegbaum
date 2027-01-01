'use strict';

/**
 * State of the failure alerts (`src/failureAlerts.js`), one row per kind of fault. It survives a restart, so that the same fault is not
 * reported again after every start and the all-clear still comes. Concerns the whole installation, no company.
 *
 * `opened_at` is when the fault was first seen, `notified_at` the last mail about it, `notified_scope` what that mail covered.
 * With status `ok`, a `notified_at` means that the all-clear has not gone out yet.
 */
module.exports = {
  id: '0069_failure_alerts',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS failure_alerts (
        kind TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','fault','off')),
        reason TEXT NOT NULL DEFAULT '',
        detail JSONB NOT NULL DEFAULT '{}'::jsonb,
        scope JSONB NOT NULL DEFAULT '[]'::jsonb,
        checked_at TIMESTAMPTZ,
        opened_at TIMESTAMPTZ,
        notified_at TIMESTAMPTZ,
        notified_scope JSONB NOT NULL DEFAULT '[]'::jsonb,
        mails INTEGER NOT NULL DEFAULT 0
      );
    `);
  },
};
