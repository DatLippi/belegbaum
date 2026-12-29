// Passkeys in the browser (WebAuthn): translate between the server's JSON (base64url) and the browser's binary values.
import { api } from './api.js';

const toBytes = (/** @type {string} */ text) => {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};
const toText = (/** @type {ArrayBuffer} */ buffer) =>
  btoa(Array.from(new Uint8Array(buffer), (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Does this browser support passkeys at all? (Only on HTTPS and on localhost.) */
export const passkeysSupported = () => typeof window.PublicKeyCredential === 'function' && !!navigator.credentials;

/** Can passkeys be used on the page open right now? They apply only to the address of the installation. */
export const passkeysUsable = (/** @type {string} */ origin) => !!origin && origin === location.origin && passkeysSupported();

/** The user closed the dialog of the browser, or it timed out: no error worth a red message. */
export const passkeyCancelled = (/** @type {any} */ err) => err?.name === 'NotAllowedError' || err?.name === 'AbortError';

/** Sign in with a passkey; returns the user. */
export async function signInWithPasskey() {
  const o = (await api.post('/auth/passkey/options')).data;
  const credential = /** @type {PublicKeyCredential} */ (await navigator.credentials.get({ publicKey: { ...o, challenge: toBytes(o.challenge) } }));
  const r = /** @type {AuthenticatorAssertionResponse} */ (credential.response);
  const res = await api.post('/auth/passkey/login', {
    id: credential.id,
    clientDataJSON: toText(r.clientDataJSON),
    authenticatorData: toText(r.authenticatorData),
    signature: toText(r.signature),
    userHandle: r.userHandle ? toText(r.userHandle) : '',
  });
  return res.user;
}

/** Add a passkey to the signed-in account; password and code confirm it. */
export async function addPasskey({ name, password, totp }) {
  const o = (await api.post('/passkeys/options', { password, totp })).data;
  const credential = /** @type {PublicKeyCredential} */ (await navigator.credentials.create({
    publicKey: {
      ...o,
      challenge: toBytes(o.challenge),
      user: { ...o.user, id: toBytes(o.user.id) },
      excludeCredentials: o.excludeCredentials.map((/** @type {any} */ c) => ({ ...c, id: toBytes(c.id) })),
    },
  }));
  const r = /** @type {AuthenticatorAttestationResponse} */ (credential.response);
  // Null for a kind of key the browser cannot convert; the server then answers with a clear message
  const publicKey = r.getPublicKey();
  await api.post('/passkeys', {
    name,
    id: credential.id,
    clientDataJSON: toText(r.clientDataJSON),
    authenticatorData: toText(r.getAuthenticatorData()),
    publicKey: publicKey ? toText(publicKey) : '',
  });
}
