'use strict';

const crypto = require('crypto');
const { LoginThrottle, limitKeyIp } = require('./http');

/**
 * Login-Throttling (pro E-Mail + IP). Konfigurierbar über Umgebungsvariablen:
 *  - BELEGBAUM_LOGIN_MAX_ATTEMPTS (Standard 5)
 *  - BELEGBAUM_LOGIN_LOCK_MIN     (Standard 15)
 */
const throttle = new LoginThrottle({
  maxAttempts: Number(process.env.BELEGBAUM_LOGIN_MAX_ATTEMPTS || 5),
  lockMs: Number(process.env.BELEGBAUM_LOGIN_LOCK_MIN || 15) * 60 * 1000,
  // Dauerhaft in der Datenbank (überlebt Neustarts, gilt für alle Instanzen)
  store: require('./throttleStore'),
});

/** Schlüssel je E-Mail + IP; die E-Mail nur als kurzer Hash (beliebig lange Eingaben belegen keinen Speicher). */
// Gleiche Normalisierung wie die Kontosuche (normalizeEmail: trim, klein), erst danach kürzen – sonst ergäben
// führende Leerzeichen beliebig viele Schlüssel für dieselbe Adresse.
function throttleKey(req) {
  const email = req.body && req.body.email ? String(req.body.email).trim().toLowerCase().slice(0, 320) : '';
  return `${crypto.createHash('sha256').update(email).digest('hex').slice(0, 32)}|${limitKeyIp(req)}`;
}

/** Middleware: blockiert gesperrte Schlüssel mit HTTP 429 (auch Sperren aus der Datenbank, z. B. vor einem Neustart). */
async function loginThrottle(req, res, next) {
  const key = throttleKey(req);
  if (await throttle.isLockedShared(key)) {
    res.setHeader('Retry-After', String(throttle.retryAfter(key)));
    return res.status(429).json({ error: 'Zu viele Fehlversuche. Bitte später erneut versuchen.' });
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
 * Fehlversuche bei Konto-Aktionen angemeldeter Benutzer (Passwort bzw. 2FA-Code bestätigen) je Benutzer
 * begrenzen – dieselbe Sperre wie beim Login. Liefert den Schlüssel für `throttle.fail/reset` oder null,
 * wenn gesperrt (Antwort 429 ist dann bereits gesendet).
 */
function accountThrottle(req, res) {
  const key = `account:${req.user.id}`;
  if (throttle.isLocked(key)) {
    res.setHeader('Retry-After', String(throttle.retryAfter(key)));
    res.status(429).json({ error: 'Zu viele Fehlversuche. Bitte später erneut versuchen.' });
    return null;
  }
  return key;
}

module.exports = { throttle, loginThrottle, recordLoginFailure, clearLoginFailure, throttleKey, accountThrottle };
