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

// Zwei-Faktor-Einstellungen gehören zum Konto: nur mit echter Sitzung, nie per API-Token.
router.use(denyApiToken);

const currentUser = (req) => db.get('SELECT * FROM users WHERE id=?', req.user.id);

/**
 * Prüft den Code gegen das aktuelle Secret (Zeitschritt wird verbraucht) und bremst Fehlversuche.
 * Liefert true bei Erfolg; sonst ist die Antwort (400 bzw. 429) bereits gesendet.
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
 * Neues Secret erzeugen und QR-Code als Data-URL liefern. Ist 2FA bereits aktiv, nur mit gültigem
 * aktuellem Code – sonst ließe sich die 2FA mit einer übernommenen Sitzung still abschalten.
 */
router.post('/setup', async (req, res) => {
  const user = await currentUser(req);
  if (user.totp_enabled && !(await confirmCode(req, res, user, 'Die Zwei-Faktor-Anmeldung ist aktiv – zum Neu-Einrichten bitte den aktuellen Code angeben.'))) {
    return;
  }
  const secret = totp.generateSecret();
  const url = totp.otpauthUrl(secret, req.user.email);
  const qr = await QRCode.toDataURL(url);
  // Secret verschlüsselt zwischenspeichern (aber noch nicht aktivieren); neues Secret → verbrauchte Zeitschritte vergessen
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
  // Passwort bestätigen: sonst sperrt eine gekaperte Sitzung den Kontoinhaber mit eigenem zweiten Faktor aus
  if (!(await verifyPassword(String((req.body || {}).password || ''), user.password_hash))) {
    const key = accountThrottle(req, res);
    if (!key) return;
    throttle.fail(key);
    return res.status(400).json({ error: 'Bitte zur Bestätigung Ihr Passwort eingeben.' });
  }
  if (!(await confirmCode(req, res, user, 'Der Code ist ungültig.'))) return;
  await db.run('UPDATE users SET totp_enabled=true WHERE id=?', req.user.id);
  // Andere Sitzungen enden; die eigene läuft mit neuem Cookie weiter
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
