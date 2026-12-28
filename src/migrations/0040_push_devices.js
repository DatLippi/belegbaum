'use strict';

/**
 * Push notifications for the mobile app (ADR-0012).
 *
 * `push_devices`: one FCM token per device, bound to an app session (ADR-0010) and its user. Deliberately WITHOUT a
 * company:
 * the current membership together with the module's read right decides at sending time who receives a message – a
 * removed
 * member or an ended session gets nothing any more at once. The token is unique; if the same device signs in with a
 * different account, the row changes owner (the predecessor then gets nothing any more).
 *
 * `push_sent`: log for deduplication (e.g. "invoice overdue" at most once per invoice, even with repeated scheduler
 * runs
 * or several instances). The entry is claimed before sending by INSERT … ON CONFLICT DO NOTHING.
 */
module.exports = {
  id: '0040_push_devices',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS push_devices (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        app_session_id INTEGER NOT NULL REFERENCES app_sessions(id) ON DELETE CASCADE,
        fcm_token TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'android',
        locale TEXT NOT NULL DEFAULT 'de',
        events JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS push_devices_token ON push_devices (fcm_token);
      CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices (user_id);
      CREATE INDEX IF NOT EXISTS push_devices_session ON push_devices (app_session_id);

      CREATE TABLE IF NOT EXISTS push_sent (
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        event TEXT NOT NULL,
        entity_id INTEGER NOT NULL,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, event, entity_id)
      );
    `);
  },
};
