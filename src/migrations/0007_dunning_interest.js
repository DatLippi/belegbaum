'use strict';

/**
 * Default interest: interest rate (% p.a.) per company; the amount calculated per reminder is
 * recorded in `invoice_reminders.interest`. The interest is communicated but not written into the
 * (archived) invoice.
 */
module.exports = {
  id: '0007_dunning_interest',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS dunning_interest_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
      ALTER TABLE invoice_reminders ADD COLUMN IF NOT EXISTS interest NUMERIC(14,2) NOT NULL DEFAULT 0;
    `);
  },
};
