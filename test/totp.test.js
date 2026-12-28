'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const totp = require('../src/totp');

// RFC 6238 test vector (SHA-1), shortened to 6 digits here (mod 1e6).
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"

test('totp: RFC-6238-Vektoren (6-stellig)', () => {
  assert.equal(totp.totp(RFC_SECRET, 59 * 1000), '287082');
  assert.equal(totp.totp(RFC_SECRET, 1111111109 * 1000), '081804');
  assert.equal(totp.totp(RFC_SECRET, 1234567890 * 1000), '005924');
});

test('verify: akzeptiert aktuellen Code', () => {
  const secret = totp.generateSecret();
  const code = totp.totp(secret, Date.now());
  assert.equal(totp.verify(secret, code), true);
});

test('verify: lehnt falschen Code/fehlendes Secret ab', () => {
  const secret = totp.generateSecret();
  assert.equal(totp.verify(secret, '000000'), false);
  assert.equal(totp.verify('', '123456'), false);
  assert.equal(totp.verify(secret, ''), false);
});

test('generateSecret: 32 Zeichen Base32', () => {
  const s = totp.generateSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
});

test('otpauthUrl: enthält Issuer, Secret und Algorithmus', () => {
  const url = totp.otpauthUrl('ABC234', 'kunde@example.de', 'Belegbaum');
  assert.ok(url.startsWith('otpauth://totp/'));
  assert.ok(url.includes('secret=ABC234'));
  assert.ok(url.includes('issuer=Belegbaum'));
  assert.ok(url.includes('period=30'));
});
