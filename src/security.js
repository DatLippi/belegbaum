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

/** Key per email + IP; the email only as a short hash (input of any length takes up no memory). */
// Same normalisation as the account lookup (normalizeEmail: trim, lower case), shorten only after that – otherwise
// leading spaces would yield any number of keys for the same address.
function throttleKey(req) {
  const email = req.body && req.body.email ? String(req.body.email).trim().toLowerCase().slice(0, 320) : '';
  return `${crypto.createHash('sha256').update(email).digest('hex').slice(0, 32)}|${limitKeyIp(req)}`;
}

/** Middleware: blocks locked keys with HTTP 429 (also locks from the database, e.g. from before a restart). */
async function loginThrottle(req, res, next) {
  const key = throttleKey(req);
  if (await throttle.isLockedShared(key)) {
    res.setHeader('Retry-After', String(throttle.retryAfter(key)));
    return res.status(429).json({ error: 'Too many failed attempts. Please try again later.' });
  }
  req.loginThrottleKey = key;
  next();
}

/**
 * Like `loginThrottle`, for signing in with a passkey: there is no email in the request, so the lock applies per passkey and
 * IP. A signature cannot be guessed; one device with a removed passkey must not lock out everyone behind the same address.
 * The key is separate from the password sign-in, which stays open.
 */
async function passkeyThrottle(req, res, next) {
  const id = String((req.body && req.body.id) || '').slice(0, 2000);
  const key = `passkey|${crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)}|${limitKeyIp(req)}`;
  if (await throttle.isLockedShared(key)) {
    res.setHeader('Retry-After', String(throttle.retryAfter(key)));
    return res.status(429).json({ error: 'Too many failed attempts. Please try again later.' });
  }
  req.loginThrottleKey = key;
  next();
}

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
    res.setHeader('Retry-After', String(throttle.retryAfter(key)));
    res.status(429).json({ error: 'Too many failed attempts. Please try again later.' });
    return null;
  }
  return key;
}

module.exports = { throttle, loginThrottle, passkeyThrottle, recordLoginFailure, clearLoginFailure, throttleKey, accountThrottle };
