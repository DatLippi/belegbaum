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
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Zeitüberschreitung')), ms).unref())]);

/** Returns a list of warnings (in German, one sentence each with a recommendation). */
async function startupWarnings() {
  const warnings = [];

  // A typo in the time zone would silently fall back to the default – document and due dates might then be wrong.
  const tz = process.env.BELEGBAUM_TIMEZONE;
  if (tz && !validTimeZone(tz)) {
    warnings.push(`BELEGBAUM_TIMEZONE: „${tz}“ ist keine gültige Zeitzone – es gilt ${DEFAULT_TIMEZONE}. IANA-Namen wie Europe/Vienna verwenden.`);
  }

  // Push: FCM credentials that are set but unusable silently switch push off – that should be noticed
  const pushProblem = require('./push').configProblem();
  if (pushProblem) warnings.push(pushProblem);

  // 1.6: Anyone can register an admin address that is listed but not registered yet.
  const admins = instanceAdminEmails();
  // Accounts with a spelling variant of an admin address: before the fix a way to take over (no effect today),
  // so check and clean them up – they also block the registration of the real address.
  if (admins.length) {
    const variants = await db.all('SELECT id, email FROM users WHERE lower(email) = ANY(?) AND NOT (email = ANY(?))', admins, admins);
    for (const v of variants) {
      warnings.push(
        `Benutzer #${v.id} (${v.email}) nutzt eine Schreibvariante einer Adresse aus BELEGBAUM_ADMIN_EMAILS – ` +
          'möglicher Übernahmeversuch aus der Zeit vor dem Sicherheitsupdate; Konto prüfen.'
      );
    }
  }
  if (registrationOpen() && process.env.NODE_ENV === 'production' && !require('./accountVerify').verificationRequired()) {
    warnings.push(
      'Offene Registrierung ohne Mail-Bestätigung – Konten lassen sich mit fremden Adressen anlegen. ' +
        'BELEGBAUM_SMTP_HOST (Systemmails) setzen oder die Registrierung schließen (BELEGBAUM_REGISTRATION=closed).'
    );
  }
  if (admins.length && registrationOpen()) {
    // Wrap a single array as a parameter – otherwise the database helper reads it as the parameter list
    const known = new Set((await db.all('SELECT email FROM users WHERE email = ANY(?)', [admins])).map((r) => r.email));
    for (const email of admins.filter((a) => !known.has(a))) {
      warnings.push(
        `BELEGBAUM_ADMIN_EMAILS: ${email} ist noch nicht registriert – wer sich zuerst mit dieser Adresse registriert, ` +
          'wird Instanz-Admin. Konto jetzt anlegen oder die Registrierung schließen (BELEGBAUM_REGISTRATION=closed).'
      );
    }
  }

  // Without BELEGBAUM_ADMIN_EMAILS the first user is instance admin (backups/restore of all tenants) – on a
  // demo instance that is the account with the publicly known password.
  if (!admins.length) {
    const first = await db.get('SELECT email FROM users ORDER BY id LIMIT 1');
    if (first) {
      warnings.push(
        `BELEGBAUM_ADMIN_EMAILS ist leer – Instanz-Admin ist der erste Benutzer (${first.email})` +
          `${DEMO_EMAILS.includes(first.email) ? ', das Demo-Konto mit öffentlich bekanntem Passwort' : ''}. ` +
          'Admin-Adressen ausdrücklich setzen.'
      );
    }
  }

  // Without PGPASSWORD the application signs in with the substitute value "belegbaum" (src/db.js) – in production a
  // known password that nobody chose deliberately
  if (process.env.NODE_ENV === 'production' && !process.env.PGPASSWORD) {
    warnings.push(
      'PGPASSWORD ist nicht gesetzt – die Anwendung meldet sich mit dem Ersatzpasswort „belegbaum“ an der Datenbank an. ' +
        'Eigenes, langes Passwort für die Datenbankrolle setzen (z. B. openssl rand -hex 24) und in PGPASSWORD eintragen.'
    );
  }

  // A restore applies a pg_dump: with superuser rights of the app role, a manipulated dump could execute SQL with
  // superuser rights (e.g. COPY … FROM PROGRAM)
  const role = await db.get('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
  if (role && role.rolsuper) {
    warnings.push(
      'Die Datenbankrolle der Anwendung ist Superuser – Restore und mögliche SQL-Fehler hätten volle Server-Rechte. ' +
        'Eigene Rolle ohne Superuser verwenden (scripts/db-app-role.sql).'
    );
  }

  // Without a secret of its own every instance signs with the same known value (JWT can be forged, credentials
  // decrypted)
  const ownSecret = String(process.env.BELEGBAUM_SECRET || '');
  if (!ownSecret || DEV_SECRETS.includes(ownSecret) || ownSecret.length < 32) {
    warnings.push('BELEGBAUM_SECRET fehlt oder ist ein Beispiel-/Kurzwert – Sitzungen sind fälschbar. Langen Zufallswert (≥ 32 Zeichen) setzen.');
  }

  // Do not leave disabled protections (emergency exits) in operation unnoticed
  for (const [name, off] of [['BELEGBAUM_CSRF', 'off'], ['BELEGBAUM_CSP', 'off']]) {
    if (String(process.env[name] || '').trim().toLowerCase() === off) warnings.push(`${name}=${off}: Schutz ist abgeschaltet – nur vorübergehend zur Fehlersuche verwenden.`);
  }
  if (process.env.NODE_ENV === 'production' && !process.env.BELEGBAUM_PUBLIC_URL) {
    warnings.push('BELEGBAUM_PUBLIC_URL fehlt – Links in Mails (Portal, Einladungen) und Zahlungs-Rückkehradressen sind nicht verfügbar.');
  }
  const metrics = String(process.env.BELEGBAUM_METRICS_TOKEN || '');
  if (metrics && metrics.length < 16) warnings.push('BELEGBAUM_METRICS_TOKEN ist kürzer als 16 Zeichen und wird ignoriert – längeren Zufallswert setzen.');

  // Without NODE_ENV=production there is no secret requirement, no Secure/__Host cookies, no HSTS and no protected API
  // specification
  if (process.env.NODE_ENV !== 'production') {
    const secret = String(process.env.BELEGBAUM_SECRET || '');
    const publicUrl = String(process.env.BELEGBAUM_PUBLIC_URL || '');
    if (publicUrl.startsWith('https://') || (secret && secret.length >= 32)) {
      warnings.push(
        'NODE_ENV ist nicht „production“, die Instanz wirkt aber öffentlich (HTTPS-Adresse bzw. eigenes Secret) – ' +
          'ohne production fehlen Secure-Cookies, HSTS und die Secret-Pflicht. NODE_ENV=production setzen.'
      );
    }
  }

  // Migration 0017 creates the unique index on lower(email) only if there are no duplicates.
  const index = await db.get("SELECT 1 AS x FROM pg_indexes WHERE tablename='users' AND indexname='idx_users_email_lower'");
  if (!index) {
    const dup = await db.get('SELECT COUNT(*) AS n FROM (SELECT lower(email) FROM users GROUP BY lower(email) HAVING COUNT(*) > 1) d');
    warnings.push(
      `Benutzerkonten: ${dup ? dup.n : 0} E-Mail-Adresse(n) existieren mehrfach in unterschiedlicher Groß-/Kleinschreibung. ` +
        'Dubletten bereinigen, dann einmalig ausführen: CREATE UNIQUE INDEX idx_users_email_lower ON users (lower(email));'
    );
  }

  // 1.7: The server no longer loads logos given as a URL/file path (SSRF/file access) – upload them again there.
  const legacyLogos = await db.all("SELECT id FROM companies WHERE logo <> '' AND logo NOT LIKE 'data:image/%' ORDER BY id");
  if (legacyLogos.length) {
    warnings.push(
      `Firmen ${legacyLogos.map((r) => `#${r.id}`).join(', ')}: Logo ist als URL/Dateipfad hinterlegt und erscheint nicht mehr ` +
        'im PDF – bitte in den Einstellungen als Bild neu hochladen.'
    );
  }

  // 1.8: Active webhooks and SMTP servers with an internal target are blocked on delivery.
  const hooks = (await db.all('SELECT id, company_id, url FROM webhooks WHERE active=true ORDER BY id')).filter((h) => netGuard.checkUrl(h.url));
  if (hooks.length) {
    warnings.push(
      `Webhooks ${hooks.map((h) => `#${h.id} (Firma #${h.company_id})`).join(', ')} zeigen auf interne Ziele und werden nicht ` +
        'mehr zugestellt – Ziel ändern oder bewusst per BELEGBAUM_OUTBOUND_ALLOW freigeben.'
    );
  }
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
      `SMTP-Server der Firmen ${blocked.sort().join(', ')} liegen im internen Netz – Versand wird blockiert, ` +
        'bis sie per BELEGBAUM_OUTBOUND_ALLOW freigegeben sind.'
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
      `Verzeichnis ${readOnly.join(', ')} ist für den Server nicht schreibbar – Anhänge bzw. Backups schlagen fehl. ` +
        'Rechte anpassen (Docker: `docker compose run --rm --user root belegbaum chown -R node:node /app/data`).'
    );
  }

  // 2.9: Encrypted credentials that can no longer be opened (BELEGBAUM_SECRET changed?)
  const unreadable = (value) => isSealed(value) && !openText(value);
  const lockedOut = (await db.all(`SELECT email, totp_secret FROM users WHERE totp_enabled AND totp_secret LIKE 'v1:%'`))
    .filter((u) => unreadable(u.totp_secret))
    .map((u) => u.email);
  if (lockedOut.length) {
    warnings.push(
      `2FA-Secret von ${lockedOut.sort().join(', ')} ist nicht entschlüsselbar (BELEGBAUM_SECRET geändert?) – ` +
        'Anmeldung unmöglich. Altes Secret wiederherstellen oder 2FA mit `node scripts/reset-2fa.js <email>` zurücksetzen.'
    );
  }
  const smtpBroken = (await db.all(`SELECT id, smtp_pass FROM companies WHERE smtp_pass LIKE 'v1:%'`))
    .filter((c) => unreadable(c.smtp_pass))
    .map((c) => c.id);
  if (smtpBroken.length) {
    warnings.push(
      `SMTP-Passwort der Firmen ${smtpBroken.join(', ')} ist nicht entschlüsselbar (BELEGBAUM_SECRET geändert?) – ` +
        'bitte in den E-Mail-Einstellungen neu eintragen.'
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
    if (sealed) logger.log(`  🔒 ${sealed} gespeicherte Zugangsdaten (Klartext) verschlüsselt.`);
  } catch (e) {
    logger.warn(`  ⚠ Verschlüsseln gespeicherter Zugangsdaten fehlgeschlagen: ${e.message}`);
  }
  try {
    for (const w of await startupWarnings()) logger.warn(`  ⚠ ${w}`);
  } catch (e) {
    logger.warn(`  ⚠ Sicherheitsprüfung beim Start fehlgeschlagen: ${e.message}`);
  }
}

module.exports = { startupWarnings, logStartupWarnings, sealLegacySecrets };
