'use strict';

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { denyApiToken, verifyPassword, consumeTotp } = require('../auth');
const { throttle, accountThrottle } = require('../security');
const permissions = require('../permissions');
const router = express.Router();

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

router.get('/', async (req, res) => {
  const rows = await db.all(
    'SELECT id, company_id, user_id, name, scopes, last_used_at, created_at FROM api_tokens WHERE company_id=? ORDER BY id DESC',
    req.company.id
  );
  res.json({ data: rows, modules: permissions.MODULES });
});

// New tokens only with a real session and renewed confirmation (password, with 2FA also a code): a captured session
// should not be able to create a permanent second access that survives "sign out everywhere" and a password change.
router.post('/', denyApiToken, async (req, res) => {
  const b = req.body || {};
  const key = accountThrottle(req, res);
  if (!key) return;
  const user = await db.get('SELECT * FROM users WHERE id=?', req.user.id);
  if (!(await verifyPassword(String(b.password || ''), user.password_hash))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Bitte zur Bestätigung Ihr Passwort eingeben.' });
  }
  if (user.totp_enabled && !(await consumeTotp(user, String(b.code || '')))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Ungültiger Zwei-Faktor-Code', totp_required: true });
  }
  throttle.reset(key);
  const name = String(b.name || '').trim().slice(0, 100) || 'API-Token';
  const scopes = permissions.validateScopes(b.scopes);
  if (scopes.error) return res.status(400).json({ error: scopes.error });
  const token = 'blb_' + crypto.randomBytes(24).toString('hex');
  const info = await db.run(
    'INSERT INTO api_tokens (company_id, user_id, name, token_hash, scopes) VALUES (?,?,?,?,?)',
    req.company.id,
    req.user.id,
    name,
    sha256(token),
    scopes.value ? JSON.stringify(scopes.value) : null
  );
  res.status(201).json({
    data: { id: info.lastInsertRowid, name, scopes: scopes.value, token },
    message: 'Token wird nur einmal angezeigt – bitte jetzt kopieren.',
  });
});

router.delete('/:id', denyApiToken, async (req, res) => {
  const t = await db.get('SELECT * FROM api_tokens WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Token nicht gefunden' });
  await db.run('DELETE FROM api_tokens WHERE id=?', t.id);
  res.json({ ok: true });
});

module.exports = Object.assign(router, { sha256 });
