'use strict';

/**
 * Software passkey for tests: answers the options of the server like a browser with an unlocked device. Every value can be
 * bent with `over`, to try out forged answers.
 */
const crypto = require('crypto');

const b64 = (v) => Buffer.from(v).toString('base64url');
const FLAGS = { create: 0x45, get: 0x05 }; // present + verified (+ credential data)

class Authenticator {
  /** @param {string} origin @param {{ kind?: 'ec' | 'ed25519' | 'rsa', counter?: boolean }} [opts] */
  constructor(origin, { kind = 'ec', counter = false } = {}) {
    this.origin = origin;
    this.kind = kind;
    this.counter = counter;
    this.count = 0;
    this.id = crypto.randomBytes(16);
    const pair = /** @type {any} */ (
      kind === 'ec'
        ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
        : kind === 'rsa'
          ? crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
          : crypto.generateKeyPairSync('ed25519')
    );
    this.publicKey = pair.publicKey;
    this.privateKey = pair.privateKey;
    this.userHandle = '';
  }

  clientData(type, challenge, over) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false, ...over.client }));
  }

  authData(rpId, flags, rest = Buffer.alloc(0)) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter ? ++this.count : 0);
    return Buffer.concat([crypto.createHash('sha256').update(rpId).digest(), Buffer.from([flags]), counter, rest]);
  }

  /** @param {any} options @param {any} [over] */
  create(options, over = {}) {
    this.userHandle = options.user.id;
    const length = Buffer.alloc(2);
    length.writeUInt16BE(this.id.length);
    const rest = Buffer.concat([Buffer.alloc(16), length, this.id]);
    return {
      id: b64(this.id),
      clientDataJSON: b64(this.clientData('webauthn.create', options.challenge, over)),
      authenticatorData: b64(this.authData(over.rpId || options.rp.id, over.flags ?? FLAGS.create, rest)),
      publicKey: b64(this.publicKey.export({ format: 'der', type: 'spki' })),
      ...over.body,
    };
  }

  /** @param {any} options @param {any} [over] */
  get(options, over = {}) {
    const clientData = this.clientData('webauthn.get', options.challenge, over);
    const authData = this.authData(over.rpId || options.rpId, over.flags ?? FLAGS.get);
    const signed = Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]);
    return {
      id: b64(this.id),
      clientDataJSON: b64(clientData),
      authenticatorData: b64(authData),
      signature: b64(crypto.sign(this.kind === 'ed25519' ? null : 'sha256', signed, over.key || this.privateKey)),
      userHandle: this.userHandle,
      ...over.body,
    };
  }
}

module.exports = { Authenticator };
