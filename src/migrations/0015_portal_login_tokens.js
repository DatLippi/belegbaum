'use strict';

/**
 * Einmal-Token für das Kundenportal: Einladungen (7 Tage) und Anmeldelinks per E-Mail (15 Minuten).
 * Gespeichert wird ausschließlich der SHA-256-Hash des Tokens; der Klartext steht nur in der E-Mail.
 * `used_at` markiert eingelöste bzw. durch eine neuere Einladung/Anmeldung entwertete Token.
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
