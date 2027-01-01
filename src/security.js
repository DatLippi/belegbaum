'use strict';

const crypto = require('crypto');
const { LoginThrottle, limitKeyIp } = require('./http');

/**
 * Login throttling (per email + IP). Configurable via environment variables:
 *  - BELEGBAUM_LOGIN_MAX_ATTEMPTS (default 5)
 *  - BELEGBAUM_LOGIN_LOCK_MIN     (default 15)
 */
const throttle = new LoginThrottle({
  maxAttempts: Number(process.env.BELEGBAUM_LOGIN_MAX_ATTEMPTS || 5),
  lockMs: Number(process.env.BELEGBAUM_LOGIN_LOCK_MIN || 15) * 60 * 1000,
  // Permanently in the database (survives restarts, applies to all instances)
  store: require('./throttleStore'),
});

const shortHash = (value) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);

/** Key per email + IP; the email only as a short hash (input of any length takes up no memory). */
// Same normalisation as the account lookup (normalizeEmail: trim, lower case), shorten only after that – otherwise
// leading spaces would yield any number of keys for the same address.
function throttleKey(req) {
  const email = req.body && req.body.email ? String(req.body.email).trim().toLowerCase().slice(0, 320) : '';
  return `${shortHash(email)}|${limitKeyIp(req)}`;
}

/** Answers 429 with the remaining time of the lock. */
function refuseLocked(res, key) {
  res.setHeader('Retry-After', String(throttle.retryAfter(key)));
  res.status(429).json({ error: 'Too many failed attempts. Please try again later.' });
}

/**
 * Middleware: blocks locked keys with HTTP 429 (also locks from the database, e.g. from before a restart). Every kind of sign-in has
 * keys of its own: success in one must not reset the counter of another.
 * @param {(req: any) => string} keyOf
 */
const throttleBy = (keyOf) => async (req, res, next) => {
  const key = keyOf(req);
  if (await throttle.isLockedShared(key)) return refuseLocked(res, key);
  req.loginThrottleKey = key;
  next();
};

/** Sign-in of the administration, per email and IP. */
const loginThrottle = throttleBy(throttleKey);
/** Sign-in of the customer portal, per email and IP. */
const portalThrottle = throttleBy((req) => `portal|${throttleKey(req)}`);
/** One-time links, per link and IP. The request does not choose whose counter it changes. */
const linkThrottle = throttleBy((req) => `link|${shortHash(String((req.body && req.body.token) || '').slice(0, 2000))}|${limitKeyIp(req)}`);
/** First setup, per IP: there is only one code, whatever email the request names. */
const setupThrottle = throttleBy((req) => `setup|${limitKeyIp(req)}`);

/**
 * Like `loginThrottle`, for signing in with a passkey: there is no email in the request, so the lock applies per passkey and
 * IP. A signature cannot be guessed; one device with a removed passkey must not lock out everyone behind the same address.
 * The key is separate from the password sign-in, which stays open.
 */
const passkeyThrottle = throttleBy((req) => `passkey|${shortHash(String((req.body && req.body.id) || '').slice(0, 2000))}|${limitKeyIp(req)}`);

function recordLoginFailure(req) {
  if (req.loginThrottleKey) throttle.fail(req.loginThrottleKey);
}

function clearLoginFailure(req) {
  if (req.loginThrottleKey) throttle.reset(req.loginThrottleKey);
}

/**
 * Limit failed attempts per user in account actions of signed-in users (confirming a password or 2FA code) –
 * the same lock as for the login. Returns the key for `throttle.fail/reset`, or null
 * if locked (the 429 response has then already been sent).
 */
function accountThrottle(req, res) {
  const key = `account:${req.user.id}`;
  if (throttle.isLocked(key)) {
    refuseLocked(res, key);
    return null;
  }
  return key;
}

/**
 * Checks a code of the second factor at sign-in, limited per account: six digits can be guessed from many addresses at once. Only
 * someone who already has the password or a link gets this far, so strangers cannot lock the account. The attempt counts before the
 * check, otherwise requests at the same time would all pass the limit.
 * @param {any} res
 * @param {string} account
 * @param {() => Promise<boolean>} check
 * @returns {Promise<boolean | null>} result of the check, or null if locked (the 429 response has then already been sent)
 */
async function checkSecondFactor(res, account, check) {
  const key = `second-factor|${account}`;
  if ((await throttle.isLockedShared(key)) || throttle.isLocked(key)) {
    refuseLocked(res, key);
    return null;
  }
  throttle.fail(key);
  const ok = await check();
  if (ok) throttle.reset(key);
  return ok;
}

module.exports = {
  throttle, loginThrottle, portalThrottle, linkThrottle, setupThrottle, passkeyThrottle, recordLoginFailure, clearLoginFailure, throttleKey, accountThrottle, checkSecondFactor,
};
