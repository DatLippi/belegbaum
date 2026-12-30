'use strict';

/**
 * What an expense in another currency cost in the company currency, as on the bank statement. NULL = not entered (or the expense is in
 * the company currency). Existing expenses are not converted: nobody but the user knows the amount (`src/companyCurrency.js`).
 */
module.exports = {
  id: '0065_expense_base_amount',
  async up(exec) {
    await exec('ALTER TABLE expenses ADD COLUMN IF NOT EXISTS base_amount NUMERIC(14,2);');
  },
};
