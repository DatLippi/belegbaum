'use strict';

/**
 * Confirmation of the email address on self-registration. Active as soon as the instance has its own mail server
 * (BELEGBAUM_SMTP_HOST) or BELEGBAUM_REGISTRATION_VERIFY=1 is set. Then:
 * - new accounts can only sign in after clicking the link,
 * - registration answers the same for new and known addresses (no account enumeration); known addresses get a notice
 *   by mail instead,
 * - a new profile address only applies once the link sent to that address has been redeemed (`sendEmailChange`,
 *   `consumeEmailChange`); the previous address is told about it.
 * Sending of system mails (`sendSystemMail`) lives here too; invitations and "forgot password"
 * (`src/passwordReset.js`) use it as well.
 */
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const db = require('./db');
const { causeOf, SERVER_CAUSES } = require('./mailCauses');

const VERIFY_HOURS = 24;
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

/** Language of an account mail: English only if the interface or the account is English. */
const accountLocale = (locale) => (String(locale || '').slice(0, 2) === 'en' ? 'en' : 'de');

/** Texts of the account mails (German and English). */
const TEXTS = {
  de: {
    verify_subject: 'Belegbaum: E-Mail-Adresse bestätigen',
    verify_text: (hours, link) =>
      `Bitte bestätige deine E-Mail-Adresse, um dein Belegbaum-Konto zu nutzen (gültig ${hours} Stunden):\n${link}\n\nWenn du dich nicht registriert hast, ignoriere diese Nachricht.`,
    known_subject: 'Belegbaum: Konto bereits vorhanden',
    known_text: (base) => `Für diese E-Mail-Adresse gibt es bereits ein Belegbaum-Konto. Anmelden: ${base}/\n\nWenn du das nicht warst, ignoriere diese Nachricht.`,
    change_subject: 'Belegbaum: neue E-Mail-Adresse bestätigen',
    change_text: (oldEmail, hours, link) =>
      `Für dein Belegbaum-Konto (bisher ${oldEmail}) soll diese Adresse gelten. Bestätige den Wechsel ` +
      `angemeldet über diesen Link (gültig ${hours} Stunden):\n${link}\n\n` +
      'Wenn du das nicht veranlasst hast, ignoriere diese Nachricht.',
    notice_subject: 'Belegbaum: Wechsel der E-Mail-Adresse angefordert',
    notice_text: (newEmail) =>
      `Für dein Belegbaum-Konto wurde ein Wechsel der Anmeldeadresse auf ${newEmail} angefordert. Er gilt erst, wenn ` +
      'der Link an die neue Adresse bestätigt ist. Wenn du das nicht warst, ändere bitte dein Passwort.',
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

/** Does the instance have its own mail server for system mails (`BELEGBAUM_SMTP_HOST`)? */
function systemMailConfigured(env = process.env) {
  return !!String(env.BELEGBAUM_SMTP_HOST || '').trim();
}

/**
 * Sender of system mails: BELEGBAUM_SMTP_FROM, otherwise the user if it is an address; '' if neither is (many relays have users
 * such as `apikey`, and a bare name is not a valid sender).
 */
function systemMailSender(env = process.env) {
  return [env.BELEGBAUM_SMTP_FROM, env.BELEGBAUM_SMTP_USER].map((v) => String(v || '').trim()).find((v) => v.includes('@')) || '';
}

/**
 * System mail via the mail server of the instance (BELEGBAUM_SMTP_*); without a server only to the log (development).
 * Deliberately does not go through `netGuard`: the server is set by the operator, not by a company, and system mails
 * (confirmation, invitation, forgot password, feedback) therefore also work in offline mode (`BELEGBAUM_OFFLINE=1`).
 */
async function sendSystemMail({ to, subject, text }) {
  const host = process.env.BELEGBAUM_SMTP_HOST;
  if (!host) {
    console.log(JSON.stringify({ level: 'info', msg: 'System mail (no BELEGBAUM_SMTP_HOST)', to, subject, text }));
    return { status: 'simulated' };
  }
  const transport = systemTransport();
  try {
    await transport.sendMail({ from: systemMailSender() || 'belegbaum@localhost', to, subject, text, disableFileAccess: true, disableUrlAccess: true });
    serverRefusals = 0;
    return { status: 'sent' };
  } catch (e) {
    const cause = causeOf(e);
    if (SERVER_CAUSES.includes(cause)) serverRefusals += 1;
    // The person waiting for the mail must not learn it (no account enumeration), so the operator has to find it here
    console.error(JSON.stringify({ level: 'warn', type: 'system-mail', error: e.message }));
    return { status: 'failed', error: e.message, cause };
  }
}

/** System mails in a row that failed because of the mail server, not because of an address (src/failureAlerts.js). */
let serverRefusals = 0;
const systemMailRefusals = () => serverRefusals;

/** Connection to the mail server of the instance. */
function systemTransport() {
  return nodemailer.createTransport({
    host: process.env.BELEGBAUM_SMTP_HOST,
    port: Number(process.env.BELEGBAUM_SMTP_PORT) || 587,
    secure: ['1', 'true'].includes(String(process.env.BELEGBAUM_SMTP_SECURE || '').toLowerCase()),
    auth: process.env.BELEGBAUM_SMTP_USER ? { user: process.env.BELEGBAUM_SMTP_USER, pass: process.env.BELEGBAUM_SMTP_PASS || '' } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  });
}

/** Does the mail server of the instance answer and accept the sign-in? Sends nothing. */
async function probeSystemMail() {
  const transport = systemTransport();
  try {
    await transport.verify();
    return true;
  } catch (e) {
    console.error(JSON.stringify({ level: 'warn', type: 'system-mail-probe', error: e.message }));
    return false;
  } finally {
    transport.close();
  }
}

/** Issue and send a confirmation link; `locale` is the interface language at registration. */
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

/** Notice to an address that is already registered (instead of a revealing error message at registration). */
async function sendAlreadyRegistered(email, baseUrl, locale = 'de') {
  const tx = TEXTS[accountLocale(locale)];
  await sendSystemMail({ to: email, subject: tx.known_subject, text: tx.known_text(baseUrl) });
}

/** Invalidate all open confirmation links of an account (new registration for the same address). */
async function revokeVerifications(userId) {
  await db.run("UPDATE user_tokens SET used_at=now() WHERE user_id=? AND purpose='verify' AND used_at IS NULL", userId);
}

/**
 * Redeem a link → user (confirmed), `'password'` (password does not match, link stays valid) or null.
 * The password ties the confirmation to the person who registered: whoever only has the mailbox does not activate
 * someone else's credentials. After the confirmation `token_version` goes up and older sessions end.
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

/** Validity of the link for a new profile address, in hours. */
const EMAIL_CHANGE_HOURS = 24;

/**
 * Note a new profile address and send the confirmation link to exactly this address; older open changes of the
 * account expire. The previous address gets a notice. `users.email` stays unchanged until the link is redeemed.
 * @param {{ id: number, email: string }} user
 * @param {string} newEmail normalised new address
 * @param {string} baseUrl public address of the instance
 * @param {string} [locale] interface language (de/en)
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
 * Redeem the link for a new profile address. Only the account that requested the change can confirm it.
 * Result: the updated user, `'taken'` (address assigned in the meantime) or null (link invalid/expired).
 * After that `token_version` goes up and other sessions end.
 * @param {number} userId signed-in user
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
    // A link for a new password is in the previous mailbox
    await require('./passwordReset').revokeResets(userId, t);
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
  systemMailSender,
  sendSystemMail,
  probeSystemMail,
  systemMailRefusals,
  sendVerification,
  sendAlreadyRegistered,
  revokeVerifications,
  consumeVerification,
  sendEmailChange,
  consumeEmailChange,
  TEXTS,
};
