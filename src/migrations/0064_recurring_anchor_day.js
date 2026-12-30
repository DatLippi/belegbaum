'use strict';

/**
 * Intended day of the month of a recurring template. Without it a template for the 31st lost its day in the first shorter
 * month. NULL = the day of `next_run_date`; the next run fills it in (`src/recurrence.js`). Dates of templates stay as they are.
 */
module.exports = {
  id: '0064_recurring_anchor_day',
  async up(exec) {
    for (const table of ['recurring_invoices', 'recurring_quotes', 'recurring_expenses']) {
      await exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS anchor_day SMALLINT CHECK (anchor_day BETWEEN 1 AND 31);`);
    }
  },
};
