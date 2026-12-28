'use strict';

/**
 * Payment date of an expense and the switch for the cash basis report (EÜR, see src/cashBasis.js), off by default.
 *
 * An expense is in one of three states:
 * - `payment_date` set: paid on that day
 * - `payment_open`: not paid yet
 * - neither: nobody said when it was paid. This is the state of all existing rows, which stay untouched; the report uses
 *   the document date for them and says so.
 */
module.exports = {
  id: '0052_expense_payment_date',
  async up(exec) {
    await exec(`
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_date DATE;
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_open BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_payment_state;
      ALTER TABLE expenses ADD CONSTRAINT expenses_payment_state CHECK (NOT (payment_open AND payment_date IS NOT NULL));
      CREATE INDEX IF NOT EXISTS idx_expenses_payment_date ON expenses(company_id, payment_date);
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS cash_basis_report BOOLEAN NOT NULL DEFAULT false;
    `);
  },
};
