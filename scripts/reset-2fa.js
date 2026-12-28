'use strict';

/**
 * Emergency: reset a user's two-factor sign-in – e.g. if the secret can no longer be decrypted after a change of
 * BELEGBAUM_SECRET, or the device is lost.
 * Also ends all sessions of the user and logs the event in each of their companies (GoBD chain).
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
