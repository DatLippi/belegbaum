/**
 * Default accounts of the DATEV export per chart (SKR 03, SKR 04), shown as placeholders in the settings. The server
 * uses `ACCOUNTS` in `src/datev.js`; `test/datev.test.js` keeps both equal.
 */
export const DATEV_ACCOUNTS = {
  datev_account_debit: { '03': '1410', '04': '1210' },
  datev_account_revenue: { '03': '8400', '04': '4400' },
  datev_account_revenue_reduced: { '03': '8300', '04': '4300' },
  datev_account_revenue_zero: { '03': '8200', '04': '4200' },
  datev_account_reverse_charge: { '03': '8337', '04': '4337' },
  datev_account_eu_services: { '03': '8336', '04': '4336' },
  datev_account_foreign_services: { '03': '8338', '04': '4338' },
  datev_account_intra_eu: { '03': '8125', '04': '4125' },
  datev_account_export: { '03': '8120', '04': '4120' },
  datev_account_small_business: { '03': '8192', '04': '4184' },
  datev_account_expense: { '03': '4900', '04': '6300' },
  datev_account_payables: { '03': '1610', '04': '3310' },
};
