'use strict';

/**
 * Bestätigung der E-Mail-Adresse bei der Selbstregistrierung. Aktiv, sobald die Instanz einen eigenen Mailserver hat
 * (BELEGBAUM_SMTP_HOST) oder BELEGBAUM_REGISTRATION_VERIFY=1 gesetzt ist. Dann:
 * - neue Konten können sich erst nach Klick auf den Link anmelden,
 * - die Registrierung antwortet für neue und bekannte Adressen gleich (keine Konto-Enumeration); bekannte Adressen
 *   bekommen stattdessen einen Hinweis per Mail,
 * - eine neue Profiladresse gilt erst, wenn der Link an diese Adresse eingelöst ist (`sendEmailChange`,
 *   `consumeEmailChange`); die bisherige Adresse erfährt davon.
 * Hier liegt auch der Versand der Systemmails (`sendSystemMail`), den Einladungen und „Passwort vergessen“
 * (`src/passwordReset.js`) mitbenutzen.
 */
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const db = require('./db');

const VERIFY_HOURS = 24;
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

/** Sprache einer Konto-Mail: Englisch nur, wenn die Oberfläche bzw. das Konto Englisch ist. */
const accountLocale = (locale) => (String(locale || '').slice(0, 2) === 'en' ? 'en' : 'de');

/** Texte der Konto-Mails (Deutsch und Englisch). */
const TEXTS = {
  de: {
    verify_subject: 'Belegbaum: E-Mail-Adresse bestätigen',
    verify_text: (hours, link) =>
      `Bitte bestätigen Sie Ihre E-Mail-Adresse, um Ihr Belegbaum-Konto zu nutzen (gültig ${hours} Stunden):\n${link}\n\nWenn Sie sich nicht registriert haben, ignorieren Sie diese Nachricht.`,
    known_subject: 'Belegbaum: Konto bereits vorhanden',
    known_text: (base) => `Für diese E-Mail-Adresse gibt es bereits ein Belegbaum-Konto. Anmelden: ${base}/\n\nWenn Sie das nicht waren, ignorieren Sie diese Nachricht.`,
    change_subject: 'Belegbaum: neue E-Mail-Adresse bestätigen',
    change_text: (oldEmail, hours, link) =>
      `Für Ihr Belegbaum-Konto (bisher ${oldEmail}) soll diese Adresse gelten. Bestätigen Sie den Wechsel ` +
      `angemeldet über diesen Link (gültig ${hours} Stunden):\n${link}\n\n` +
      'Wenn Sie das nicht veranlasst haben, ignorieren Sie diese Nachricht.',
    notice_subject: 'Belegbaum: Wechsel der E-Mail-Adresse angefordert',
    notice_text: (newEmail) =>
      `Für Ihr Belegbaum-Konto wurde ein Wechsel der Anmeldeadresse auf ${newEmail} angefordert. Er gilt erst, wenn ` +
      'der Link an die neue Adresse bestätigt ist. Wenn Sie das nicht waren, ändern Sie bitte Ihr Passwort.',
  },
  en: {
    verify_subject: 'Belegbaum: confirm your email address',
    verify_text: (hours, link) =>
      `Please confirm your email address to use your Belegbaum account (valid for ${hours} hours):\n${link}\n\nIf you did not sign up, please ignore this message.`,
    known_subject: 'Belegbaum: account already exists',
    known_text: (base) => `There is already a Belegbaum account for this email address. Sign in: ${base}/\n\nIf this was not you, please ignore this message.`,
    change_subject: 'Belegbaum: confirm your new email address',
    change_text: (oldEmail, hours, link) =>
      `This address is to be used for your Belegbaum account (previously ${oldEmail}). Confirm the change ` +
      `while signed in using this link (valid for ${hours} hours):\n${link}\n\n` +
      'If you did not request this, please ignore this message.',
    notice_subject: 'Belegbaum: change of email address requested',
    notice_text: (newEmail) =>
      `A change of the sign-in address of your Belegbaum account to ${newEmail} was requested. It only takes effect ` +
      'once the link sent to the new address is confirmed. If this was not you, please change your password.',
  },
};

