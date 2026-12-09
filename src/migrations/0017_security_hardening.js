'use strict';

/**
 * Sicherheits-Härtung (Sicherheitsaudit).
 *
 * - `users.token_version`: steht als `tv` im Login-JWT; Erhöhen beendet alle Sitzungen eines Benutzers
 *   (Passwort geändert, 2FA an/aus, „überall abmelden“). Bestehende Tokens ohne `tv` gelten als Version 0.
 * - `users.totp_last_step` / `clients.portal_totp_last_step`: zuletzt verbrauchter TOTP-Zeitschritt
 *   (Schutz gegen erneutes Verwenden desselben Codes).
 * - Eindeutiger Index auf `lower(users.email)`: nur, wenn es keine Groß-/Kleinschreibungs-Dubletten gibt.
 *   Bestehende Adressen werden bewusst NICHT umgeschrieben – eine Variante wie `ADMIN@…` darf nicht
 *   nachträglich zur Admin-Adresse werden. Die Anwendung prüft Dubletten zusätzlich per `lower(email)`;
 *   `src/securityChecks.js` warnt beim Start, falls der Index fehlt.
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
