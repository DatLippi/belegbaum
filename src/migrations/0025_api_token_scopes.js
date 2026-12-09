'use strict';

/**
 * Rechte je API-Token: `scopes` = Modul → none/read/write. NULL = Rechte des Erstellers (bisheriges Verhalten).
 * Wirksam ist je Modul das Minimum aus Ersteller-Rechten und Token-Rechten.
 */
module.exports = {
  id: '0025_api_token_scopes',
  async up(exec) {
    await exec(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS scopes JSONB;`);
  },
};
