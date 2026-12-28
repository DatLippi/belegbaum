'use strict';

/**
 * Finer rights per module: individual overrides per membership
 * (JSONB module → 'none'|'read'|'write'; NULL = role preset, see `src/permissions.js`).
 */
module.exports = {
  id: '0013_role_permissions',
  async up(exec) {
    await exec(`
      ALTER TABLE company_users ADD COLUMN IF NOT EXISTS permissions JSONB NULL;
    `);
  },
};
