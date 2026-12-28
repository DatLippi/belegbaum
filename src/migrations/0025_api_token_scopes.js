'use strict';

/**
 * Rights per API token: `scopes` = module → none/read/write. NULL = rights of the creator (previous behaviour).
 * What takes effect per module is the minimum of the creator's rights and the token's rights.
 */
module.exports = {
  id: '0025_api_token_scopes',
  async up(exec) {
    await exec(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS scopes JSONB;`);
  },
};
