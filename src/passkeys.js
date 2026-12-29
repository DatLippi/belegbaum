'use strict';

/**
 * Passkeys for administration accounts (ADR-0016): a further way to sign in, the password stays.
 *
 * - A passkey belongs to one address. It comes only from `BELEGBAUM_PUBLIC_URL`, never from the Host header; without a
 *   fixed HTTPS address the function is off (`site()` returns null).
 * - The device must be unlocked for every use (`userVerification: required`). A passkey is therefore possession plus PIN
 *   or fingerprint, and the sign-in asks neither for the password nor for the code of the authenticator app.
 * - Adding one needs the password and, with 2FA on, the current code (`src/routes/passkeys.js`): otherwise a hijacked
 *   session could leave a permanent way in.
 * - Every challenge is valid for `CHALLENGE_MINUTES` minutes and exactly once.
 */
const crypto = require('crypto');
const net = require('net');
const db = require('./db');
const webauthn = require('./webauthn');

const CHALLENGE_MINUTES = 5;
/** Maximum number of passkeys per account. */
const MAX_PER_USER = 20;
const NAME_MAX = 60;

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const httpError = (status, message) => Object.assign(new Error(message), { status });

const FAILED_TEXT = 'Signing in with this passkey did not work. Please use your password or try another passkey.';
const EXPIRED_TEXT = 'The request has expired. Please try again.';
const ADD_FAILED_TEXT = 'The passkey could not be added. Please try again.';
const UNAVAILABLE_TEXT = 'Passkeys need a fixed HTTPS address (BELEGBAUM_PUBLIC_URL).';

/**
 * Address the passkeys are valid for, or null if there is none. Browsers allow passkeys only over HTTPS with a host name
 * (no IP address); the only exception is http://localhost, which applies outside production.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ origin: string, rpId: string } | null}
 */
function site(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const configured = String(env.BELEGBAUM_PUBLIC_URL || '').trim();
  if (!configured && production) return null;
  let url;
  try {
    url = new URL(configured || `http://localhost:${Number(env.PORT) || 3000}`);
  } catch (_) {
    return null;
  }
  const local = !production && url.protocol === 'http:' && url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !local) return null;
  if (url.username || url.password || net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) return null;
  return { origin: url.origin, rpId: url.hostname };
}

function requireSite() {
  const s = site();
  if (!s) throw httpError(404, UNAVAILABLE_TEXT);
  return s;
}

/** Origin for the sign-in page – only if a passkey for this address exists, otherwise the button would lead nowhere. */
async function signInOrigin() {
  const s = site();
  if (!s) return '';
  return (await db.get('SELECT 1 AS x FROM passkeys WHERE rp_id=? LIMIT 1', s.rpId)) ? s.origin : '';
}

async function createChallenge(user = null, userHandle = null) {
  const challenge = crypto.randomBytes(32).toString('base64url');
  await db.run('DELETE FROM passkey_challenges WHERE expires_at < now()');
  await db.get(
    `INSERT INTO passkey_challenges (hash, user_id, user_handle, token_version, expires_at)
     VALUES (?,?,?,?, now() + make_interval(mins => ?::int)) RETURNING hash`,
    sha256(challenge),
    user ? user.id : null,
    userHandle,
    user ? Number(user.token_version) || 0 : null,
    CHALLENGE_MINUTES
  );
  return challenge;
}

/** Redeem a challenge (exactly once, even with parallel requests). `userId` null = challenge of a sign-in. */
function redeemChallenge(challenge, userId = null) {
  return db.get(
    'DELETE FROM passkey_challenges WHERE hash=? AND user_id IS NOT DISTINCT FROM ?::int AND expires_at > now() RETURNING user_handle, token_version',
    sha256(challenge),
    userId
  );
}

