'use strict';

/**
 * Onboarding: Spalte für Welcome-Screen-Status.
 * users.onboarding_seen_at TIMESTAMP NULL – wird gesetzt, wenn der Benutzer den Welcome-Screen gesehen hat.
 */

module.exports = {
  id: '0043_onboarding',
  async up(exec) {
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_seen_at TIMESTAMP NULL`);
  },
};