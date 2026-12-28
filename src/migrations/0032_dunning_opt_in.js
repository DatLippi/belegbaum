'use strict';

/**
 * Automatic dunning run only after it has been switched on explicitly per company (opt-in). Companies that already
 * use dunning (reminders sent or their own dunning levels) keep it switched on; manual dunning always works.
 */
module.exports = {
  id: '0032_dunning_opt_in',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS dunning_enabled BOOLEAN NOT NULL DEFAULT false;
      UPDATE companies SET dunning_enabled = true
       WHERE id IN (SELECT company_id FROM invoice_reminders) OR id IN (SELECT company_id FROM reminder_levels);
    `);
  },
};
