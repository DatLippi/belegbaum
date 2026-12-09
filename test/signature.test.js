'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSignature, MAX_SIGNER_NAME, MAX_SIGNATURE_LENGTH } = require('../src/signature');

/** Kleinstes gültiges PNG (1×1 Pixel). */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const VALID = `data:image/png;base64,${PNG_1X1}`;

const fails = (input, pattern) =>
  assert.throws(
    () => validateSignature(input),
    (/** @type {any} */ e) => e.status === 400 && pattern.test(e.message)
  );

test('validateSignature: gültige Eingabe, Name wird getrimmt', () => {
  assert.deepEqual(validateSignature({ signerName: '  Erika Muster ', signatureData: VALID }), { signerName: 'Erika Muster', signatureData: VALID });
});

test('validateSignature: Name Pflicht, nur Text, begrenzte Länge', () => {
  fails({ signerName: '', signatureData: VALID }, /Name des Unterzeichners ist erforderlich/);
  fails({ signerName: '   ', signatureData: VALID }, /Name des Unterzeichners ist erforderlich/);
  fails({ signerName: undefined, signatureData: VALID }, /Name des Unterzeichners ist erforderlich/);
  fails({ signerName: { a: 1 }, signatureData: VALID }, /Name des Unterzeichners ist erforderlich/);
  assert.equal(validateSignature({ signerName: 'x'.repeat(MAX_SIGNER_NAME), signatureData: VALID }).signerName.length, MAX_SIGNER_NAME);
  fails({ signerName: 'x'.repeat(MAX_SIGNER_NAME + 1), signatureData: VALID }, /zu lang/);
});

test('validateSignature: Unterschrift Pflicht und nur PNG-Data-URL', () => {
  fails({ signerName: 'A', signatureData: '' }, /Unterschrift ist erforderlich/);
  fails({ signerName: 'A' }, /Unterschrift ist erforderlich/);
  fails({ signerName: 'A', signatureData: 42 }, /Unterschrift ist erforderlich/);
  fails({ signerName: 'A', signatureData: PNG_1X1 }, /PNG-Bild/);
  fails({ signerName: 'A', signatureData: `data:image/jpeg;base64,${PNG_1X1}` }, /PNG-Bild/);
  fails({ signerName: 'A', signatureData: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }, /PNG-Bild/);
  fails({ signerName: 'A', signatureData: 'data:image/png;base64,@@@' }, /PNG-Bild/);
  // Base64 ohne PNG-Kopf (z. B. ein anderes Bildformat unter falschem Typ)
  fails({ signerName: 'A', signatureData: `data:image/png;base64,${Buffer.from('GIF89a-kein-png').toString('base64')}` }, /PNG-Bild/);
});

test('validateSignature: höchstens 200 KB', () => {
  const head = 'data:image/png;base64,iVBORw0KGgo';
  const pad = (n) => head + 'A'.repeat(n - head.length);
  const atLimit = pad(MAX_SIGNATURE_LENGTH);
  assert.equal(atLimit.length, MAX_SIGNATURE_LENGTH);
  assert.equal(validateSignature({ signerName: 'A', signatureData: atLimit }).signatureData.length, MAX_SIGNATURE_LENGTH);
  fails({ signerName: 'A', signatureData: pad(MAX_SIGNATURE_LENGTH + 1) }, /zu groß/);
});
