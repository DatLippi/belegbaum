'use strict';

/**
 * Customer portal: optional two-factor sign-in (TOTP) and revocation of sessions.
 * - `portal_totp_secret`: encrypted with `secretBox.seal`, never delivered.
 * - `portal_token_version`: is in the portal JWT as `tv`; raising it ends all running sessions
 *   (2FA on/off, password set/changed, access disabled, "sign out everywhere").
 */
module.exports = {
  id: '0016_portal_2fa',
  async up(exec) {
    await exec(`
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_totp_secret TEXT;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_totp_enabled BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_token_version INTEGER NOT NULL DEFAULT 0;
    `);
  },
};
