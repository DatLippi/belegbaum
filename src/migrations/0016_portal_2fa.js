'use strict';

/**
 * Kundenportal: optionale Zwei-Faktor-Anmeldung (TOTP) und Widerruf von Sitzungen.
 * - `portal_totp_secret`: mit `secretBox.seal` verschlüsselt, wird nie ausgeliefert.
 * - `portal_token_version`: steht als `tv` im Portal-JWT; Erhöhen beendet alle laufenden Sitzungen
 *   (2FA an/aus, Passwort gesetzt/geändert, Zugang deaktiviert, „überall abmelden").
 */
module.exports = {
  id: '0016_portal_2fa',
  async up(exec) {
    await exec(`
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_totp_secret TEXT;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_totp_enabled BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_token_version INTEGER NOT NULL DEFAULT 0;
    `);
  },
};
