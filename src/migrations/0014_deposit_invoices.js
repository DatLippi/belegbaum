'use strict';

/**
 * Deposit/progress invoices, applied in the final invoice.
 *
 * - `invoices.is_deposit`: the invoice is a deposit invoice (stays `invoice_type='invoice'`).
 * - `invoices.deposit_quote_id`: quote to which the deposit belongs.
 * - `invoices.deposit_applied_to`: final invoice in which the deposit was applied.
 * - `invoice_items.deposit_invoice_id`: marks deduction items ("abzgl. Anzahlung …") of the
 *   final invoice; the document discount is not applied to these lines.
 */
module.exports = {
  id: '0014_deposit_invoices',
  async up(exec) {
    await exec(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_deposit BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_applied_to INTEGER REFERENCES invoices(id) ON DELETE SET NULL;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS deposit_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_invoices_deposit_quote ON invoices(deposit_quote_id) WHERE deposit_quote_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_invoices_deposit_applied ON invoices(deposit_applied_to) WHERE deposit_applied_to IS NOT NULL;
    `);
  },
};
