'use strict';

/**
 * "Forgot password" for administration accounts. Active as soon as the instance has its own mail server
 * (`BELEGBAUM_SMTP_HOST`); the link goes to the account address as a system mail (`sendSystemMail`) and therefore also
 * works in offline mode (`BELEGBAUM_OFFLINE=1` only blocks the companies' mail).
 *
 * - A request always gets the same answer, whether the account exists or not (no account enumeration). The mail goes
 *   out
 *   in the background, so that the response time reveals nothing either.
 * - The link (`#/password-reset/<token>`) is valid for `RESET_MINUTES` minutes and exactly once; only the SHA-256 of
 *   the
 *   token is stored (`user_tokens`, purpose `reset`). A new link invalidates older ones.
 * - At most `PER_ADDRESS_MAX` mails per address and hour (beyond that the same answer, but no mail).
 * - The link is based on `BELEGBAUM_PUBLIC_URL`, never on the Host header (`portalLogin.portalBaseUrl` →
 *   `onlinePayments.baseUrl`). In production without a valid HTTPS address the function is therefore off instead of
 *   failing with 503; the sign-in page then does not show the link.
 * - After the password is set, all sessions of the account end (`bumpTokenVersion`), open reset links expire, and the
 *   account gets a notice by mail. Two-factor sign-in stays unchanged and is required at the next login; passkeys
 *   stay too, so the notice points to them.
 */
const crypto = require('crypto');
const db = require('./db');
const { RateLimiter } = require('./http');
const { log } = require('./utils');
const accountVerify = require('./accountVerify');

/** Validity of a reset link in minutes. */
const RESET_MINUTES = 60;
/** Maximum number of reset mails per address and hour. */
const PER_ADDRESS_MAX = 3;
const perAddress = new RateLimiter({ windowMs: 60 * 60 * 1000, max: PER_ADDRESS_MAX });

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const accountLocale = (locale) => (String(locale || '').slice(0, 2) === 'en' ? 'en' : 'de');

/** Texts of the reset mails (German and English). */
const TEXTS = {
  de: {
    reset_subject: 'Belegbaum: Passwort zurücksetzen',
    reset_text: (minutes, link) =>
      `Für dein Belegbaum-Konto wurde ein neues Passwort angefordert. Über diesen Link legst du es fest (gültig ${minutes} Minuten, nur einmal):\n${link}\n\n` +
      'Wenn du das nicht angefordert hast, ignoriere diese Nachricht; dein Passwort bleibt unverändert.',
    changed_subject: 'Belegbaum: Passwort wurde geändert',
    changed_text: (base) =>
      'Das Passwort deines Belegbaum-Kontos wurde über „Passwort vergessen“ neu gesetzt. Alle angemeldeten Sitzungen ' +
      `wurden beendet.\nAnmelden: ${base}/\n\n` +
      'Wenn du das nicht warst, setze dein Passwort sofort erneut zurück, entferne unbekannte Passkeys unter Einstellungen → Konto & 2FA ' +
      'und informiere den Betreiber der Installation.',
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
      'If this was not you, reset your password again right away, remove unknown passkeys under Settings → Account & 2FA ' +
      'and inform the operator of the installation.',
  },
};

/** Forgot password is only available with the instance's own mail server. */
function enabled(env = process.env) {
  return accountVerify.systemMailConfigured(env) && linkBaseAvailable(env);
}

/**
 * Is there a base address for the link? In production only a valid HTTPS URL in `BELEGBAUM_PUBLIC_URL` – the same
 * check as `onlinePayments.baseUrl`; outside production the local substitute is enough.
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

/** Response of the endpoints without a mail server of the instance (404 with `password_reset: false`). */
const DISABLED_TEXT = 'Forgot password is not set up on this installation (no mail server). Please contact the operator.';

/**
 * Issue and send a reset link – only for existing accounts (with active mail confirmation only confirmed ones).
 * Returns the promise of the sending (tests wait for it; the route deliberately does not).
 * @param {string} email normalised address
 * @param {string} baseUrl public address of the instance
 * @param {string} uiLocale interface language at the time of the request
 */
async function requestReset(email, baseUrl, uiLocale = 'de') {
  if (!perAddress.check(hashToken(email)).allowed) return { status: 'throttled' };
  const user = await db.get('SELECT id, email, locale, email_verified_at FROM users WHERE lower(email)=?', email);
  if (!user) return { status: 'unknown' };
  if (!user.email_verified_at && accountVerify.verificationRequired()) return { status: 'unverified' };
  const token = crypto.randomBytes(32).toString('base64url');
  await db.tx(async (t) => {
    await revokeResets(user.id, t);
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

/** Ends the open reset links of an account, e.g. after a change of its address or password. */
async function revokeResets(userId, q = db) {
  await q.run("UPDATE user_tokens SET used_at=now() WHERE user_id=? AND purpose='reset' AND used_at IS NULL", userId);
}

/** Open, valid reset link → account (without using it up) or null. */
async function pendingReset(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  return db.get(
    `SELECT u.id, u.email, u.locale FROM user_tokens t JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=? AND t.purpose='reset' AND t.used_at IS NULL AND t.expires_at > now()`,
    hashToken(token)
  );
}

/**
 * Set a new password with a reset link. The link is used up atomically (exactly once even with parallel requests),
 * all open reset links of the account expire, all sessions end. The password must have been checked beforehand.
 * Returns the account or null (link invalid, expired or used up).
 * @param {string} token
 * @param {string} passwordHash bcrypt hash of the new password
 */
async function consumeReset(token, passwordHash) {
  const { bumpTokenVersion } = require('./auth');
  return db.tx(async (t) => {
    const row = await t.get(
      `UPDATE user_tokens SET used_at=now() WHERE token_hash=? AND purpose='reset' AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
      hashToken(token)
    );
    if (!row) return null;
    await revokeResets(row.user_id, t);
    await t.run('UPDATE users SET password_hash=? WHERE id=?', passwordHash, row.user_id);
    await bumpTokenVersion(row.user_id, t);
    return t.get('SELECT id, email, locale FROM users WHERE id=?', row.user_id);
  });
}

/** Log entry in every company in which the account is a member (activity log and chain per company). */
async function logReset(user) {
  const rows = await db.all('SELECT company_id FROM company_users WHERE user_id=? ORDER BY company_id', user.id);
  for (const r of rows) {
    await log(r.company_id, user.id, 'user', user.id, 'password_reset', `Passwort von ${user.email} über „Passwort vergessen“ neu gesetzt, alle Sitzungen beendet`);
  }
}

/** Notice to the account that the password has been reset. */
async function sendChangedNotice(user, baseUrl) {
  const tx = TEXTS[accountLocale(user.locale)];
  return accountVerify.sendSystemMail({ to: user.email, subject: tx.changed_subject, text: tx.changed_text(baseUrl) });
}

module.exports = { RESET_MINUTES, PER_ADDRESS_MAX, TEXTS, DISABLED_TEXT, enabled, requestReset, revokeResets, pendingReset, consumeReset, logReset, sendChangedNotice, perAddress };
