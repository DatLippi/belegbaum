'use strict';

/**
 * Notfall: Zwei-Faktor-Anmeldung eines Benutzers zurücksetzen – z. B. wenn das Secret nach einem Wechsel von
 * BELEGBAUM_SECRET nicht mehr entschlüsselt werden kann oder das Gerät verloren ist.
 * Beendet zugleich alle Sitzungen des Benutzers und protokolliert den Vorgang in jeder seiner Firmen (GoBD-Kette).
 *
 *   node scripts/reset-2fa.js <email>
 */
const db = require('../src/db');
const { log, normalizeEmail } = require('../src/utils');

async function main() {
  const email = normalizeEmail(process.argv[2] || '');
  if (!email) {
    console.error('Aufruf: node scripts/reset-2fa.js <email>');
    return 2;
  }
  await db.init();
  const user = await db.get(
    `UPDATE users SET totp_enabled=false, totp_secret=NULL, totp_last_step=NULL, token_version=token_version+1
     WHERE lower(email)=? RETURNING id, email`,
    email
  );
  if (!user) {
    console.error(`Kein Benutzer mit der E-Mail-Adresse ${email}.`);
    return 1;
  }
  const companies = await db.all('SELECT company_id FROM company_users WHERE user_id=?', user.id);
  for (const c of companies) {
    await log(c.company_id, null, 'user', user.id, '2fa_disabled', `Zwei-Faktor-Authentifizierung von ${user.email} durch den Betreiber zurückgesetzt`);
  }
  console.log(`2FA für ${user.email} zurückgesetzt; alle Sitzungen beendet.`);
  return 0;
}

main()
  .then((code) => db.pool.end().then(() => process.exit(code)))
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
