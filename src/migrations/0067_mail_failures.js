'use strict';

/**
 * Mails that did not arrive are shown on the dashboard until they are delivered or settled.
 * - `kind`: what was sent (`invoice`, `reminder`, `reminder_before`); empty for everything else and for older entries, whose kind is unknown
 * - `level`: dunning level of a reminder
 * - `cause`: why it did not arrive (key from `src/mailCauses.js`); `error` keeps the words of the mail server
 * - `rejected`: addresses the mail server refused although it accepted others (status `partial`)
 * - `resolved_at` / `resolved_by`: marked as settled
 * No existing entry is changed.
 */
module.exports = {
  id: '0067_mail_failures',
  async up(exec) {
    await exec(`
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT '';
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS level INTEGER;
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS cause TEXT NOT NULL DEFAULT '';
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS rejected TEXT NOT NULL DEFAULT '';
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMP;
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_email_log_kind ON email_log (company_id, kind, entity_id, id) WHERE kind <> '';
    `);
  },
};
