'use strict';

/**
 * Automatischer Mahnlauf nur noch nach ausdrücklichem Einschalten je Firma (Opt-in). Firmen, die das Mahnwesen schon
 * nutzen (versendete Mahnungen oder eigene Mahnstufen), behalten es eingeschaltet; manuelles Mahnen geht immer.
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