/** Passkeys of an account; `usable` is false for those created under a former address. */
async function listForUser(userId) {
  const s = site();
  const rows = await db.all('SELECT id, name, rp_id, created_at, last_used_at FROM passkeys WHERE user_id=? ORDER BY id', userId);
  return rows.map((r) => ({ ...r, usable: !!s && r.rp_id === s.rpId }));
}

/** Options for `navigator.credentials.create()`. The caller has confirmed password and code beforehand. */
async function registrationOptions(user) {
  const { rpId } = requireSite();
  const rows = await db.all('SELECT credential_id, user_handle, rp_id FROM passkeys WHERE user_id=? ORDER BY id', user.id);
  if (rows.length >= MAX_PER_USER) throw httpError(400, `At most ${MAX_PER_USER} passkeys are possible. Please remove one first.`);
  // One handle per account, so that a device replaces its passkey instead of collecting several for the same account
  const handle = rows.length ? rows[0].user_handle : crypto.randomBytes(32).toString('base64url');
  return {
    challenge: await createChallenge(user, handle),
    rp: { id: rpId, name: 'Belegbaum' },
    user: { id: handle, name: user.email, displayName: user.name || user.email },
    pubKeyCredParams: webauthn.ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
    excludeCredentials: rows.filter((r) => r.rp_id === rpId).map((r) => ({ type: 'public-key', id: r.credential_id })),
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
    timeout: CHALLENGE_MINUTES * 60 * 1000,
  };
}

/**
 * Store a new passkey and end all other sessions of the account.
 * @returns {Promise<{ passkey: { id: number, name: string }, user: any }>} `user` with the new token version
 */
async function register(userId, body) {
  const { origin, rpId } = requireSite();
  const b = body || {};
  let challenge;
  let parsed;
  try {
    challenge = webauthn.checkClientData(webauthn.decode(b.clientDataJSON, 8192), { type: 'webauthn.create', origin });
    parsed = webauthn.verifyRegistration(b, rpId);
  } catch (e) {
    if (!(e instanceof webauthn.WebauthnError)) throw e;
    throw httpError(400, ADD_FAILED_TEXT);
  }
  const open = await redeemChallenge(challenge, userId);
  if (!open) throw httpError(400, EXPIRED_TEXT);
  const name = String(b.name || '').trim().slice(0, NAME_MAX) || 'Passkey';
  return db.tx(async (t) => {
    // Lock the account row: two parallel requests cannot exceed the limit together, and a password change or "sign out
    // everywhere" since the confirmation makes the request void
    const account = await t.get('SELECT token_version FROM users WHERE id=? FOR UPDATE', userId);
    if (!account || (Number(account.token_version) || 0) !== Number(open.token_version)) throw httpError(400, EXPIRED_TEXT);
    const { n } = await t.get('SELECT count(*)::int AS n FROM passkeys WHERE user_id=?', userId);
    if (n >= MAX_PER_USER) throw httpError(400, `At most ${MAX_PER_USER} passkeys are possible. Please remove one first.`);
    const row = await t.get(
      `INSERT INTO passkeys (user_id, rp_id, credential_id, user_handle, public_key, sign_count, name)
       VALUES (?,?,?,?,?,?,?) ON CONFLICT (credential_id) DO NOTHING RETURNING id, name`,
      userId,
      rpId,
      parsed.credentialId,
      open.user_handle,
      parsed.publicKey,
      parsed.signCount,
      name
    );
    if (!row) throw httpError(409, 'This passkey has already been added.');
    return { passkey: row, user: await require('./auth').bumpTokenVersion(userId, t) };
  });
}

/** Remove a passkey and end all other sessions of the account. Returns null if it does not belong to the account. */
async function remove(userId, id) {
  return db.tx(async (t) => {
    // The same order of locks as in signIn(): first the account, then the passkey
    await t.get('SELECT id FROM users WHERE id=? FOR UPDATE', userId);
    const row = await t.get('DELETE FROM passkeys WHERE id=? AND user_id=? RETURNING id, name', id, userId);
    if (!row) return null;
    return { passkey: row, user: await require('./auth').bumpTokenVersion(userId, t) };
  });
}

