'use strict';

/**
 * GiroCode on the invoice PDF: a QR code that fills in a SEPA transfer in the client's banking app. On by default
 * (companies.girocode).
 *
 * Source (read 2026-12-29): European Payments Council, EPC069-12, version 3.0 of 2022-09-13
 * https://www.europeanpaymentscouncil.eu/document-library/guidance-documents/quick-response-code-guidelines-enable-data-capture-initiation
 * - error correction level M, at most QR version 13 (331 bytes), lines separated by LF, nothing after the last one
 * - version 002 needs a BIC only for accounts outside the EEA
 * - the invoice has to show the same data as plain text (see `drawBankDetails()` in src/pdf.js)
 *
 * SEPA countries: EPC409-09, version 8.0
 * https://www.europeanpaymentscouncil.eu/sites/default/files/kb/file/2025-12/EPC409-09%20EPC%20List%20of%20SEPA%20Scheme%20Countries%20v8.0.pdf
 */
const QRCode = require('qrcode');
const { bankAccount } = require('./exports');
const { round } = require('./utils');
const demoMode = require('./demoMode');

const EEA = new Set('AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' '));
const SEPA_WITH_BIC = new Set('AD AL CH GB GI MC MD ME MK RS SM VA'.split(' '));
const MAX_AMOUNT = 999999999.99;
const MAX_BYTES = 331; // fits into QR version 13

/** One line of the code: a line break in a value would move all fields after it. */
const oneLine = (value, max) => [...String(value || '').replace(/[\s\p{Cc}]+/gu, ' ').trim()].slice(0, max).join('').trim();

/**
 * Account holder named in the free-text bank details ("Kontoinhaber: …"), else empty. Banks compare the name with the
 * account, and a trade name on the invoice often differs from it.
 */
function accountHolder(text) {
  const m = /(?:Kontoinhaber(?:in)?|Account holder)[ \t]*:[ \t]*(?:\r?\n[ \t]*)?([^\r\n·|;]{1,200})/i.exec(String(text || '').slice(0, 2000));
  if (!m) return '';
  return m[1]
    // Account data on the same line, with or without its label; "Bank" alone can be part of the name
    .replace(/(?:^|[\s,(/–-]+)(?:(?:IBAN|BIC|SWIFT|BLZ|Kontonummer)\b|Konto(?:-?Nr\.?)?[\s:]*\d|Bank[ \t]*:).*$/i, '')
    .replace(/(?:^|[\s,(/–-]+)[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3}.*$/, '')
    // The name of the bank after a comma or a slash
    .replace(/(?:,|\s\/)\s*[^,/]*(?:bank|sparkasse)\b.*$/i, '')
    .trim();
}

/**
 * Transfer data for a document, or `null` when a code would be wrong: switched off, not a regular invoice, cancelled, paid or
 * credited, another currency than euro, or no account that a SEPA transfer reaches.
 * @param {Record<string, any>} doc  document as `toDocShape()` returns it
 * @param {Record<string, any>} company
 * @returns {{ name: string, iban: string, amount: number, reference: string, payload: string } | null}
 */
function girocode(doc, company) {
  // Nobody should try out a transfer for an invented invoice of the public demo
  if (demoMode.enabled()) return null;
  if (!company || !company.girocode || doc.kind !== 'invoice' || doc.invoice_type !== 'invoice') return null;
  if (doc.credited || ['paid', 'cancelled'].includes(doc.status)) return null;
  if (String(doc.currency || company.currency || 'EUR').toUpperCase() !== 'EUR') return null;
  const amount = round(doc.balance);
  if (!(amount >= 0.01 && amount <= MAX_AMOUNT)) return null;
  const { iban, bic } = bankAccount(company.bank_details);
  if (!iban) return null;
  const country = iban.slice(0, 2);
  if (!EEA.has(country) && !(SEPA_WITH_BIC.has(country) && bic)) return null;
  const name = oneLine(accountHolder(company.bank_details) || company.name, 70);
  const reference = oneLine(doc.number, 140);
  if (!name || !reference) return null;
  // Fields 9 and 10 (purpose, structured reference) stay empty
  const payload = ['BCD', '002', '1', 'SCT', bic || '', name, iban, `EUR${amount.toFixed(2)}`, '', '', reference].join('\n');
  if (Buffer.byteLength(payload, 'utf8') > MAX_BYTES) return null;
  return { name, iban, amount, reference, payload };
}

/** Modules of the QR code: `size` per side and `isDark(row, column)`. */
function qrModules(payload) {
  const { modules } = QRCode.create([{ data: Buffer.from(payload, 'utf8'), mode: 'byte' }], { errorCorrectionLevel: 'M' });
  return { size: modules.size, isDark: (row, column) => !!modules.get(row, column) };
}

module.exports = { girocode, qrModules, accountHolder };