function verificationRequired(env = process.env) {
  if (String(env.BELEGBAUM_REGISTRATION_VERIFY || '').trim() === '0') return false;
  return !!env.BELEGBAUM_SMTP_HOST || String(env.BELEGBAUM_REGISTRATION_VERIFY || '').trim() === '1';
}

/** Hat die Instanz einen eigenen Mailserver für Systemmails (`BELEGBAUM_SMTP_HOST`)? */
function systemMailConfigured(env = process.env) {
  return !!String(env.BELEGBAUM_SMTP_HOST || '').trim();
}

/**
 * Systemmail über den Mailserver der Instanz (BELEGBAUM_SMTP_*); ohne Server nur ins Log (Entwicklung).
 * Geht bewusst nicht über `netGuard`: Der Server ist vom Betreiber gesetzt, nicht von einer Firma, und Systemmails
 * (Bestätigung, Einladung, Passwort vergessen, Feedback) laufen deshalb auch im Offline-Betrieb (`BELEGBAUM_OFFLINE=1`).
 */
async function sendSystemMail({ to, subject, text }) {
  const host = process.env.BELEGBAUM_SMTP_HOST;
  if (!host) {
    console.log(JSON.stringify({ level: 'info', msg: 'Systemmail (kein BELEGBAUM_SMTP_HOST)', to, subject, text }));
    return { status: 'simulated' };
  }
  const transport = nodemailer.createTransport({
    host,
    port: Number(process.env.BELEGBAUM_SMTP_PORT) || 587,
    secure: ['1', 'true'].includes(String(process.env.BELEGBAUM_SMTP_SECURE || '').toLowerCase()),
    auth: process.env.BELEGBAUM_SMTP_USER ? { user: process.env.BELEGBAUM_SMTP_USER, pass: process.env.BELEGBAUM_SMTP_PASS || '' } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  });
  try {
    await transport.sendMail({ from: process.env.BELEGBAUM_SMTP_FROM || process.env.BELEGBAUM_SMTP_USER || 'belegbaum@localhost', to, subject, text });
    return { status: 'sent' };
  } catch (e) {
    return { status: 'failed', error: e.message };
  }
}

/** Bestätigungslink ausstellen und senden; `locale` ist die Sprache der Oberfläche bei der Registrierung. */
async function sendVerification(user, baseUrl, locale = 'de') {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.run(
    `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, 'verify', ?, now() + make_interval(hours => ?::int))`,
    user.id,
    hashToken(token),
    VERIFY_HOURS
  );
  const link = `${baseUrl}/#/verify/${token}`;
  const tx = TEXTS[accountLocale(locale)];
  await sendSystemMail({ to: user.email, subject: tx.verify_subject, text: tx.verify_text(VERIFY_HOURS, link) });
  return token;
}

/** Hinweis an eine bereits registrierte Adresse (statt verräterischer Fehlermeldung bei der Registrierung). */
async function sendAlreadyRegistered(email, baseUrl, locale = 'de') {
  const tx = TEXTS[accountLocale(locale)];
  await sendSystemMail({ to: email, subject: tx.known_subject, text: tx.known_text(baseUrl) });
}

/** Alle offenen Bestätigungslinks eines Kontos entwerten (neue Registrierung für dieselbe Adresse). */
async function revokeVerifications(userId) {
  await db.run("UPDATE user_tokens SET used_at=now() WHERE user_id=? AND purpose='verify' AND used_at IS NULL", userId);
}

/**
 * Link einlösen → Benutzer (bestätigt), `'password'` (Passwort passt nicht, Link bleibt gültig) oder null.
 * Das Passwort bindet die Bestätigung an die Person, die sich registriert hat: Wer nur das Postfach hat, aktiviert
 * keine fremden Zugangsdaten. Nach der Bestätigung steigt `token_version`, ältere Sitzungen enden.
 * @param {unknown} token
 * @param {string} password
 */
