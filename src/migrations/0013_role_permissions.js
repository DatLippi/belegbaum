'use strict';

/**
 * Feinere Rechte pro Modul: Einzel-Overrides je Mitgliedschaft
 * (JSONB Modul → 'none'|'read'|'write'; NULL = Rollen-Preset, siehe `src/permissions.js`).
 */
module.exports = {
  id: '0013_role_permissions',
  async up(exec) {
    await exec(`
      ALTER TABLE company_users ADD COLUMN IF NOT EXISTS permissions JSONB NULL;
    `);
  },
};
