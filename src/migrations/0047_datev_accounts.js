'use strict';

/**
 * DATEV export: chart of accounts and one account per kind of revenue. An empty account means "default of the chart"
 * (`src/datev.js`). The former defaults are cleared: 1200 is the bank account in SKR 03, not receivables.
 * Accounts that a company entered itself stay.
 */
const NEW_ACCOUNTS = [
  'datev_account_revenue_reduced', 'datev_account_revenue_zero', 'datev_account_reverse_charge', 'datev_account_eu_services',
  'datev_account_foreign_services', 'datev_account_intra_eu', 'datev_account_export', 'datev_account_expense', 'datev_account_payables',
];

module.exports = {
  id: '0047_datev_accounts',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS datev_chart TEXT NOT NULL DEFAULT '03';
      ${NEW_ACCOUNTS.map((c) => `ALTER TABLE companies ADD COLUMN IF NOT EXISTS ${c} TEXT NOT NULL DEFAULT '';`).join('\n      ')}
      ALTER TABLE companies ALTER COLUMN datev_account_revenue SET DEFAULT '';
      ALTER TABLE companies ALTER COLUMN datev_account_debit SET DEFAULT '';
      UPDATE companies SET datev_chart='04' WHERE datev_account_revenue LIKE '4%';
      UPDATE companies SET datev_account_debit='' WHERE datev_account_debit='1200';
      UPDATE companies SET datev_account_revenue='' WHERE datev_account_revenue='8400';
    `);
  },
};
