'use strict';

/**
 * Legt ein Konto mit eigener Firma an – für Instanzen mit geschlossener Registrierung (BELEGBAUM_REGISTRATION=closed).
 * Ohne Passwort-Argument wird ein zufälliges Passwort erzeugt und einmal ausgegeben; die Person ändert es nach der
 * ersten Anmeldung unter „Profil“.
 *
 *   node scripts/konto-anlegen.js <email> [name] [passwort]
 *
 * Im Docker-Betrieb: `deploy/belegbaum-host konto <instanz> <email> [name]`.
 */
const crypto = require('crypto');
const db = require('../src/db');
const { register } = require('../src/auth');
const { normalizeEmail } = require('../src/utils');

async function main() {
  const email = normalizeEmail(process.argv[2] || '');
  const name = process.argv[3] || '';
  const password = process.argv[4] || crypto.randomBytes(15).toString('base64url');
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
    console.error('Aufruf: node scripts/konto-anlegen.js <email> [name] [passwort]');
    return 2;
  }
  await db.init();
  await register(email, password, name);
  console.log(`Konto angelegt: ${email}`);
  if (!process.argv[4]) console.log(`Passwort:       ${password}`);
  return 0;
}

main()
  .then(async (code) => {
    await db.pool.end();
    process.exit(code);
  })
  .catch(async (e) => {
    console.error('Konto anlegen fehlgeschlagen:', e.message);
    await db.pool.end().catch(() => {});
    process.exit(1);
  });
