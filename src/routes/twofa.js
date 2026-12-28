'use strict';

const express = require('express');
const QRCode = require('qrcode');
const db = require('../db');
const totp = require('../totp');
const { log } = require('../utils');
const { sealText } = require('../secretBox');
const { denyApiToken, consumeTotp, bumpTokenVersion, renewSession, verifyPassword } = require('../auth');
const { throttle, accountThrottle } = require('../security');
const router = express.Router();

// Two-factor settings belong to the account: only with a real session, never via an API token.
router.use(denyApiToken);

const currentUser = (req) => db.get('SELECT * FROM users WHERE id=?', req.user.id);

/**
 * Checks the code against the current secret (the time step is used up) and slows down failed attempts.
 * Returns true on success; otherwise the response (400 or 429) has already been sent.
 */
async function confirmCode(req, res, user, message) {
  const key = accountThrottle(req, res);
  if (!key) return false;
  if (!(await consumeTotp(user, (req.body && req.body.token) || ''))) {
    throttle.fail(key);
    res.status(400).json({ error: message });
    return false;
  }
  throttle.reset(key);
  return true;
}

router.get('/status', (req, res) => {
  res.json({ enabled: !!req.user.totp_enabled });
});

/**
 * Create a new secret and return the QR code as a data URL. If 2FA is already active, only with a valid
 * current code – otherwise a captured session could silently switch the 2FA off.
 */
router.post('/setup', async (req, res) => {
  const user = await currentUser(req);
  if (user.totp_enabled && !(await confirmCode(req, res, user, 'Die Zwei-Faktor-Anmeldung ist aktiv – zum Neu-Einrichten bitte den aktuellen Code angeben.'))) {
    return;
  }
  const secret = totp.generateSecret();
  const url = totp.otpauthUrl(secret, req.user.email);
  const qr = await QRCode.toDataURL(url);
  // Store the secret temporarily, encrypted (but do not enable it yet); new secret → forget time steps used up
  await db.run('UPDATE users SET totp_secret=?, totp_enabled=false, totp_last_step=NULL WHERE id=?', sealText(secret), req.user.id);
  if (user.totp_enabled) {
    renewSession(res, await bumpTokenVersion(req.user.id));
    await log(req.company.id, req.user.id, 'user', req.user.id, '2fa_disabled', 'Zwei-Faktor-Authentifizierung zur Neueinrichtung deaktiviert');
  }
  res.json({ data: { secret, otpauth_url: url, qr } });
});

router.post('/enable', async (req, res) => {
  const user = await currentUser(req);
  if (!user.totp_secret) return res.status(400).json({ error: 'Bitte zuerst die Einrichtung starten.' });
  // Confirm the password: otherwise a hijacked session locks the account holder out with its own second factor
  if (!(await verifyPassword(String((req.body || {}).password || ''), user.password_hash))) {
    const key = accountThrottle(req, res);
    if (!key) return;
    throttle.fail(key);
    return res.status(400).json({ error: 'Bitte zur Bestätigung Ihr Passwort eingeben.' });
  }
  if (!(await confirmCode(req, res, user, 'Der Code ist ungültig.'))) return;
  await db.run('UPDATE users SET totp_enabled=true WHERE id=?', req.user.id);
  // Other sessions end; the own one continues with a new cookie
  renewSession(res, await bumpTokenVersion(req.user.id));
  await log(req.company.id, req.user.id, 'user', req.user.id, '2fa_enabled', 'Zwei-Faktor-Authentifizierung aktiviert');
  res.json({ ok: true });
});

router.post('/disable', async (req, res) => {
  const user = await currentUser(req);
  if (user.totp_enabled && !(await confirmCode(req, res, user, 'Der Code ist ungültig.'))) return;
  await db.run('UPDATE users SET totp_enabled=false, totp_secret=NULL, totp_last_step=NULL WHERE id=?', req.user.id);
  if (user.totp_enabled) {
    renewSession(res, await bumpTokenVersion(req.user.id));
    await log(req.company.id, req.user.id, 'user', req.user.id, '2fa_disabled', 'Zwei-Faktor-Authentifizierung deaktiviert');
  }
  res.json({ ok: true });
});

module.exports = router;
