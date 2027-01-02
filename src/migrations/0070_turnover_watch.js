'use strict';

/**
 * Warning before the turnover limits of the exemption for small businesses (`src/turnover.js`). It only works while the exemption applies.
 * `business_start`: day on which the business started, null = not stated. In that year the lower limit applies at once.
 */
module.exports = {
  id: '0070_turnover_watch',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS small_business_watch BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS business_start DATE;
    `);
  },
};
