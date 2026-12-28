'use strict';

/**
 * Security hardening (security audit).
 *
 * - `users.token_version`: is in the login JWT as `tv`; raising it ends all sessions of a user
 *   (password changed, 2FA on/off, "sign out everywhere"). Existing tokens without `tv` count as version 0.
 * - `users.totp_last_step` / `clients.portal_totp_last_step`: last TOTP time step used up
 *   (protection against using the same code again).
 * - Unique index on `lower(users.email)`: only if there are no duplicates that differ in upper/lower case.
 *   Existing addresses are deliberately NOT rewritten – a variant such as `ADMIN@…` must not become the
 *   admin address after the fact. The application additionally checks duplicates via `lower(email)`;
 *   `src/securityChecks.js` warns on start if the index is missing.
 */
module.exports = {
  id: '0017_security_hardening',
  async up(exec) {
    await exec(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_totp_last_step BIGINT;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM users GROUP BY lower(email) HAVING COUNT(*) > 1) THEN
          CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));
        END IF;
      END
      $$;
    `);
  },
};
