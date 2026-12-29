'use strict';

/**
 * Own account a bank transaction belongs to (IBAN from a CAMT statement; empty for CSV files, which do not name it).
 * It keeps equal bookings on two accounts apart when a statement is imported again. Existing rows stay as they are.
 */
module.exports = {
  id: '0054_bank_account',
  async up(exec) {
    await exec(`
      ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS account TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_bank_transactions_day ON bank_transactions (company_id, booking_date);
    `);
  },
};
