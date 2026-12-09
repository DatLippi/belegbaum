'use strict';

/**
 * „Passwort vergessen“ für Verwaltungskonten. Aktiv, sobald die Instanz einen eigenen Mailserver hat
 * (`BELEGBAUM_SMTP_HOST`); der Link geht als Systemmail (`sendSystemMail`) an die Kontoadresse und funktioniert
 * deshalb auch im Offline-Betrieb (`BELEGBAUM_OFFLINE=1` sperrt nur den Mailversand der Firmen).
 *
 * - Anfordern antwortet immer gleich, ob es das Konto gibt oder nicht (keine Konto-Enumeration). Die Mail geht im
 *   Hintergrund raus, damit auch die Antwortzeit nichts verrät.
 * - Der Link (`#/password-reset/<token>`) gilt `RESET_MINUTES` Minuten und genau einmal; gespeichert wird nur der
 *   SHA-256 des Tokens (`user_tokens`, purpose `reset`). Ein neuer Link entwertet ältere.
 * - Je Adresse höchstens `PER_ADDRESS_MAX` Mails je Stunde (darüber gleiche Antwort, aber keine Mail).
 * - Der Link baut auf `BELEGBAUM_PUBLIC_URL` auf, nie auf dem Host-Header (`portalLogin.portalBaseUrl` →
 *   `onlinePayments.baseUrl`). In Produktion ohne gültige HTTPS-Adresse ist die Funktion deshalb aus, statt mit 503 zu
 *   scheitern; die Anmeldeseite zeigt den Link dann nicht.
 * - Nach dem Setzen enden alle Sitzungen des Kontos (`bumpTokenVersion`), offene Reset-Links verfallen, das Konto
 *   bekommt einen Hinweis per Mail. Zwei-Faktor-Anmeldung bleibt unverändert und wird beim nächsten Login verlangt.
 */
const crypto = require('crypto');
const db = require('./db');
const { RateLimiter } = require('./http');
const { log } = require('./utils');
const accountVerify = require('./accountVerify');

/** Gültigkeit eines Reset-Links in Minuten. */
const RESET_MINUTES = 60;
/** Höchstzahl Reset-Mails je Adresse und Stunde. */
const PER_ADDRESS_MAX = 3;
const perAddress = new RateLimiter({ windowMs: 60 * 60 * 1000, max: PER_ADDRESS_MAX });

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const accountLocale = (locale) => (String(locale || '').slice(0, 2) === 'en' ? 'en' : 'de');

/** Texte der Reset-Mails (Deutsch und Englisch). */
const TEXTS = {
  de: {
    reset_subject: 'Belegbaum: Passwort zurücksetzen',
    reset_text: (minutes, link) =>
      `Für Ihr Belegbaum-Konto wurde ein neues Passwort angefordert. Über diesen Link legen Sie es fest (gültig ${minutes} Minuten, nur einmal):\n${link}\n\n` +
      'Wenn Sie das nicht angefordert haben, ignorieren Sie diese Nachricht; Ihr Passwort bleibt unverändert.',
    changed_subject: 'Belegbaum: Passwort wurde geändert',
    changed_text: (base) =>
      'Das Passwort Ihres Belegbaum-Kontos wurde über „Passwort vergessen“ neu gesetzt. Alle angemeldeten Sitzungen ' +
      `wurden beendet.\nAnmelden: ${base}/\n\n` +
      'Wenn Sie das nicht waren, setzen Sie Ihr Passwort sofort erneut zurück und informieren Sie den Betreiber der Installation.',
  },
  en: {
    reset_subject: 'Belegbaum: reset your password',
    reset_text: (minutes, link) =>
      `A new password was requested for your Belegbaum account. Set it using this link (valid for ${minutes} minutes, once only):\n${link}\n\n` +
      'If you did not request this, please ignore this message; your password stays unchanged.',
    changed_subject: 'Belegbaum: your password was changed',
    changed_text: (base) =>
      'The password of your Belegbaum account was set again via “Forgot password”. All signed-in sessions have been ' +
      `ended.\nSign in: ${base}/\n\n` +
      'If this was not you, reset your password again right away and inform the operator of the installation.',
  },
};

/** Passwort vergessen ist nur mit eigenem Mailserver der Instanz verfügbar. */
function enabled(env = process.env) {
  return accountVerify.systemMailConfigured(env) && linkBaseAvailable(env);
}

/**
 * Gibt es eine Basis-Adresse für den Link? In Produktion nur eine gültige HTTPS-URL in `BELEGBAUM_PUBLIC_URL` – dieselbe
 * Prüfung wie `onlinePayments.baseUrl`; außerhalb der Produktion genügt der lokale Ersatz.
 * @param {NodeJS.ProcessEnv} env
 */
