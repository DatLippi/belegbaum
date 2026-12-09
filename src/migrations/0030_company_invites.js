'use strict';

/**
 * Einladungen ins Team: Bestehende Konten werden nicht mehr direkt eingetragen, sondern bekommen eine Einladung,
 * die der Kontoinhaber mit dem Link (Token nur als SHA-256 gespeichert) selbst annimmt.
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
