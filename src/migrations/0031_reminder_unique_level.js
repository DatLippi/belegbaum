'use strict';

/**
 * Idempotent reminders: at most one (not failed) reminder per invoice and dunning level. Otherwise parallel runs
 * or an error after sending led to duplicate mails and duplicate fees. Existing duplicates are marked as
 * `duplicate` (not deleted), so that the index can be created.
 */
module.exports = {
  id: '0031_reminder_unique_level',
  async up(exec) {
    await exec(`
      UPDATE invoice_reminders r SET status='duplicate'
       WHERE r.status NOT IN ('failed','duplicate')
         AND EXISTS (SELECT 1 FROM invoice_reminders r2
                      WHERE r2.invoice_id=r.invoice_id AND r2.level=r.level AND r2.status NOT IN ('failed','duplicate') AND r2.id < r.id);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_invoice_reminders_level
        ON invoice_reminders (invoice_id, level) WHERE status NOT IN ('failed','duplicate');
    `);
  },
};
