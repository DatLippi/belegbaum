'use strict';

/**
 * One-time tokens for the customer portal: invitations (7 days) and sign-in links by email (15 minutes).
 * Only the SHA-256 hash of the token is stored; the plain text is only in the email.
 * `used_at` marks tokens that were redeemed or invalidated by a newer invitation/sign-in.
 */
module.exports = {
  id: '0015_portal_login_tokens',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS portal_login_tokens (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL CHECK (purpose IN ('invite', 'magic')),
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_portal_login_tokens_client ON portal_login_tokens (client_id, purpose);
    `);
  },
};