/** Options for `navigator.credentials.get()`: names no accounts, the device offers its own passkeys. */
async function signInOptions() {
  const { rpId } = requireSite();
  return { challenge: await createChallenge(), rpId, allowCredentials: [], userVerification: 'required', timeout: CHALLENGE_MINUTES * 60 * 1000 };
}

/**
 * Sign in with a passkey. Returns the account, or an error: `expired` (no failed attempt) or `failed`. The answer does not
 * say why, so that it reveals nothing about accounts and passkeys.
 * @returns {Promise<{ user?: any, error?: 'expired' | 'failed' }>}
 */
async function signIn(body) {
  const { origin, rpId } = requireSite();
  const b = body || {};
  try {
    const clientData = webauthn.decode(b.clientDataJSON, 8192);
    const challenge = webauthn.checkClientData(clientData, { type: 'webauthn.get', origin });
    if (!(await redeemChallenge(challenge))) return { error: 'expired' };
    const id = webauthn.decode(b.id, 1023).toString('base64url');
    const stored = await db.get('SELECT * FROM passkeys WHERE credential_id=? AND rp_id=?', id, rpId);
    if (!stored || b.userHandle !== stored.user_handle) return { error: 'failed' };
    const { signCount } = webauthn.verifyAssertion(b, clientData, { rpId, publicKey: stored.public_key });
    // Account row locked first: whoever removes the passkey at the same moment either comes before (then it is gone) or after
    // (then the session created here has the old token version and ends)
    const user = await db.tx(async (t) => {
      const account = await t.get('SELECT * FROM users WHERE id=? FOR UPDATE', stored.user_id);
      // Devices with a counter raise it with every use; if it does not rise, there is a copy of the key. Synchronised
      // passkeys always report 0.
      const used = await t.get(
        `UPDATE passkeys SET sign_count=?, last_used_at=now()
         WHERE id=? AND (sign_count < ?::bigint OR (sign_count = 0 AND ?::bigint = 0)) RETURNING id`,
        signCount,
        stored.id,
        signCount,
        signCount
      );
      return used ? account : null;
    });
    if (!user || (!user.email_verified_at && require('./accountVerify').verificationRequired())) return { error: 'failed' };
    return { user };
  } catch (e) {
    if (e instanceof webauthn.WebauthnError) return { error: 'failed' };
    throw e;
  }
}

/** Notice to the account that a passkey was added (German and English). */
const TEXTS = {
  de: {
    added_subject: 'Belegbaum: Passkey hinzugefügt',
    added_text: (name) =>
      `Zu deinem Belegbaum-Konto wurde der Passkey „${name}“ hinzugefügt. Damit ist eine Anmeldung ohne Passwort möglich.\n\n` +
      'Wenn du das nicht warst, ändere sofort dein Passwort und entferne den Passkey unter Einstellungen → Konto & 2FA.',
  },
  en: {
    added_subject: 'Belegbaum: passkey added',
    added_text: (name) =>
      `The passkey “${name}” was added to your Belegbaum account. It allows signing in without the password.\n\n` +
      'If this was not you, change your password right away and remove the passkey under Settings → Account & 2FA.',
  },
};

/** Send the notice, only with a mail server of the instance. */
async function sendAddedNotice(user, name) {
  const accountVerify = require('./accountVerify');
  if (!accountVerify.systemMailConfigured()) return null;
  const tx = TEXTS[user.locale === 'en' ? 'en' : 'de'];
  return accountVerify.sendSystemMail({ to: user.email, subject: tx.added_subject, text: tx.added_text(name) });
}

module.exports = {
  CHALLENGE_MINUTES,
  MAX_PER_USER,
  TEXTS,
  FAILED_TEXT,
  EXPIRED_TEXT,
  site,
  signInOrigin,
  listForUser,
  registrationOptions,
  register,
  remove,
  signInOptions,
  signIn,
  sendAddedNotice,
};
