'use strict';

/**
 * Invoices taken over from another program (ADR-0018, src/legacyInvoices.js).
 *
 * - `is_legacy`: written, posted and taxed elsewhere. It counts for the client's balance, payments and reminders only.
 * - `legacy_paid`: what the client had paid before the take-over. Part of `amount_paid`, but never a payment here.
 * - `legacy_since`: day of the take-over.
 *
 * A take-over that was undone (status `cancelled`) stays stored and frees its number, so that the corrected file can be
 * imported. All other numbers stay unique as before. Existing invoices are not touched.
 */
module.exports = {
  id: '0063_legacy_invoices',
  async up(exec) {
    await exec(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_legacy BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS legacy_paid NUMERIC(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS legacy_since DATE;
      ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_legacy;
      ALTER TABLE invoices ADD CONSTRAINT invoices_legacy CHECK (
        CASE WHEN is_legacy THEN legacy_since IS NOT NULL AND legacy_paid >= 0 AND status <> 'draft' AND invoice_type = 'invoice'
             ELSE legacy_since IS NULL AND legacy_paid = 0 END);
      DROP INDEX IF EXISTS idx_invoices_number;
      CREATE UNIQUE INDEX idx_invoices_number ON invoices(company_id, number) WHERE NOT (is_legacy AND status = 'cancelled');
      CREATE INDEX IF NOT EXISTS idx_invoices_legacy ON invoices(company_id, invoice_date) WHERE is_legacy;
    `);
  },
};
