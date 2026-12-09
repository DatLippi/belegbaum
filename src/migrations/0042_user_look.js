'use strict';

/**
 * Optik der Verwaltungsoberfläche je Benutzer: „leitsystem“ (Standard, farbige Bereiche) oder „klassisch“
 * (Branchenstandard). Gesetzt über `PUT /api/settings/profile`, angewendet in public/js/look.js.
 */
module.exports = {
  id: '0042_user_look',
  async up(exec) {
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS look TEXT NOT NULL DEFAULT 'leitsystem';`);
  },
};
