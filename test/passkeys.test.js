'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('../src/db');
const webauthn = require('../src/webauthn');
const { site, TEXTS } = require('../src/passkeys');
const { Authenticator } = require('./helpers/authenticator');

test.after(() => db.pool.end());

const ORIGIN = 'https://belegbaum.example.org';
const RP = 'belegbaum.example.org';
const CREATE = { challenge: 'abc', rp: { id: RP }, user: { id: 'aGFuZGxl' } };
const GET = { challenge: 'xyz', rpId: RP };

test('site: only a fixed HTTPS address with a host name, outside production also localhost', () => {
  const at = (url, production = true) => site(/** @type {any} */ ({ BELEGBAUM_PUBLIC_URL: url, NODE_ENV: production ? 'production' : 'test', PORT: '3010' }));
  assert.deepEqual(at('https://belegbaum.example.org/'), { origin: ORIGIN, rpId: RP });
  assert.deepEqual(at('https://belegbaum.example.org:8443'), { origin: `${ORIGIN}:8443`, rpId: RP });
  for (const url of ['', 'http://belegbaum.example.org', 'http://localhost:3000', 'https://192.168.1.5', 'https://[fd00::1]', 'https://a:b@example.org', 'nonsense']) {
    assert.equal(at(url), null, url);
  }
  assert.deepEqual(at('', false), { origin: 'http://localhost:3010', rpId: 'localhost' });
  assert.equal(at('http://belegbaum.example.org', false), null, 'plain HTTP in the network');
});

for (const kind of /** @type {const} */ (['ec', 'ed25519', 'rsa'])) {
  test(`registration and sign-in are accepted (${kind})`, () => {
    const device = new Authenticator(ORIGIN, { kind });
    const stored = webauthn.verifyRegistration(device.create(CREATE), RP);
    const res = device.get(GET);
    assert.deepEqual(webauthn.verifyAssertion(res, Buffer.from(res.clientDataJSON, 'base64url'), { rpId: RP, publicKey: stored.publicKey }), { signCount: 0 });
  });
}

test('registration: foreign address, locked device, other credential ID and unsuitable keys are rejected', () => {
  const device = new Authenticator(ORIGIN);
  const spki = (/** @type {any} */ key) => key.export({ format: 'der', type: 'spki' }).toString('base64url');
  const cases = {
    'other address': { rpId: 'evil.example' },
    'not unlocked': { flags: 0x41 },
    'not touched': { flags: 0x44 },
    'without credential data': { flags: 0x05 },
    'other ID': { body: { id: 'AAAA' } },
    'no key': { body: { publicKey: '' } },
    'key unreadable': { body: { publicKey: 'AAAA' } },
    'other curve': { body: { publicKey: spki(crypto.generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).publicKey) } },
    'RSA too short': { body: { publicKey: spki(crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey) } },
    'data cut off': { body: { authenticatorData: 'AAAA' } },
  };
  for (const [name, over] of Object.entries(cases)) {
    assert.throws(() => webauthn.verifyRegistration(device.create(CREATE, over), RP), webauthn.WebauthnError, name);
  }
});

test('client data: type, origin, embedding and form are checked', () => {
  const expected = /** @type {const} */ ({ type: 'webauthn.get', origin: ORIGIN });
  const check = (data) => webauthn.checkClientData(Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)), expected);
  const good = { type: 'webauthn.get', origin: ORIGIN, challenge: 'xyz' };
  assert.equal(check(good), 'xyz');
  for (const bad of ['{', 'null', { ...good, type: 'webauthn.create' }, { ...good, origin: 'https://evil.example' }, { ...good, origin: `${ORIGIN}.evil.example` }, { ...good, crossOrigin: true }, { ...good, challenge: 5 }]) {
    assert.throws(() => check(bad), webauthn.WebauthnError, JSON.stringify(bad));
  }
});

test('signature: wrong key, changed data and garbage are rejected', () => {
  const device = new Authenticator(ORIGIN);
  const { publicKey } = webauthn.verifyRegistration(device.create(CREATE), RP);
  const verify = (res, clientData = Buffer.from(res.clientDataJSON, 'base64url')) => webauthn.verifyAssertion(res, clientData, { rpId: RP, publicKey });
  assert.throws(() => verify(device.get(GET, { key: new Authenticator(ORIGIN).privateKey })), webauthn.WebauthnError);
  assert.throws(() => verify(device.get(GET), Buffer.from('{}')), webauthn.WebauthnError);
  assert.throws(() => verify(device.get(GET, { body: { signature: 'AAAA' } })), webauthn.WebauthnError);
  assert.throws(() => verify(device.get(GET, { body: { signature: 'not base64url!' } })), webauthn.WebauthnError);
});

test('notice mail in both languages names the passkey', () => {
  for (const tx of Object.values(TEXTS)) assert.match(tx.added_text('Laptop'), /Laptop/);
});
