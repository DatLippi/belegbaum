'use strict';

/**
 * Wechsel der eigenen E-Mail-Adresse erst nach Bestätigung (Security-Audit 2026-12-09, Befund 4): Der Einmal-Link
 * steht in `user_tokens` (purpose `email_change`), die neue Adresse daneben, bis der Link eingelöst ist.
 */
module.exports = {
  id: '0046_email_change',
  async up(exec) {
    await exec(`ALTER TABLE user_tokens ADD COLUMN IF NOT EXISTS new_email TEXT NULL;`);
  },
};
