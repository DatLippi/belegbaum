'use strict';

/**
 * Push-Benachrichtigungen für die Mobile App (ADR-0012).
 *
 * `push_devices`: ein FCM-Token je Gerät, gebunden an eine App-Sitzung (ADR-0010) und deren Benutzer. Bewusst OHNE Firma:
 * Wer Empfänger ist, entscheidet beim Versand die aktuelle Mitgliedschaft samt Leserecht des Moduls – ein entferntes Mitglied
 * oder eine beendete Sitzung bekommt sofort nichts mehr. Das Token ist eindeutig; meldet sich dasselbe Gerät mit einem anderen
 * Konto an, wechselt die Zeile den Besitzer (der Vorgänger bekommt dann nichts mehr).
 *
 * `push_sent`: Protokoll zur Entdoppelung (z. B. „Rechnung überfällig“ höchstens einmal je Rechnung, auch bei mehrfachem
 * Scheduler-Lauf oder mehreren Instanzen). Der Eintrag wird vor dem Versand durch INSERT … ON CONFLICT DO NOTHING beansprucht.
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
