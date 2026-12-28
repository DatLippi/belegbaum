'use strict';

/**
 * Interface language per user (admin translation, P3 D1).
 * `companies.locale` stays unchanged and controls only documents, portal and mails.
 */
module.exports = {
  id: '0023_user_locale',
  async up(exec) {
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'de';`);
  },
};
