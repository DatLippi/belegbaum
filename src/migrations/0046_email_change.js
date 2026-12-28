'use strict';

/**
 * Change of the user's own email address only after confirmation (security audit 2026-12-09, finding 4): the one-time
 * link is in `user_tokens` (purpose `email_change`), the new address next to it until the link is redeemed.
 */
module.exports = {
  id: '0046_email_change',
  async up(exec) {
    await exec(`ALTER TABLE user_tokens ADD COLUMN IF NOT EXISTS new_email TEXT NULL;`);
  },
};
