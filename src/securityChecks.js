'use strict';

/**
 * Security checks on server start. They only return warnings and do not block the start
 * (operation should continue with older data); the operator sees them in the log.
 */

const fs = require('fs');
const db = require('./db');
const netGuard = require('./netGuard');
const { instanceAdminEmails, registrationOpen, DEMO_EMAILS } = require('./auth');
const { sealText, openText, isSealed } = require('./secretBox');
const { validTimeZone, DEFAULT_TIMEZONE, DEV_SECRETS } = require('./utils');

/** DNS queries must not hold up the start. */
const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out')), ms).unref())]);

/** Returns a list of warnings (one sentence each with a recommendation). */
async function startupWarnings() {
  const warnings = [];

  // A typo in the time zone would silently fall back to the default – document and due dates might then be wrong.
  const tz = process.env.BELEGBAUM_TIMEZONE;
  if (tz && !validTimeZone(tz)) {
    warnings.push(`BELEGBAUM_TIMEZONE: “${tz}” is not a valid time zone – ${DEFAULT_TIMEZONE} applies. Use an IANA name such as Europe/Vienna.`);
  }

  const mail = require('./accountVerify');
  if (mail.systemMailConfigured() && !mail.systemMailSender()) {
    warnings.push('BELEGBAUM_SMTP_HOST without a sender address – mail servers refuse such mails. Set BELEGBAUM_SMTP_FROM.');
  }

  if (mail.verificationRequired() && !mail.systemMailConfigured()) {
    warnings.push('BELEGBAUM_REGISTRATION_VERIFY=1 without BELEGBAUM_SMTP_HOST – confirmation links and invitations to new addresses reach nobody. Set up the mail server of the instance.');
  }

  // Push: FCM credentials that are set but unusable silently switch push off – that should be noticed
  const pushProblem = require('./push').configProblem();
  if (pushProblem) warnings.push(pushProblem);

  // Behind a proxy every visitor would have its address, and the limits of the demo would lock out all of them together
  if (require('./demoMode').enabled() && process.env.NODE_ENV === 'production' && !process.env.BELEGBAUM_TRUST_PROXY) {
    warnings.push('BELEGBAUM_DEMO_MODE without BELEGBAUM_TRUST_PROXY – behind a reverse proxy all visitors share one limit. Set BELEGBAUM_TRUST_PROXY=1.');
  }

  // 1.6: Anyone can register an admin address that is listed but not registered yet.
  const admins = instanceAdminEmails();
  // Accounts with a spelling variant of an admin address: before the fix a way to take over (no effect today),
  // so check and clean them up – they also block the registration of the real address.
  if (admins.length) {
    const variants = await db.all('SELECT id, email FROM users WHERE lower(email) = ANY(?) AND NOT (email = ANY(?))', admins, admins);
    for (const v of variants) {
      warnings.push(
        `User #${v.id} (${v.email}) uses a spelling variant of an address from BELEGBAUM_ADMIN_EMAILS – ` +
          'possibly an attempted takeover from the time before the security update; check the account.'
      );
    }
  }
  if (registrationOpen() && process.env.NODE_ENV === 'production' && !require('./accountVerify').verificationRequired()) {
    warnings.push(
      'Open registration without mail confirmation – accounts can be created with addresses of other people. ' +
        'Set BELEGBAUM_SMTP_HOST (system mails) or close registration (BELEGBAUM_REGISTRATION=closed).'
    );
  }
  if (admins.length && registrationOpen()) {
    // Wrap a single array as a parameter – otherwise the database helper reads it as the parameter list
    const known = new Set((await db.all('SELECT email FROM users WHERE email = ANY(?)', [admins])).map((r) => r.email));
    for (const email of admins.filter((a) => !known.has(a))) {
      warnings.push(
        `BELEGBAUM_ADMIN_EMAILS: ${email} is not registered yet – whoever registers first with this address ` +
          'becomes instance admin. Create the account now or close registration (BELEGBAUM_REGISTRATION=closed).'
      );
    }
  }

  // Without BELEGBAUM_ADMIN_EMAILS the first user is instance admin (backups/restore of all tenants) – on a
  // demo instance that is the account with the publicly known password.
  if (!admins.length && !require('./demoMode').enabled()) {
    const first = await db.get('SELECT email FROM users ORDER BY id LIMIT 1');
    if (first) {
      warnings.push(
        `BELEGBAUM_ADMIN_EMAILS is empty – the instance admin is the first user (${first.email})` +
          `${DEMO_EMAILS.includes(first.email) ? ', the demo account with a publicly known password' : ''}. ` +
          'Set the admin addresses explicitly.'
      );
    }
  }

  // Without PGPASSWORD the application signs in with the substitute value "belegbaum" (src/db.js) – in production a
  // known password that nobody chose deliberately
  if (process.env.NODE_ENV === 'production' && !process.env.PGPASSWORD) {
    warnings.push(
      'PGPASSWORD is not set – the application signs in to the database with the substitute password “belegbaum”. ' +
        'Set a long password of your own for the database role (e.g. openssl rand -hex 24) and enter it in PGPASSWORD.'
    );
  }

  // A restore applies a pg_dump: with superuser rights of the app role, a manipulated dump could execute SQL with
  // superuser rights (e.g. COPY … FROM PROGRAM)
  const role = await db.get('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
  if (role && role.rolsuper) {
    warnings.push(
      'The database role of the application is a superuser – a restore and possible SQL errors would have full server rights. ' +
        'Use a role of its own without superuser rights (scripts/db-app-role.sql).'
    );
  }

  // Without a secret of its own every instance signs with the same known value (JWT can be forged, credentials
  // decrypted)
  const ownSecret = String(process.env.BELEGBAUM_SECRET || '');
  if (!ownSecret || DEV_SECRETS.includes(ownSecret) || ownSecret.length < 32) {
    warnings.push('BELEGBAUM_SECRET is missing or is a sample/short value – sessions can be forged. Set a long random value (≥ 32 characters).');
  }

  // Do not leave disabled protections (emergency exits) in operation unnoticed
  for (const [name, off] of [['BELEGBAUM_CSRF', 'off'], ['BELEGBAUM_CSP', 'off']]) {
    if (String(process.env[name] || '').trim().toLowerCase() === off) warnings.push(`${name}=${off}: the protection is switched off – use this only temporarily for troubleshooting.`);
  }
  if (process.env.NODE_ENV === 'production' && !process.env.BELEGBAUM_PUBLIC_URL) {
    warnings.push('BELEGBAUM_PUBLIC_URL is missing – links in mails (portal, invitations) and return addresses for payments are not available.');
  }
  const metrics = String(process.env.BELEGBAUM_METRICS_TOKEN || '');
  if (metrics && metrics.length < 16) warnings.push('BELEGBAUM_METRICS_TOKEN is shorter than 16 characters and is ignored – set a longer random value.');

  // Without NODE_ENV=production there is no secret requirement, no Secure/__Host cookies, no HSTS and no protected API
  // specification
  if (process.env.NODE_ENV !== 'production') {
    const secret = String(process.env.BELEGBAUM_SECRET || '');
    const publicUrl = String(process.env.BELEGBAUM_PUBLIC_URL || '');
    if (publicUrl.startsWith('https://') || (secret && secret.length >= 32)) {
      warnings.push(
        'NODE_ENV is not “production”, but the instance looks public (HTTPS address or a secret of its own) – ' +
          'without production there are no Secure cookies, no HSTS and no mandatory secret. Set NODE_ENV=production.'
      );
    }
  }

  // Migration 0017 creates the unique index on lower(email) only if there are no duplicates.
  const index = await db.get("SELECT 1 AS x FROM pg_indexes WHERE tablename='users' AND indexname='idx_users_email_lower'");
  if (!index) {
    const dup = await db.get('SELECT COUNT(*) AS n FROM (SELECT lower(email) FROM users GROUP BY lower(email) HAVING COUNT(*) > 1) d');
    warnings.push(
      `User accounts: ${dup ? dup.n : 0} email address(es) exist more than once in different upper/lower case. ` +
        'Clean up the duplicates, then run once: CREATE UNIQUE INDEX idx_users_email_lower ON users (lower(email));'
    );
  }

  // 1.7: The server no longer loads logos given as a URL/file path (SSRF/file access) – upload them again there.
  const legacyLogos = await db.all("SELECT id FROM companies WHERE logo <> '' AND logo NOT LIKE 'data:image/%' ORDER BY id");
  if (legacyLogos.length) {
    warnings.push(
      `Companies ${legacyLogos.map((r) => `#${r.id}`).join(', ')}: the logo is stored as a URL/file path and no longer appears ` +
        'in the PDF – upload it again as an image in the settings.'
    );
  }

  // 1.8: Active webhooks and SMTP servers with an internal target are blocked on delivery.
  const hooks = (await db.all('SELECT id, company_id, url FROM webhooks WHERE active=true ORDER BY id')).filter((h) => netGuard.checkUrl(h.url));
  if (hooks.length) {
    warnings.push(
      `Webhooks ${hooks.map((h) => `#${h.id} (company #${h.company_id})`).join(', ')} point to internal targets and are no longer ` +
        'delivered – change the target or allow it on purpose with BELEGBAUM_OUTBOUND_ALLOW.'
    );
  }
  const { invalid } = netGuard.blockList();
  if (invalid.length) warnings.push(`BELEGBAUM_OUTBOUND_BLOCK: ${invalid.join(', ')} is not an IP address or network and blocks nothing.`);
  const smtp = await db.all("SELECT id, smtp_host FROM companies WHERE smtp_host <> '' ORDER BY id");
  const blocked = [];
  await Promise.all(
    smtp.map(async (c) => {
      try {
        await withTimeout(netGuard.resolvePublic(c.smtp_host), 3000);
      } catch (e) {
        if (e.status === 400) blocked.push(`#${c.id} (${c.smtp_host})`); // DNS errors and the like are not a finding here
      }
    })
  );
  if (blocked.length) {
    warnings.push(
      `SMTP servers of the companies ${blocked.sort().join(', ')} are in the internal network – sending is blocked ` +
        'until they are allowed with BELEGBAUM_OUTBOUND_ALLOW.'
    );
  }

  // 3.14: In the container the process does not run as root – attachments/backups must be writable all the same
  const backup = require('./backup');
  const readOnly = [backup.uploadDir(), backup.backupDir()].filter((dir) => {
    try {
      if (fs.existsSync(dir)) fs.accessSync(dir, fs.constants.W_OK);
      return false;
    } catch (_) {
      return true;
    }
  });
  if (readOnly.length) {
    warnings.push(
      `The server cannot write to the folder ${readOnly.join(', ')} – attachments or backups fail. ` +
        'Adjust the rights (Docker: `docker compose run --rm --user root belegbaum chown -R node:node /app/data`).'
    );
  }

  // 2.9: Encrypted credentials that can no longer be opened (BELEGBAUM_SECRET changed?)
  const unreadable = (value) => isSealed(value) && !openText(value);
  const lockedOut = (await db.all(`SELECT email, totp_secret FROM users WHERE totp_enabled AND totp_secret LIKE 'v1:%'`))
    .filter((u) => unreadable(u.totp_secret))
    .map((u) => u.email);
  if (lockedOut.length) {
    warnings.push(
      `The 2FA secret of ${lockedOut.sort().join(', ')} cannot be decrypted (BELEGBAUM_SECRET changed?) – ` +
        'signing in is impossible. Bring back the old secret or reset 2FA with `node scripts/reset-2fa.js <email>`.'
    );
  }
  const smtpBroken = (await db.all(`SELECT id, smtp_pass FROM companies WHERE smtp_pass LIKE 'v1:%'`))
    .filter((c) => unreadable(c.smtp_pass))
    .map((c) => c.id);
  if (smtpBroken.length) {
    warnings.push(
      `The SMTP password of the companies ${smtpBroken.join(', ')} cannot be decrypted (BELEGBAUM_SECRET changed?) – ` +
        'enter it again in the email settings.'
    );
  }

  return warnings;
}

/** Stored credentials that are encrypted. */
const SEALED_COLUMNS = [
  ['users', 'totp_secret'],
  ['companies', 'smtp_pass'],
  ['companies', 'stripe_secret'],
  ['companies', 'stripe_webhook_secret'],
  ['webhooks', 'secret'],
];

/**
 * Encrypt credentials from the time before encryption (plain text) retroactively.
 * Only with an explicitly set BELEGBAUM_SECRET – values encrypted with the development key would be unreadable after
 * a secret is set later. The UPDATE only takes effect while the value is still the same plain text
 * (safe with instances starting in parallel). Readers accept both forms (`openText`).
 * @returns {Promise<number>} number of encrypted values
 */
async function sealLegacySecrets(env = process.env) {
  if (!env.BELEGBAUM_SECRET) return 0;
  let sealed = 0;
  for (const [table, col] of SEALED_COLUMNS) {
    const rows = await db.all(`SELECT id, ${col} AS v FROM ${table} WHERE ${col} IS NOT NULL AND ${col} <> '' AND ${col} NOT LIKE 'v1:%'`);
    for (const r of rows) {
      sealed += (await db.run(`UPDATE ${table} SET ${col}=? WHERE id=? AND ${col}=?`, sealText(r.v), r.id, r.v)).changes;
    }
  }
  return sealed;
}

/** Write warnings to the log; errors here must never prevent the start. */
async function logStartupWarnings(logger = console) {
  try {
    const sealed = await sealLegacySecrets();
    if (sealed) logger.log(`  🔒 ${sealed} stored credentials (plain text) encrypted.`);
  } catch (e) {
    logger.warn(`  ⚠ Encrypting stored credentials failed: ${e.message}`);
  }
  try {
    for (const w of await startupWarnings()) logger.warn(`  ⚠ ${w}`);
  } catch (e) {
    logger.warn(`  ⚠ Security check on start failed: ${e.message}`);
  }
}

module.exports = { startupWarnings, logStartupWarnings, sealLegacySecrets };
