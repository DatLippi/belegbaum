'use strict';

/**
 * Unterschriften auf Angeboten: gemeinsame Grenzen und Prüfung für die Unterschrift vor Ort (Mitarbeiter-API).
 * `acceptQuote()` kürzt Name und Bild auf dieselben Grenzen (öffentlicher Link und Portal übernehmen die Eingabe
 * dort unverändert); die Unterschrift vor Ort wird vorher mit `validateSignature()` streng geprüft, damit nichts
 * Abgeschnittenes oder Fremdes im Archiv landet.
 */

/** Längster Name des Unterzeichners (Zeichen). */
const MAX_SIGNER_NAME = 200;
/** Größte Unterschrift als Data-URL-Text (Zeichen, entspricht der Kürzung in der Tabelle `signatures`). */
const MAX_SIGNATURE_LENGTH = 200000;

const PNG_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;
/** Die ersten Bytes jeder PNG-Datei (0x89 „PNG“ CR LF 0x1A LF), base64-kodiert. */
const PNG_MAGIC_BASE64 = 'iVBORw0KGgo';

const { httpError } = require('./errorHandler');

/**
 * Prüft Name und Unterschrift einer Annahme vor Ort und liefert die bereinigten Werte.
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
