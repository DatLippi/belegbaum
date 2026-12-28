'use strict';

/**
 * Encryption of stored credentials (payment providers, SMTP password, TOTP secrets).
 *
 * AES-256-GCM, key = SHA-256(BELEGBAUM_SECRET | 'gateways'). Format: `v1:<base64(iv|tag|data)>`.
 * If BELEGBAUM_SECRET is changed, stored credentials can no longer be read and must be entered
 * again (`open()` then throws).
 */
const crypto = require('crypto');

const PREFIX = 'v1:';

function key() {
  const secret = process.env.BELEGBAUM_SECRET || 'belegbaum-dev-secret-change-me';
  return crypto.createHash('sha256').update(`${secret}|gateways`).digest();
}

/** Encrypt an object. */
function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

/** Decrypt; an empty text yields `{}`, manipulated data or data encrypted elsewhere throws. */
function open(text) {
  if (!text) return {};
  if (!String(text).startsWith(PREFIX)) throw new Error('Unbekanntes Format der Zugangsdaten');
  const raw = Buffer.from(String(text).slice(PREFIX.length), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

/** Encrypt a single text (password, TOTP secret); an empty text stays empty. */
function sealText(value) {
  return value ? seal({ v: String(value) }) : '';
}

/** Is the stored value already encrypted? */
const isSealed = (value) => String(value || '').startsWith(PREFIX);

/**
 * Read a stored text: encrypted text (`v1:`) is decrypted, older data in plain text is
 * returned unchanged – so the changeover works without a cut-off date. Not decryptable (e.g. after
 * changing BELEGBAUM_SECRET) → '' (the value must be entered again, or the 2FA reset).
 */
function openText(value) {
  if (!value) return '';
  if (!isSealed(value)) return String(value);
  try {
    const box = open(value);
    return typeof box.v === 'string' ? box.v : '';
  } catch (_) {
    return '';
  }
}

module.exports = { seal, open, sealText, openText, isSealed };
