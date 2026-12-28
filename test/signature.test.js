'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSignature, MAX_SIGNER_NAME, MAX_SIGNATURE_LENGTH } = require('../src/signature');

/** Smallest valid PNG (1×1 pixel). */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const VALID = `data:image/png;base64,${PNG_1X1}`;

const fails = (input, pattern) =>
  assert.throws(
    () => validateSignature(input),
    (/** @type {any} */ e) => e.status === 400 && pattern.test(e.message)
  );

test('validateSignature: valid input, the name is trimmed', () => {
  assert.deepEqual(validateSignature({ signerName: '  Erika Muster ', signatureData: VALID }), { signerName: 'Erika Muster', signatureData: VALID });
});

test('validateSignature: name is mandatory, only text, limited length', () => {
  fails({ signerName: '', signatureData: VALID }, /Signer name is required/);
  fails({ signerName: '   ', signatureData: VALID }, /Signer name is required/);
  fails({ signerName: undefined, signatureData: VALID }, /Signer name is required/);
  fails({ signerName: { a: 1 }, signatureData: VALID }, /Signer name is required/);
  assert.equal(validateSignature({ signerName: 'x'.repeat(MAX_SIGNER_NAME), signatureData: VALID }).signerName.length, MAX_SIGNER_NAME);
  fails({ signerName: 'x'.repeat(MAX_SIGNER_NAME + 1), signatureData: VALID }, /too long/);
});

test('validateSignature: signature is mandatory and only a PNG data URL', () => {
  fails({ signerName: 'A', signatureData: '' }, /Signature is required/);
  fails({ signerName: 'A' }, /Signature is required/);
  fails({ signerName: 'A', signatureData: 42 }, /Signature is required/);
  fails({ signerName: 'A', signatureData: PNG_1X1 }, /PNG image/);
  fails({ signerName: 'A', signatureData: `data:image/jpeg;base64,${PNG_1X1}` }, /PNG image/);
  fails({ signerName: 'A', signatureData: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }, /PNG image/);
  fails({ signerName: 'A', signatureData: 'data:image/png;base64,@@@' }, /PNG image/);
  // Base64 without a PNG header (e.g. another image format under a wrong type)
  fails({ signerName: 'A', signatureData: `data:image/png;base64,${Buffer.from('GIF89a-kein-png').toString('base64')}` }, /PNG image/);
});

test('validateSignature: at most 200 KB', () => {
  const head = 'data:image/png;base64,iVBORw0KGgo';
  const pad = (n) => head + 'A'.repeat(n - head.length);
  const atLimit = pad(MAX_SIGNATURE_LENGTH);
  assert.equal(atLimit.length, MAX_SIGNATURE_LENGTH);
  assert.equal(validateSignature({ signerName: 'A', signatureData: atLimit }).signatureData.length, MAX_SIGNATURE_LENGTH);
  fails({ signerName: 'A', signatureData: pad(MAX_SIGNATURE_LENGTH + 1) }, /too large/);
});
