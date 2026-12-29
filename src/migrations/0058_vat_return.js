'use strict';

/**
 * Figures for the advance VAT return (Umsatzsteuer-Voranmeldung, see src/vatReturn.js), off by default.
 *
 * - `companies.vat_on_receipts` with `_from`/`_until`: VAT calculated on payments received (§ 20 UStG) instead of on supplies
 *   carried out; both limits are inclusive, empty = open
 * - `expenses.vat_case`: '' = ordinary receipt; otherwise the recipient owes the VAT or it was paid at import (src/vatCase.js).
 *   Existing rows stay ordinary
 */
module.exports = {
  id: '0058_vat_return',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS vat_return_report BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS vat_on_receipts BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS vat_on_receipts_from DATE;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS vat_on_receipts_until DATE;
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS vat_case TEXT NOT NULL DEFAULT '';
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS vat_case_rate SMALLINT;
      ALTER TABLE recurring_expenses ADD COLUMN IF NOT EXISTS vat_case TEXT NOT NULL DEFAULT '';
      ALTER TABLE recurring_expenses ADD COLUMN IF NOT EXISTS vat_case_rate SMALLINT;
    `);
  },
};
