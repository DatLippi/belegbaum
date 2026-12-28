'use strict';

/**
 * Invitations to the team: existing accounts are no longer added directly but get an invitation that the
 * account holder accepts themselves with the link (token stored only as SHA-256).
 */
module.exports = {
  id: '0030_company_invites',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS company_invites (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        role TEXT NOT NULL,
        permissions JSONB NULL,
        token_hash TEXT NOT NULL UNIQUE,
        invited_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        expires_at TIMESTAMP NOT NULL,
        accepted_at TIMESTAMP NULL,
        accepted_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS company_invites_company ON company_invites (company_id);
    `);
  },
};
