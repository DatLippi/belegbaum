'use strict';

/**
 * Checks of the WebAuthn responses a browser returns for passkeys (W3C Web Authentication Level 2, sections 7.1 and 7.2),
 * with `node:crypto` only. No database, no challenge handling: that is in `src/passkeys.js`.
 *
 * Belegbaum asks for no attestation (it does not matter which device a passkey is on). The public key therefore comes from
 * `getPublicKey()` of the browser as SPKI, and no CBOR has to be parsed (section 5.2.1.1).
 *
 * Every function throws a `WebauthnError` if something does not match.
 */
const crypto = require('crypto');

class WebauthnError extends Error {}

/** Allowed signature algorithms (COSE numbers): ES256, EdDSA (Ed25519) and RS256 (Windows Hello). */
const ALGORITHMS = [-7, -8, -257];

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_CREDENTIAL_DATA = 0x40;

/**
 * Decode base64url strictly: no other characters, no padding, limited length.
 * @param {any} value
 * @param {number} maxBytes
 */
function decode(value, maxBytes) {
  if (typeof value !== 'string' || !value || value.length > Math.ceil((maxBytes * 4) / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new WebauthnError('invalid encoding');
  }
  return Buffer.from(value, 'base64url');
}

/**
 * Read the client data and check type and origin. Returns the challenge; the caller has to redeem it.
 * @param {Buffer} raw
 * @param {{ type: 'webauthn.create'|'webauthn.get', origin: string }} expected
 * @returns {string}
 */
function checkClientData(raw, { type, origin }) {
  let data;
  try {
    data = JSON.parse(raw.toString('utf8'));
  } catch (_) {
    throw new WebauthnError('client data unreadable');
  }
  if (!data || data.type !== type) throw new WebauthnError('wrong type');
  if (data.origin !== origin) throw new WebauthnError('wrong origin');
  if (data.crossOrigin === true) throw new WebauthnError('embedded in a foreign page');
  if (typeof data.challenge !== 'string' || !data.challenge) throw new WebauthnError('challenge missing');
  return data.challenge;
}

/**
 * Check the authenticator data: right address, device touched and unlocked (PIN, fingerprint, face). The unlocking makes
 * a passkey two factors in one, so it is mandatory.
 * @param {Buffer} raw
 * @param {string} rpId
 */
function checkAuthenticatorData(raw, rpId) {
  if (raw.length < 37) throw new WebauthnError('authenticator data too short');
  const rpHash = crypto.createHash('sha256').update(rpId).digest();
  if (!crypto.timingSafeEqual(raw.subarray(0, 32), rpHash)) throw new WebauthnError('wrong address');
  const flags = raw[32];
  if (!(flags & FLAG_USER_PRESENT)) throw new WebauthnError('user not present');
  if (!(flags & FLAG_USER_VERIFIED)) throw new WebauthnError('user not verified');
  return { flags, signCount: raw.readUInt32BE(33) };
}

/** Public key from its SPKI form; only the kinds behind `ALGORITHMS`. */
function readPublicKey(spki) {
  let key;
  try {
    key = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
  } catch (_) {
    throw new WebauthnError('public key unreadable');
  }
  const details = /** @type {any} */ (key.asymmetricKeyDetails || {});
  const ok =
    key.asymmetricKeyType === 'ed25519' ||
    (key.asymmetricKeyType === 'ec' && details.namedCurve === 'prime256v1') ||
    (key.asymmetricKeyType === 'rsa' && details.modulusLength >= 2048 && details.modulusLength <= 4096);
  if (!ok) throw new WebauthnError('kind of key not supported');
  return key;
}

/**
 * New passkey: check the address, the flags and that the credential ID is the one in the authenticator data.
 * @param {{ id: any, authenticatorData: any, publicKey: any }} response
 * @param {string} rpId
 * @returns {{ credentialId: string, publicKey: string, signCount: number }}
 */
function verifyRegistration(response, rpId) {
  const authData = decode(response.authenticatorData, 8192);
  const { flags, signCount } = checkAuthenticatorData(authData, rpId);
  if (!(flags & FLAG_CREDENTIAL_DATA) || authData.length < 55) throw new WebauthnError('credential data missing');
  const length = authData.readUInt16BE(53);
  const id = decode(response.id, 1023);
  if (!length || !authData.subarray(55, 55 + length).equals(id)) throw new WebauthnError('credential ID does not match');
  const spki = decode(response.publicKey, 2048);
  readPublicKey(spki);
  return { credentialId: id.toString('base64url'), publicKey: spki.toString('base64url'), signCount };
}

/**
 * Sign-in: check address, flags and signature against the stored public key.
 * @param {{ authenticatorData: any, signature: any }} response
 * @param {Buffer} clientData raw client data, as signed
 * @param {{ rpId: string, publicKey: string }} stored
 * @returns {{ signCount: number }}
 */
function verifyAssertion(response, clientData, { rpId, publicKey }) {
  const authData = decode(response.authenticatorData, 8192);
  const { signCount } = checkAuthenticatorData(authData, rpId);
  const key = readPublicKey(decode(publicKey, 2048));
  const signed = Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]);
  const digest = key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
  let valid;
  try {
    valid = crypto.verify(digest, signed, key, decode(response.signature, 1024));
  } catch (_) {
    valid = false;
  }
  if (!valid) throw new WebauthnError('wrong signature');
  return { signCount };
}

module.exports = { WebauthnError, ALGORITHMS, decode, checkClientData, checkAuthenticatorData, verifyRegistration, verifyAssertion };
