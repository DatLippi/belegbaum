'use strict';

/**
 * Look of the administration interface per user: "leitsystem" (default, coloured areas) or "klassisch"
 * (industry standard). Set via `PUT /api/settings/profile`, applied in public/js/look.js.
 */
module.exports = {
  id: '0042_user_look',
  async up(exec) {
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS look TEXT NOT NULL DEFAULT 'leitsystem';`);
  },
};
