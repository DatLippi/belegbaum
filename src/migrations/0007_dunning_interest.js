'use strict';

/**
 * Verzugszinsen: Zinssatz (% p. a.) je Firma; der je Mahnung berechnete Betrag wird in
 * `invoice_reminders.interest` festgehalten. Die Zinsen werden mitgeteilt, aber nicht in die
 * (archivierte) Rechnung geschrieben.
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
