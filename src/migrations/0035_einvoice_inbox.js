'use strict';

/**
 * E-invoice mailbox: fetch incoming XRechnung/ZUGFeRD mails via IMAP per company and record them as an expense as
 * with an upload (`POST /api/expenses/einvoice`). One mailbox per company; credentials encrypted
 * (`sealText()`, column `password`). `last_uid`/`uid_validity` are the progress cursor of the scheduler;
 * `recent_failures` holds the latest mails that could not be processed automatically (subject, sender, error) for
 * review in the settings, without a table of its own.
 */
module.exports = {
  id: '0035_einvoice_inbox',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS einvoice_inboxes (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL UNIQUE REFERENCES companies(id) ON DELETE CASCADE,
        enabled BOOLEAN NOT NULL DEFAULT false,
        host TEXT NOT NULL DEFAULT '',
        port INTEGER NOT NULL DEFAULT 993,
        secure BOOLEAN NOT NULL DEFAULT true,
        username TEXT NOT NULL DEFAULT '',
        password TEXT NOT NULL DEFAULT '',
        folder TEXT NOT NULL DEFAULT 'INBOX',
        uid_validity BIGINT NOT NULL DEFAULT 0,
        last_uid BIGINT NOT NULL DEFAULT 0,
        last_checked_at TIMESTAMPTZ,
        last_error TEXT NOT NULL DEFAULT '',
        last_error_at TIMESTAMPTZ,
        recent_failures JSONB NOT NULL DEFAULT '[]'::jsonb,
        imported_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
  },
};
