'use strict';

/**
 * Signature on site (mobile app): the table `signatures` remembers where the acceptance came from
 * (`online` = public link/portal, `onsite` = on site on an employee's device) and which employee recorded the
 * signature (witness/recorder). Existing rows count as `online`, without an employee.
 * No foreign key: the row is evidence and should stay unchanged even if the account is removed later.
 */
module.exports = {
  id: '0038_signatures_source',
  async up(exec) {
    await exec(`
      ALTER TABLE signatures ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'online';
      ALTER TABLE signatures ADD COLUMN IF NOT EXISTS recorded_by_user_id INTEGER;
    `);
  },
};
