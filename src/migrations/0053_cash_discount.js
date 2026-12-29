'use strict';

/**
 * Cash discount (Skonto, see src/cashDiscount.js), off by default.
 *
 * - companies: the switch and the usual terms, taken over into new invoices
 * - invoices: the terms of this invoice (both NULL = none) and the discount taken so far, kept by `recalcInvoicePayment()`
 *   `cash_discount_exempt` is the part of the total without a discount (dunning fees)
 * - payments: the discount taken with this payment. `amount` stays the money that arrived.
 *
 * Existing invoices and payments are not touched: no terms, nothing taken.
 */
module.exports = {
  id: '0053_cash_discount',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS cash_discount_enabled BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS cash_discount_percent NUMERIC(5,2);
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS cash_discount_days INTEGER;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cash_discount_percent NUMERIC(5,2);
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cash_discount_days INTEGER;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cash_discount_taken NUMERIC(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cash_discount_exempt NUMERIC(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_cash_discount_terms;
      ALTER TABLE invoices ADD CONSTRAINT invoices_cash_discount_terms
        CHECK ((cash_discount_percent IS NULL) = (cash_discount_days IS NULL));
      ALTER TABLE payments ADD COLUMN IF NOT EXISTS cash_discount NUMERIC(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_cash_discount_positive;
      ALTER TABLE payments ADD CONSTRAINT payments_cash_discount_positive CHECK (cash_discount >= 0);
      CREATE INDEX IF NOT EXISTS idx_payments_cash_discount ON payments(company_id, payment_date) WHERE cash_discount > 0;
    `);
  },
};
