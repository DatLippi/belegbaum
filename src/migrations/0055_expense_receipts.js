'use strict';

/**
 * Receipts of an expense (src/expenseReceipts.js) and drafts from the mailbox (src/expenseDrafts.js).
 *
 * - expense_receipts: which files belong to an expense. The file itself is in the WORM archive (`archive_version` of the
 *   document type `expense`); removing a receipt only sets `removed_at`.
 * - expenses.no_receipt: somebody said that this expense has no receipt of its own (e.g. rent under a contract).
 * - expense_drafts, expense_draft_files: files from mails that nobody has booked yet. They are not bookkeeping data;
 *   `content` is emptied once the draft is taken over or dismissed. The row stays, so that the same mail does not come back.
 * - einvoice_inboxes.receipt_drafts: off for mailboxes that are already set up, they only expected e-invoices so far.
 *   Mail that was there before does not become a draft: `receipt_drafts_since` is when it was switched on,
 *   `receipt_drafts_uid` the last message the first run found (NULL = no run yet).
 */
module.exports = {
  id: '0055_expense_receipts',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS expense_receipts (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
        archive_version INTEGER NOT NULL,
        filename TEXT NOT NULL DEFAULT '',
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        removed_at TIMESTAMPTZ,
        UNIQUE (expense_id, archive_version)
      );
      CREATE INDEX IF NOT EXISTS idx_expense_receipts_hash ON expense_receipts (company_id, sha256);
      CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments (company_id, entity_id);
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS no_receipt BOOLEAN NOT NULL DEFAULT false;

      CREATE TABLE IF NOT EXISTS expense_drafts (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'dismissed')),
        message_id TEXT NOT NULL,
        sender_name TEXT NOT NULL DEFAULT '',
        sender_address TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        received_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        decided_at TIMESTAMPTZ,
        UNIQUE (company_id, message_id)
      );
      CREATE TABLE IF NOT EXISTS expense_draft_files (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        draft_id INTEGER NOT NULL REFERENCES expense_drafts(id) ON DELETE CASCADE,
        filename TEXT NOT NULL DEFAULT '',
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        content BYTEA
      );
      CREATE INDEX IF NOT EXISTS idx_expense_draft_files_draft ON expense_draft_files (draft_id);
      CREATE INDEX IF NOT EXISTS idx_expense_draft_files_hash ON expense_draft_files (company_id, sha256);
      ALTER TABLE einvoice_inboxes ADD COLUMN IF NOT EXISTS receipt_drafts BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE einvoice_inboxes ADD COLUMN IF NOT EXISTS receipt_drafts_since TIMESTAMPTZ NOT NULL DEFAULT now();
      ALTER TABLE einvoice_inboxes ADD COLUMN IF NOT EXISTS receipt_drafts_uid BIGINT;
    `);
  },
};
