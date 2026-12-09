'use strict';

/**
 * Sicherheitsprüfungen beim Serverstart. Sie liefern nur Warnungen und blockieren den Start nicht
 * (Betrieb soll bei Altbeständen weiterlaufen); der Betreiber sieht sie im Log.
 */

const fs = require('fs');
const db = require('./db');
const netGuard = require('./netGuard');
const { instanceAdminEmails, registrationOpen, DEMO_EMAILS } = require('./auth');
const { sealText, openText, isSealed } = require('./secretBox');
const { validTimeZone, DEFAULT_TIMEZONE, DEV_SECRETS } = require('./utils');

/** DNS-Abfragen beim Start dürfen ihn nicht aufhalten. */
const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Zeitüberschreitung')), ms).unref())]);

/** Liefert eine Liste von Warnungen (deutsch, je ein Satz mit Handlungsempfehlung). */
async function startupWarnings() {
  const warnings = [];

  // Ein Tippfehler in der Zeitzone fiele still auf die Vorgabe zurück – Beleg- und Fälligkeitsdaten wären dann ggf. falsch.
  const tz = process.env.BELEGBAUM_TIMEZONE;
  if (tz && !validTimeZone(tz)) {
    warnings.push(`BELEGBAUM_TIMEZONE: „${tz}“ ist keine gültige Zeitzone – es gilt ${DEFAULT_TIMEZONE}. IANA-Namen wie Europe/Vienna verwenden.`);
  }

  // Push: ein gesetzter, aber unbrauchbarer FCM-Zugang schaltet Push still ab – das soll auffallen
  const pushProblem = require('./push').configProblem();
  if (pushProblem) warnings.push(pushProblem);

  // 1.6: Eine eingetragene, aber noch nicht registrierte Admin-Adresse kann jede Person registrieren.
  const admins = instanceAdminEmails();
  // Konten mit einer Schreibvariante einer Admin-Adresse: vor dem Fix ein Weg zur Übernahme (heute wirkungslos),
  // daher prüfen und bereinigen – sie blockieren außerdem die Registrierung der echten Adresse.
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
    // Einzelnes Array als Parameter einpacken – sonst liest der DB-Helfer es als Parameterliste
    const known = new Set((await db.all('SELECT email FROM users WHERE email = ANY(?)', [admins])).map((r) => r.email));
    for (const email of admins.filter((a) => !known.has(a))) {
      warnings.push(
        `BELEGBAUM_ADMIN_EMAILS: ${email} ist noch nicht registriert – wer sich zuerst mit dieser Adresse registriert, ` +
          'wird Instanz-Admin. Konto jetzt anlegen oder die Registrierung schließen (BELEGBAUM_REGISTRATION=closed).'
      );
    }
  }

  // Ohne BELEGBAUM_ADMIN_EMAILS ist der erste Benutzer Instanz-Admin (Backups/Restore aller Mandanten) – bei einer
  // Demo-Instanz das Konto mit öffentlich bekanntem Passwort.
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

  // Ohne PGPASSWORD meldet sich die Anwendung mit dem Ersatzwert „belegbaum“ an (src/db.js) – in Produktion ein
  // bekanntes Passwort, das niemand bewusst gewählt hat
  if (process.env.NODE_ENV === 'production' && !process.env.PGPASSWORD) {
    warnings.push(
      'PGPASSWORD ist nicht gesetzt – die Anwendung meldet sich mit dem Ersatzpasswort „belegbaum“ an der Datenbank an. ' +
        'Eigenes, langes Passwort für die Datenbankrolle setzen (z. B. openssl rand -hex 24) und in PGPASSWORD eintragen.'
    );
  }

  // Restore spielt einen pg_dump ein: mit Superuser-Rechten der App-Rolle könnte ein manipulierter Dump SQL mit
  // Superuser-Rechten ausführen (z. B. COPY … FROM PROGRAM)
  const role = await db.get('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
  if (role && role.rolsuper) {
    warnings.push(
      'Die Datenbankrolle der Anwendung ist Superuser – Restore und mögliche SQL-Fehler hätten volle Server-Rechte. ' +
        'Eigene Rolle ohne Superuser verwenden (scripts/db-app-role.sql).'
    );
  }

  // Ohne eigenes Secret signieren alle Instanzen mit demselben bekannten Wert (JWT fälschbar, Zugangsdaten entschlüsselbar)
  const ownSecret = String(process.env.BELEGBAUM_SECRET || '');
  if (!ownSecret || DEV_SECRETS.includes(ownSecret) || ownSecret.length < 32) {
    warnings.push('BELEGBAUM_SECRET fehlt oder ist ein Beispiel-/Kurzwert – Sitzungen sind fälschbar. Langen Zufallswert (≥ 32 Zeichen) setzen.');
  }

  // Abgeschaltete Schutzmechanismen (Notausgänge) nicht unbemerkt in Betrieb lassen
  for (const [name, off] of [['BELEGBAUM_CSRF', 'off'], ['BELEGBAUM_CSP', 'off']]) {
    if (String(process.env[name] || '').trim().toLowerCase() === off) warnings.push(`${name}=${off}: Schutz ist abgeschaltet – nur vorübergehend zur Fehlersuche verwenden.`);
  }
  if (process.env.NODE_ENV === 'production' && !process.env.BELEGBAUM_PUBLIC_URL) {
    warnings.push('BELEGBAUM_PUBLIC_URL fehlt – Links in Mails (Portal, Einladungen) und Zahlungs-Rückkehradressen sind nicht verfügbar.');
  }
  const metrics = String(process.env.BELEGBAUM_METRICS_TOKEN || '');
  if (metrics && metrics.length < 16) warnings.push('BELEGBAUM_METRICS_TOKEN ist kürzer als 16 Zeichen und wird ignoriert – längeren Zufallswert setzen.');

  // Ohne NODE_ENV=production entfallen Secret-Pflicht, Secure-/__Host-Cookies, HSTS und die geschützte API-Spezifikation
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

  // Migration 0017 legt den eindeutigen Index auf lower(email) nur ohne Dubletten an.
  const index = await db.get("SELECT 1 AS x FROM pg_indexes WHERE tablename='users' AND indexname='idx_users_email_lower'");
  if (!index) {
    const dup = await db.get('SELECT COUNT(*) AS n FROM (SELECT lower(email) FROM users GROUP BY lower(email) HAVING COUNT(*) > 1) d');
    warnings.push(
      `Benutzerkonten: ${dup ? dup.n : 0} E-Mail-Adresse(n) existieren mehrfach in unterschiedlicher Groß-/Kleinschreibung. ` +
        'Dubletten bereinigen, dann einmalig ausführen: CREATE UNIQUE INDEX idx_users_email_lower ON users (lower(email));'
    );
  }

  // 1.7: Logos als URL/Dateipfad lädt der Server nicht mehr (SSRF/Dateizugriff) – dort neu hochladen.
  const legacyLogos = await db.all("SELECT id FROM companies WHERE logo <> '' AND logo NOT LIKE 'data:image/%' ORDER BY id");
  if (legacyLogos.length) {
    warnings.push(
      `Firmen ${legacyLogos.map((r) => `#${r.id}`).join(', ')}: Logo ist als URL/Dateipfad hinterlegt und erscheint nicht mehr ` +
        'im PDF – bitte in den Einstellungen als Bild neu hochladen.'
    );
  }

  // 1.8: Aktive Webhooks und SMTP-Server mit internem Ziel werden bei der Zustellung blockiert.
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
        if (e.status === 400) blocked.push(`#${c.id} (${c.smtp_host})`); // DNS-Fehler o. Ä. sind hier kein Befund
      }
    })
  );
  if (blocked.length) {
    warnings.push(
      `SMTP-Server der Firmen ${blocked.sort().join(', ')} liegen im internen Netz – Versand wird blockiert, ` +
        'bis sie per BELEGBAUM_OUTBOUND_ALLOW freigegeben sind.'
    );
  }

  // 3.14: Der Prozess läuft im Container nicht als root – Anhänge/Backups müssen trotzdem schreibbar sein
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

  // 2.9: Verschlüsselte Zugangsdaten, die sich nicht mehr öffnen lassen (BELEGBAUM_SECRET gewechselt?)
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

/** Gespeicherte Zugangsdaten, die verschlüsselt werden. */
const SEALED_COLUMNS = [
  ['users', 'totp_secret'],
  ['companies', 'smtp_pass'],
  ['companies', 'stripe_secret'],
  ['companies', 'stripe_webhook_secret'],
  ['webhooks', 'secret'],
];

/**
 * Zugangsdaten aus der Zeit vor der Verschlüsselung (Klartext) nachträglich verschlüsseln.
 * Nur mit ausdrücklich gesetztem BELEGBAUM_SECRET – mit dem Entwicklungs-Schlüssel verschlüsselte Werte wären nach
 * dem späteren Setzen eines Secrets unlesbar. Das UPDATE greift nur, solange der Wert noch derselbe Klartext ist
 * (sicher bei parallel startenden Instanzen). Leser akzeptieren beide Formen (`openText`).
 * @returns {Promise<number>} Anzahl verschlüsselter Werte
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

/** Warnungen ins Log schreiben; Fehler hier dürfen den Start nie verhindern. */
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
