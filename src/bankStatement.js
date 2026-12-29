'use strict';

/**
 * Bank statement as CSV → transactions. Every bank names its columns differently and many files begin with account
 * details, so header row and columns come from `src/csvTable.js`: as assigned by the user, otherwise as suggested.
 * A row that cannot be read is reported and never booked with a guessed value.
 */

const { numStrict, parseDate } = require('./csv');
const { describeTable, mapTable } = require('./csvTable');
const { BANK_FIELDS, BANK_REQUIRED } = require('./importFields');
const { round } = require('./utils');

const MAX_TRANSACTIONS = 5000;
/** The database column holds 12 digits before the decimal point; more is not an amount but e.g. a reference number. */
const AMOUNT_LIMIT = 1e12;
// Field names in messages; the German ones are terms in src/locales/errors.de.js
const AMOUNT = 'Amount';
const BOOKING_DATE = 'Booking date';

function describeBankCsv(csv, headerRow) {
  const table = describeTable(csv, BANK_FIELDS, { required: BANK_REQUIRED, headerRow });
  // One signed amount is enough; separate columns for in and out are only suggested without it
  if (table.mapping.amount !== undefined) {
    delete table.mapping.credit;
    delete table.mapping.debit;
  }
  return table;
}

/** Amount as banks write it: also `119,00-`, `−119,00` and `119,00 CHF`. Empty → null. */
function readAmount(value) {
  const text = String(value).replace(/\u2212/g, '-').trim().replace(/^[a-z]{3}\s*(?=[\d+-])/i, '').replace(/([\d-])\s*[a-z]{3}$/i, '$1');
  const n = numStrict(/\d\s*-$/.test(text) ? `-${text.slice(0, -1)}` : text);
  if (Number.isNaN(n) || Math.abs(n) >= AMOUNT_LIMIT) throw new Error(`${AMOUNT} “${value}” is not a valid number`);
  return n;
}

/** Signed amount of a row; with separate columns money in is positive and money out negative, whatever its sign. */
function rowAmount(r) {
  const amount = readAmount(r.amount);
  if (amount !== null) return round(amount);
  return round(Math.abs(readAmount(r.credit) || 0) - Math.abs(readAmount(r.debit) || 0));
}

/** Booking date: like the CSV import, also `05/01/2026` (day first) and with a time behind it. */
function readBookingDate(value) {
  const day = String(value).trim().replace(/^(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?:[ T,].*)?$/, '$1.$2.$3');
  if (!day) throw new Error('Booking date missing');
  const date = parseDate(day);
  if (!date) throw new Error(`${BOOKING_DATE} “${value}” is not a valid date (allowed: YYYY-MM-DD or DD.MM.YYYY)`);
  return date;
}

/**
 * @param {unknown} csv
 * @param {{ mapping?: unknown, headerRow?: unknown }} [opts] `mapping`: field → index of the column (0 = first)
 * @returns {{ rows: { booking_date: string, amount: number, counterparty: string, reference: string, raw: string }[],
 *   errors: { row: number, message: string }[], warnings: { row: number, message: string }[] }}
 */
function readBankCsv(csv, { mapping, headerRow } = {}) {
  const table = mapTable(csv, BANK_FIELDS, { mapping, headerRow, required: BANK_REQUIRED });
  if (table.rows.length > MAX_TRANSACTIONS) throw Object.assign(new Error('At most 5000 transactions per import'), { status: 400 });
  const rows = [];
  const errors = [];
  const warnings = [];
  table.rows.forEach((r, i) => {
    try {
      const amount = rowAmount(r);
      if (!amount) {
        warnings.push({ row: i + 1, message: 'Row without an amount skipped' });
        return;
      }
      rows.push({ booking_date: readBookingDate(r.booking_date), amount, counterparty: r.counterparty, reference: r.reference, raw: table.raws[i] });
    } catch (e) {
      errors.push({ row: i + 1, message: e.message });
    }
  });
  return { rows, errors, warnings };
}

module.exports = { describeBankCsv, readBankCsv };
