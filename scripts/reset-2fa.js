'use strict';

/**
 * Emergency: reset a user's two-factor sign-in – e.g. if the secret can no longer be decrypted after a change of
 * BELEGBAUM_SECRET, or the device is lost.
 * Also ends all sessions of the user and logs the event in each of their companies (GoBD chain).
 *
 * With `--passkeys` it also removes all passkeys of the account (device stolen, password not known either).
 *
 *   node scripts/reset-2fa.js <email> [--passkeys]
 */
const db = require('../src/db');
const { log, normalizeEmail } = require('../src/utils');

async function main() {
  const args = process.argv.slice(2);
  const withPasskeys = args.includes('--passkeys');
  const email = normalizeEmail(args.find((a) => !a.startsWith('--')) || '');
  if (!email) {
    console.error('Usage: node scripts/reset-2fa.js <email> [--passkeys]');
    return 2;
  }
  await db.init();
  // One transaction: a sign-in with a stolen device cannot slip in between the two steps
  const { user, removed } = await db.tx(async (t) => {
    const row = await t.get(
      `UPDATE users SET totp_enabled=false, totp_secret=NULL, totp_last_step=NULL, token_version=token_version+1
       WHERE lower(email)=? RETURNING id, email`,
      email
    );
    const gone = row && withPasskeys ? await t.all('DELETE FROM passkeys WHERE user_id=? RETURNING id', row.id) : [];
    return { user: row, removed: gone.length };
  });
  if (!user) {
    console.error(`No user with the email address ${email}.`);
    return 1;
  }
  const companies = await db.all('SELECT company_id FROM company_users WHERE user_id=?', user.id);
  for (const c of companies) {
    await log(c.company_id, null, 'user', user.id, '2fa_disabled', `Zwei-Faktor-Authentifizierung von ${user.email} durch den Betreiber zurückgesetzt`);
    if (removed) await log(c.company_id, null, 'user', user.id, 'passkey_removed', `Alle Passkeys von ${user.email} durch den Betreiber entfernt (${removed})`);
  }
  console.log(`2FA for ${user.email} reset${withPasskeys ? `, passkeys removed: ${removed}` : ''}; all sessions ended.`);
  return 0;
}

main()
  .then((code) => db.pool.end().then(() => process.exit(code)))
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
