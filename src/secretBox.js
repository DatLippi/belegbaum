'use strict';

/**
 * Verschlüsselung gespeicherter Zugangsdaten (Zahlungsanbieter, SMTP-Passwort, TOTP-Secrets).
 *
 * AES-256-GCM, Schlüssel = SHA-256(BELEGBAUM_SECRET | 'gateways'). Format: `v1:<base64(iv|tag|daten)>`.
 * Wird BELEGBAUM_SECRET geändert, sind gespeicherte Zugangsdaten nicht mehr lesbar und müssen neu
 * eingetragen werden (`open()` wirft dann).
 */
const crypto = require('crypto');

const PREFIX = 'v1:';

function key() {
  const secret = process.env.BELEGBAUM_SECRET || 'belegbaum-dev-secret-change-me';
  return crypto.createHash('sha256').update(`${secret}|gateways`).digest();
}

/** Objekt verschlüsseln. */
function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

/** Entschlüsseln; leerer Text ergibt `{}`, manipulierte oder fremd verschlüsselte Daten werfen. */
function open(text) {
  if (!text) return {};
  if (!String(text).startsWith(PREFIX)) throw new Error('Unbekanntes Format der Zugangsdaten');
  const raw = Buffer.from(String(text).slice(PREFIX.length), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

/** Einzelnen Text verschlüsseln (Passwort, TOTP-Secret); leerer Text bleibt leer. */
function sealText(value) {
  return value ? seal({ v: String(value) }) : '';
}

/** Ist der gespeicherte Wert bereits verschlüsselt? */
const isSealed = (value) => String(value || '').startsWith(PREFIX);

/**
 * Gespeicherten Text lesen: Verschlüsseltes (`v1:`) wird entschlüsselt, Altbestand im
 * Klartext unverändert zurückgegeben – so klappt die Umstellung ohne Stichtag. Nicht entschlüsselbar (z. B. nach
 * Wechsel von BELEGBAUM_SECRET) → '' (Wert muss neu eingetragen bzw. die 2FA zurückgesetzt werden).
 */
function openText(value) {
  if (!value) return '';
  if (!isSealed(value)) return String(value);
  try {
    const box = open(value);
    return typeof box.v === 'string' ? box.v : '';
  } catch (_) {
    return '';
  }
}

module.exports = { seal, open, sealText, openText, isSealed };
