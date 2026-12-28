'use strict';

/**
 * Exemption for small businesses (§ 19 UStG, see src/taxMode.js): switch per company with an optional period, off by
 * default, and its DATEV revenue account (empty = default of the chart). Existing documents stay as they are.
 */
module.exports = {
  id: '0050_small_business',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS small_business BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS small_business_from DATE;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS small_business_until DATE;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS datev_account_small_business TEXT NOT NULL DEFAULT '';
    `);
  },
};