async function consumeVerification(token, password) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const pending = await db.get(
    `SELECT u.id, u.password_hash FROM user_tokens t JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=? AND t.purpose='verify' AND t.used_at IS NULL AND t.expires_at > now()`,
    hashToken(token)
  );
  if (!pending) return null;
  const { verifyPassword } = require('./auth');
  if (!(await verifyPassword(String(password || ''), pending.password_hash))) return 'password';
  const row = await db.get(
    `UPDATE user_tokens SET used_at=now() WHERE token_hash=? AND purpose='verify' AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
    hashToken(token)
  );
  if (!row) return null;
  return db.get(
    'UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), token_version=token_version+1 WHERE id=? RETURNING *',
    row.user_id
  );
}

/** Gültigkeit des Links für eine neue Profiladresse in Stunden. */
const EMAIL_CHANGE_HOURS = 24;

/**
 * Neue Profiladresse vormerken und den Bestätigungslink an genau diese Adresse senden; ältere offene Wechsel des
 * Kontos verfallen. Die bisherige Adresse bekommt einen Hinweis. `users.email` bleibt bis zur Einlösung unverändert.
 * @param {{ id: number, email: string }} user
 * @param {string} newEmail normalisierte neue Adresse
 * @param {string} baseUrl öffentliche Adresse der Instanz
 * @param {string} [locale] Sprache der Oberfläche (de/en)
 */
async function sendEmailChange(user, newEmail, baseUrl, locale = 'de') {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.run("UPDATE user_tokens SET used_at=now() WHERE user_id=? AND purpose='email_change' AND used_at IS NULL", user.id);
  await db.run(
    `INSERT INTO user_tokens (user_id, purpose, token_hash, new_email, expires_at)
     VALUES (?, 'email_change', ?, ?, now() + make_interval(hours => ?::int))`,
    user.id,
    hashToken(token),
    newEmail,
    EMAIL_CHANGE_HOURS
  );
  const tx = TEXTS[accountLocale(locale)];
  await sendSystemMail({ to: newEmail, subject: tx.change_subject, text: tx.change_text(user.email, EMAIL_CHANGE_HOURS, `${baseUrl}/#/email-confirm/${token}`) });
  await sendSystemMail({ to: user.email, subject: tx.notice_subject, text: tx.notice_text(newEmail) });
}

/**
 * Link für eine neue Profiladresse einlösen. Nur das Konto, das den Wechsel angefordert hat, kann ihn bestätigen.
 * Ergebnis: der aktualisierte Benutzer, `'taken'` (Adresse inzwischen vergeben) oder null (Link ungültig/abgelaufen).
 * Danach steigt `token_version`, andere Sitzungen enden.
 * @param {number} userId angemeldeter Benutzer
 * @param {unknown} token
 */
async function consumeEmailChange(userId, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  return db.tx(async (t) => {
    const row = await t.get(
      `UPDATE user_tokens SET used_at=now()
       WHERE token_hash=? AND purpose='email_change' AND user_id=? AND used_at IS NULL AND expires_at > now()
       RETURNING new_email`,
      hashToken(token),
      userId
    );
    if (!row || !row.new_email) return null;
    const taken = await t.get('SELECT id FROM users WHERE lower(email)=? AND id<>?', row.new_email, userId);
    if (taken) return 'taken';
    return t.get(
      'UPDATE users SET email=?, email_verified_at=now(), token_version=token_version+1 WHERE id=? RETURNING *',
      row.new_email,
      userId
    );
  });
}

module.exports = {
  verificationRequired,
  systemMailConfigured,
  sendSystemMail,
  sendVerification,
  sendAlreadyRegistered,
  revokeVerifications,
  consumeVerification,
  sendEmailChange,
  consumeEmailChange,
  TEXTS,
};
