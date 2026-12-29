'use strict';

const express = require('express');
const db = require('../db');
const passkeys = require('../passkeys');
const { log } = require('../utils');
const { denyApiToken, consumeTotp, renewSession, verifyPassword } = require('../auth');
const { throttle, accountThrottle } = require('../security');
const router = express.Router();

// Passkeys belong to the account: only with a real session, never via an API token.
router.use(denyApiToken);

/** Own passkeys. `origin` is the address they are valid for; empty if the installation has no fixed HTTPS address. */
router.get('/', async (req, res) => {
  const site = passkeys.site();
  res.json({ data: await passkeys.listForUser(req.user.id), origin: site ? site.origin : '' });
});

/**
 * First step of adding: confirm the password and, with 2FA on, the current code. Only then is there a challenge, and
 * without a challenge of this account the second step fails.
 */
router.post('/options', async (req, res) => {
  const key = accountThrottle(req, res);
  if (!key) return;
  const { password, totp } = req.body || {};
  const user = await db.get('SELECT * FROM users WHERE id=?', req.user.id);
  if (!(await verifyPassword(String(password || ''), user.password_hash))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Please enter your password to confirm.' });
  }
  if (user.totp_enabled && !(await consumeTotp(user, totp || ''))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Invalid two-factor code', totp_required: true });
  }
  throttle.reset(key);
  res.json({ data: await passkeys.registrationOptions(user) });
});

/** Second step: store the passkey the device has created. Other sessions end; the own one continues with a new cookie. */
router.post('/', async (req, res) => {
  const { passkey, user } = await passkeys.register(req.user.id, req.body);
  renewSession(res, user);
  await log(req.company.id, req.user.id, 'user', req.user.id, 'passkey_added', `Passkey „${passkey.name}“ von ${req.user.email} hinzugefügt, andere Sitzungen beendet`);
  // Do not wait: a slow mail server must not hold up the answer
  passkeys
    .sendAddedNotice(req.user, passkey.name)
    .catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'Passkey notice: sending failed', error: e.message })));
  res.status(201).json({ data: passkey });
});

/** Remove a passkey (lost device): needs no password, because it only takes a way in away. Other sessions end. */
router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const result = Number.isInteger(id) && id > 0 && id <= 2147483647 ? await passkeys.remove(req.user.id, id) : null;
  if (!result) return res.status(404).json({ error: 'Passkey not found' });
  renewSession(res, result.user);
  await log(req.company.id, req.user.id, 'user', req.user.id, 'passkey_removed', `Passkey „${result.passkey.name}“ von ${req.user.email} entfernt, andere Sitzungen beendet`);
  res.json({ ok: true });
});

module.exports = router;