function linkBaseAvailable(env) {
  if (env.NODE_ENV !== 'production') return true;
  try {
    const url = new URL(String(env.BELEGBAUM_PUBLIC_URL || '').trim());
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch (_) {
    return false;
  }
}

/** Antwort der Endpunkte ohne Mailserver der Instanz (404 mit `password_reset: false`). */
const DISABLED_TEXT = 'Passwort vergessen ist auf dieser Installation nicht eingerichtet (kein Mailserver). Bitte wenden Sie sich an den Betreiber.';

/**
 * Reset-Link ausstellen und senden – nur für vorhandene Konten (bei aktiver Mail-Bestätigung nur bestätigte).
 * Liefert das Versprechen des Versands (Tests warten darauf; die Route wartet bewusst nicht).
 * @param {string} email normalisierte Adresse
 * @param {string} baseUrl öffentliche Adresse der Instanz
 * @param {string} uiLocale Sprache der Oberfläche bei der Anforderung
 */
async function requestReset(email, baseUrl, uiLocale = 'de') {
  if (!perAddress.check(hashToken(email)).allowed) return { status: 'throttled' };
  const user = await db.get('SELECT id, email, locale, email_verified_at FROM users WHERE lower(email)=?', email);
  if (!user) return { status: 'unknown' };
  if (!user.email_verified_at && accountVerify.verificationRequired()) return { status: 'unverified' };
  const token = crypto.randomBytes(32).toString('base64url');
  await db.tx(async (t) => {
    await t.run("UPDATE user_tokens SET used_at=now() WHERE user_id=? AND purpose='reset' AND used_at IS NULL", user.id);
    await t.run(
      `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, 'reset', ?, now() + make_interval(mins => ?::int))`,
      user.id,
      hashToken(token),
      RESET_MINUTES
    );
  });
  const tx = TEXTS[accountLocale(uiLocale || user.locale)];
  const link = `${baseUrl}/#/password-reset/${token}`;
  return accountVerify.sendSystemMail({ to: user.email, subject: tx.reset_subject, text: tx.reset_text(RESET_MINUTES, link) });
}

/** Offener, gültiger Reset-Link → Konto (ohne ihn zu verbrauchen) oder null. */
async function pendingReset(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  return db.get(
    `SELECT u.id, u.email, u.locale FROM user_tokens t JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=? AND t.purpose='reset' AND t.used_at IS NULL AND t.expires_at > now()`,
    hashToken(token)
  );
}

/**
 * Neues Passwort mit einem Reset-Link setzen. Der Link wird atomar verbraucht (auch bei parallelen Anfragen genau
 * einmal), alle offenen Reset-Links des Kontos verfallen, alle Sitzungen enden. Das Passwort muss vorher geprüft sein.
 * Liefert das Konto oder null (Link ungültig, abgelaufen oder verbraucht).
 * @param {string} token
 * @param {string} passwordHash bcrypt-Hash des neuen Passworts
 */
async function consumeReset(token, passwordHash) {
  const { bumpTokenVersion } = require('./auth');
  return db.tx(async (t) => {
    const row = await t.get(
      `UPDATE user_tokens SET used_at=now() WHERE token_hash=? AND purpose='reset' AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
      hashToken(token)
    );
    if (!row) return null;
    await t.run("UPDATE user_tokens SET used_at=now() WHERE user_id=? AND purpose='reset' AND used_at IS NULL", row.user_id);
    await t.run('UPDATE users SET password_hash=? WHERE id=?', passwordHash, row.user_id);
    await bumpTokenVersion(row.user_id, t);
    return t.get('SELECT id, email, locale FROM users WHERE id=?', row.user_id);
  });
}

/** Protokoll in jeder Firma, in der das Konto Mitglied ist (Aktivitätslog und Kette je Firma). */
async function logReset(user) {
  const rows = await db.all('SELECT company_id FROM company_users WHERE user_id=? ORDER BY company_id', user.id);
  for (const r of rows) {
    await log(r.company_id, user.id, 'user', user.id, 'password_reset', `Passwort von ${user.email} über „Passwort vergessen“ neu gesetzt, alle Sitzungen beendet`);
  }
}

/** Hinweis an das Konto, dass das Passwort neu gesetzt wurde. */
async function sendChangedNotice(user, baseUrl) {
  const tx = TEXTS[accountLocale(user.locale)];
  return accountVerify.sendSystemMail({ to: user.email, subject: tx.changed_subject, text: tx.changed_text(baseUrl) });
}

module.exports = { RESET_MINUTES, PER_ADDRESS_MAX, TEXTS, DISABLED_TEXT, enabled, requestReset, pendingReset, consumeReset, logReset, sendChangedNotice, perAddress };
