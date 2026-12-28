'use strict';

/**
 * Onboarding: column for the state of the welcome screen.
 * users.onboarding_seen_at TIMESTAMP NULL – set once the user has seen the welcome screen.
 */

module.exports = {
  id: '0043_onboarding',
  async up(exec) {
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_seen_at TIMESTAMP NULL`);
  },
};