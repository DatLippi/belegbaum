'use strict';

/**
 * Oberflächensprache je Benutzer (Admin-Übersetzung, P3 D1).
 * `companies.locale` bleibt unverändert und steuert nur Belege, Portal und Mails.
 */
module.exports = {
  id: '0023_user_locale',
  async up(exec) {
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'de';`);
  },
};
