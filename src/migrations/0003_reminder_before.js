'use strict';

/** Payment reminders before the due date (configurable per company). */
module.exports = {
  id: '0003_reminder_before',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS reminder_before_enabled BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS reminder_before_days INTEGER NOT NULL DEFAULT 3;
    `);
  },
};
