'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const auth = require('../src/auth');

test('sha256: known test vector', () => {
  assert.equal(auth.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('hashPassword/verifyPassword: bcrypt round trip', async () => {
  const hash = await auth.hashPassword('geheim123');
  assert.match(hash, /^\$2[aby]\$/);
  assert.equal(await auth.verifyPassword('geheim123', hash), true);
  assert.equal(await auth.verifyPassword('falsch', hash), false);
});

test('signToken: valid JWT with uid/email', () => {
  const token = auth.signToken({ id: 42, email: 'a@b.de' });
  const payload = jwt.verify(token, auth.JWT_SECRET);
  assert.equal(payload.uid, 42);
  assert.equal(payload.email, 'a@b.de');
});

test('the cookie names are set', () => {
  assert.equal(auth.COOKIE, 'belegbaum_token');
  assert.equal(auth.COMPANY_COOKIE, 'belegbaum_company');
});

test('verifyTotp: always false without a secret', () => {
  assert.equal(auth.verifyTotp({ totp_secret: null }, '123456'), false);
});

test('weakPassword: common passwords, repetition and the own email address', () => {
  const { weakPassword } = require('../src/auth');
  for (const pw of ['12345678', 'PASSWORT123', 'qwertz123', 'iloveyou', 'aaaaaaaa', 'belegbaum1']) assert.match(weakPassword(pw), /too common/, pw);
  assert.match(weakPassword('max.muster', { email: 'Max.Muster@example.de' }), /email address/);
  assert.match(weakPassword('max.muster@example.de', { email: 'max.muster@example.de' }), /email address/);
  for (const pw of ['geheim123', 'Kunde-2026!', 'acht-zei', 'correct horse battery']) assert.equal(weakPassword(pw, { email: 'x@y.de' }), null, pw);
});
