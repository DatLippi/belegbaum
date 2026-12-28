'use strict';

/**
 * Period lock only forwards (GoBD finalisation).
 *
 * - `companies.lock_date_set_at`: time of the last move forward. Within 24 hours the owner may correct
 *   a typo (with a reason, logged), after that the lock is final.
 * - `companies.lock_date_prev`: the lock that was already final before – a correction must never go back beyond it.
 *
 * Existing locks have no time and therefore count as final at once.
 */
module.exports = {
  id: '0018_lock_date_guard',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_date_set_at TIMESTAMPTZ;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_date_prev DATE;
    `);
  },
};
