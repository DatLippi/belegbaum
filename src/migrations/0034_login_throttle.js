'use strict';

/**
 * Login-Sperren dauerhaft: Fehlversuche und Sperren überstehen Neustarts bzw. Absturzschleifen und gelten
 * für alle Instanzen. Schlüssel nur als SHA-256 (E-Mail-Hash + IP bzw. Konto), keine Klartext-Adressen.
 */
module.exports = {
  id: '0034_login_throttle',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS login_throttle (
        key_hash TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS login_throttle_last_seen ON login_throttle (last_seen);
    `);
  },
};
