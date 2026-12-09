'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { signPortalToken, COOKIE } = require('../src/portalAuth');

const SECRET = process.env.BELEGBAUM_SECRET || 'belegbaum-dev-secret-change-me';

test('signPortalToken: JWT mit cid, company_id und scope=portal', () => {
  const token = signPortalToken({ id: 5, company_id: 2 });
  const payload = jwt.verify(token, SECRET);
  assert.equal(payload.cid, 5);
  assert.equal(payload.company_id, 2);
  assert.equal(payload.scope, 'portal');
});

test('Portal-Cookie-Name', () => {
  assert.equal(COOKIE, 'belegbaum_portal');
});

test('signPortalToken: Token-Version (tv) für den Sitzungs-Widerruf', () => {
  assert.equal(jwt.verify(signPortalToken({ id: 5, company_id: 2 }), SECRET).tv, 0);
  assert.equal(jwt.verify(signPortalToken({ id: 5, company_id: 2, portal_token_version: 3 }), SECRET).tv, 3);
});

test('TOTP-Secret: verschlüsselt gespeichert, Prüfung gegen den aktuellen Code', () => {
  const totp = require('../src/totp');
  const { sealTotpSecret, totpSecretOf, verifyPortalTotp } = require('../src/portalAuth');
  const secret = totp.generateSecret();
  const client = { portal_totp_secret: sealTotpSecret(secret) };
  assert.ok(client.portal_totp_secret.startsWith('v1:'));
  assert.equal(client.portal_totp_secret.includes(secret), false);
  assert.equal(totpSecretOf(client), secret);
  assert.equal(verifyPortalTotp(client, totp.totp(secret)), true);
  assert.equal(verifyPortalTotp(client, '000000') && totp.totp(secret) !== '000000', false);
  assert.equal(verifyPortalTotp({ portal_totp_secret: 'v1:kaputt' }, '123456'), false, 'manipuliert → kein Absturz');
  assert.equal(verifyPortalTotp({}, '123456'), false);
});

test('clientWithoutSecrets: Portal-Hash und 2FA-Secret entfernt, Status bleibt', () => {
  const { clientWithoutSecrets, CLIENT_SECRET_FIELDS } = require('../src/redact');
  const out = clientWithoutSecrets({ id: 1, name: 'K', portal_password_hash: 'h', portal_totp_secret: 'v1:x', portal_totp_enabled: true });
  for (const f of CLIENT_SECRET_FIELDS) assert.equal(out[f], undefined);
  assert.equal(out.portal_password_set, true);
  assert.equal(out.portal_totp_enabled, true);
});
