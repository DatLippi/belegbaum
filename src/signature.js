'use strict';

/**
 * Signatures on quotes: shared limits and check for the signature on site (employee API).
 * `acceptQuote()` cuts name and image to the same limits (public link and portal take the input over
 * unchanged there); the signature on site is checked strictly with `validateSignature()` first, so that nothing
 * cut off or foreign ends up in the archive.
 */

/** Longest name of the signer (characters). */
const MAX_SIGNER_NAME = 200;
/** Largest signature as data URL text (characters, matches the cut-off in the table `signatures`). */
const MAX_SIGNATURE_LENGTH = 200000;

const PNG_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;
/** The first bytes of every PNG file (0x89 "PNG" CR LF 0x1A LF), base64-encoded. */
const PNG_MAGIC_BASE64 = 'iVBORw0KGgo';

const { httpError } = require('./errorHandler');

/**
 * Checks name and signature of an acceptance on site and returns the cleaned values.
 * @param {{ signerName?: unknown, signatureData?: unknown }} input
 * @returns {{ signerName: string, signatureData: string }}
 */
function validateSignature({ signerName, signatureData }) {
  if (typeof signerName !== 'string' || !signerName.trim()) throw httpError(400, 'Name des Unterzeichners ist erforderlich.');
  const name = signerName.trim();
  if (name.length > MAX_SIGNER_NAME) throw httpError(400, 'Name des Unterzeichners ist zu lang (höchstens 200 Zeichen).');
  if (typeof signatureData !== 'string' || !signatureData) throw httpError(400, 'Unterschrift ist erforderlich.');
  if (signatureData.length > MAX_SIGNATURE_LENGTH) throw httpError(400, 'Die Unterschrift ist zu groß (höchstens 200 KB).');
  const match = PNG_DATA_URL.exec(signatureData);
  if (!match || !match[1].startsWith(PNG_MAGIC_BASE64)) throw httpError(400, 'Die Unterschrift muss ein PNG-Bild als Data-URL sein.');
  return { signerName: name, signatureData };
}

module.exports = { MAX_SIGNER_NAME, MAX_SIGNATURE_LENGTH, validateSignature };
