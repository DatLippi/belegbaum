'use strict';

const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of clean) {
    const idx = B32.indexOf(c);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function hotp(secretBuf, counter) {
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter % 0x100000000, 4);
  const hmac = crypto.createHmac('sha1', secretBuf).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1e6).padStart(6, '0');
}

function totp(secret, time = Date.now(), step = 30) {
  return hotp(base32Decode(secret), Math.floor(time / 1000 / step));
}

/**
 * Prüft einen TOTP-Code mit ±`window` Zeitfenstern Toleranz und liefert den passenden Zeitschritt
 * (Zähler) oder -1. Mit dem Zeitschritt lässt sich die erneute Verwendung desselben Codes erkennen.
 */
function verifyStep(secret, token, window = 1, now = Date.now()) {
  if (!secret || !token) return -1;
  const counter = Math.floor(now / 1000 / 30);
  const buf = base32Decode(secret);
  const code = String(token).trim();
  for (let i = -window; i <= window; i++) {
    if (hotp(buf, counter + i) === code) return counter + i;
  }
  return -1;
}

/** Prüft einen TOTP-Code mit ±1 Zeitfenster Toleranz (ohne Schutz gegen Wiederverwendung). */
function verify(secret, token, window = 1) {
  return verifyStep(secret, token, window) >= 0;
}

function otpauthUrl(secret, email, issuer = 'Belegbaum') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

module.exports = { generateSecret, totp, verify, verifyStep, otpauthUrl };
