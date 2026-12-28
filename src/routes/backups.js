'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const backup = require('../backup');
const { throttle } = require('../security');
const accountKey = (req) => `restore|${req.user.id}`;
const { requireInstanceAdmin, verifyPassword, consumeTotp, renewSession } = require('../auth');
const router = express.Router();

// Backups concern all tenants – only for instance administrators.
router.use(requireInstanceAdmin);

/**
 * A restore ends all sessions (backup.js); that of the admin who started it carries on with the state of the backup,
 * provided their account exists there.
 */
async function restoreAndRenew(req, res, opts) {
  const result = await backup.restoreBackup({ ...opts, userId: req.user.id });
  const me = await db.get('SELECT id, email, name, token_version FROM users WHERE id=?', req.user.id);
  if (me && result && result.ok !== false) renewSession(res, me);
  return result;
}

const { httpError } = require('../errorHandler');

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(backup.backupDir(), '.incoming');
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tar.gz`),
  }),
  limits: { fileSize: Number(process.env.BELEGBAUM_BACKUP_UPLOAD_MAX_MB || 1024) * 1024 * 1024, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 25 },
});

/** Upload with an understandable response for files that are too large. */
function receiveArchive(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') return next(httpError(413, 'The backup file is too large.'));
    next(err);
  });
}

/** Destructive action: have the password (and the 2FA code, if used) confirmed again. */
async function confirmIdentity(req) {
  // Slow down failed attempts as with other account actions (otherwise guessing passwords via the restore confirmation)
  const key = accountKey(req);
  if (throttle.isLocked(key)) throw httpError(429, 'Too many failed attempts. Please try again later.');
  const { password, totp } = req.body || {};
  const user = await db.get('SELECT * FROM users WHERE id=?', req.user.id);
  if (!user || !(await verifyPassword(String(password || ''), user.password_hash))) {
    throttle.fail(key);
    throw httpError(403, 'The password is incorrect.');
  }
  if (user.totp_enabled && !(await consumeTotp(user, String(totp || '')))) {
    throttle.fail(key);
    throw httpError(403, 'The two-factor code is missing or wrong.');
  }
  throttle.reset(key);
}

router.get('/', async (req, res) => {
  const [list, tools] = await Promise.all([backup.listBackups(), backup.toolsInfo()]);
  res.json({ data: list, tools });
});

router.post('/', async (req, res) => {
  const info = await backup.createBackup({ kind: 'manual', userId: req.user.id });
  res.status(201).json({ data: info });
});

router.get('/restores', async (req, res) => {
  res.json({ data: await backup.readRestoreLog() });
});

router.post('/restore-upload', receiveArchive, async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'No backup file received.' });
  try {
    await confirmIdentity(req);
    const label = `Upload ${path.basename(file.originalname || 'backup.tar.gz')}`;
    res.json({ data: await restoreAndRenew(req, res, { archivePath: file.path, label }) });
  } finally {
    fs.rm(file.path, { force: true }, () => {});
  }
});

router.get('/:name/download', (req, res) => {
  const file = backup.backupPath(req.params.name);
  // root separately: a data directory below a dot folder (~/.belegbaum) must not prevent the download
  res.download(path.basename(file), req.params.name, {
    root: path.dirname(file),
    headers: { 'Content-Type': 'application/gzip' },
  });
});

/**
 * What the restore would discard (chain links, documents and users created after the backup). `lost: null` = unknown.
 */
router.get('/:name/impact', async (req, res) => {
  const file = backup.backupPath(req.params.name);
  res.json({ data: { lost: await backup.lossesAgainst(await backup.readManifest(file)) } });
});

router.post('/:name/restore', async (req, res) => {
  const file = backup.backupPath(req.params.name);
  await confirmIdentity(req);
  res.json({ data: await restoreAndRenew(req, res, { archivePath: file, label: req.params.name }) });
});

router.delete('/:name', async (req, res) => {
  await backup.deleteBackup(req.params.name);
  res.json({ ok: true });
});

module.exports = router;
