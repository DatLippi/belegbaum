'use strict';

/**
 * Lock prices: for product items only someone with the write right for the module "Verwaltung" may deviate from the
 * client price.
 */
module.exports = {
  id: '0027_lock_prices',
  async up(exec) {
    await exec(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_prices BOOLEAN NOT NULL DEFAULT false;`);
  },
};
