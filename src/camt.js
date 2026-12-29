'use strict';

/**
 * Bank statement in the ISO 20022 format CAMT → transactions, in the same form as `readBankCsv()`.
 *
 * Read are camt.053 (statement) and camt.052 (report of the day, which many banks offer for download), whatever the
 * version: names are compared without the namespace. camt.054 is refused, because it only repeats bookings that are in the
 * statement as well. Nothing is guessed: a booking that cannot be read is reported and left out.
 */

const { parseDate } = require('./csv');
const { round } = require('./utils');
const { parseXml, all, first, text } = require('./xml');

const MAX_TRANSACTIONS = 5000;
/** About 50 elements per booking. */
const MAX_ELEMENTS = 300000;
const REPORTS = { BkToCstmrStmt: 'Stmt', BkToCstmrAcctRpt: 'Rpt' };
// Field names in messages; the German ones are terms in src/locales/errors.de.js
const AMOUNT = 'Amount';
const BOOKING_DATE = 'Booking date';
/** Placeholders of the banks for "no reference". */
const NO_REFERENCE = /^(notprovided|nonref|none)$/i;

const badFile = (message) => Object.assign(new Error(message), { status: 400 });
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const firstText = (el, ...paths) => paths.map((p) => oneLine(text(el, p))).find(Boolean) || '';
const reference = (value) => (NO_REFERENCE.test(value) ? '' : value);

/** Unsigned amount as ISO 20022 writes it: digits with a decimal point; `null` if it is something else. */
function readAmount(el) {
  const value = el ? el.text.trim() : '';
  return /^\d{1,12}(\.\d{1,5})?$/.test(value) ? round(value) : null;
}

/** +1 for money in, -1 for money out. The indicator names the real direction, also for a reversal. */
const direction = (el) => ({ CRDT: 1, DBIT: -1 })[text(el, 'CdtDbtInd')] || 0;

const accountId = (el, path) => firstText(el, `${path}/Id/IBAN`, `${path}/Id/Othr/Id`).replace(/\s/g, '').toUpperCase();

/**
 * Name of the other side. Money in comes from the debtor, money out goes to the creditor; in a returned payment the roles
 * are those of the original one. Whoever holds the account of the statement is never the other side; the second role only
 * counts when an account proves that it is somebody else.
 */
function counterparty(details, sign, returned, ownAccount) {
  const party = (role) => ({
    account: accountId(details, `RltdPties/${role}Acct`),
    // Pty: from version 8 on
    name: firstText(details, `RltdPties/${role}/Nm`, `RltdPties/${role}/Pty/Nm`, `RltdPties/Ultmt${role}/Nm`, `RltdPties/Ultmt${role}/Pty/Nm`),
  });
  const [expected, second] = (sign > 0 !== returned ? ['Dbtr', 'Cdtr'] : ['Cdtr', 'Dbtr']).map(party);
  const isOwn = (p) => !!p.account && p.account === ownAccount;
  if (!isOwn(expected) && (expected.name || expected.account)) return expected.name;
  return isOwn(expected) || (second.account && ownAccount && !isOwn(second)) ? second.name : '';
}

/** Purpose as the client wrote it; without one the reference of the order, then the booking text of the bank. */
function purpose(details, entry) {
  const parts = [
    ...all(details, 'RmtInf/Ustrd'),
    ...all(details, 'RmtInf/Strd/CdtrRefInf/Ref'),
    ...all(details, 'RmtInf/Strd/RfrdDocInf/Nb'),
    ...all(details, 'RmtInf/Strd/AddtlRmtInf'),
  ].map((el) => oneLine(el.text));
  return oneLine([...new Set(parts)].join(' '))
    || reference(firstText(details, 'Refs/EndToEndId'))
    || firstText(details, 'AddtlTxInf')
    || firstText(entry, 'AddtlNtryInf');
}

/**
 * Amounts of the single payments in a collective credit, or `null` when the file does not break it down completely. Only
 * money in is split, because only that is matched to invoices.
 */
function splitAmounts(details, amount, currency) {
  if (details.length < 2 || amount <= 0) return null;
  const parts = details.map((d) => {
    const el = first(d, 'Amt') || first(d, 'AmtDtls/TxAmt/Amt');
    const value = readAmount(el);
    if (value === null || (el.attrs.Ccy || currency) !== currency) return null;
    return text(d, 'CdtDbtInd') === 'DBIT' ? -value : value;
  });
  if (parts.some((p) => !p)) return null;
  return round(parts.reduce((sum, p) => sum + p, 0)) === amount ? parts : null;
}

/** Bookings of one entry; throws with a message for the row if it cannot be read. */
function readEntry(entry, account, companyCurrency) {
  const amountEl = first(entry, 'Amt');
  const unsigned = readAmount(amountEl);
  if (unsigned === null) throw new Error(`${AMOUNT} “${amountEl ? oneLine(amountEl.text).slice(0, 40) : ''}” is not a valid number`);
  const sign = direction(entry);
  if (!sign) throw new Error('The booking does not say whether money came in or went out');
  const currency = amountEl.attrs.Ccy || companyCurrency;
  if (currency !== companyCurrency) throw new Error(`Booking in ${currency.slice(0, 10)}, but the company keeps its books in ${companyCurrency}`);
  const day = firstText(entry, 'BookgDt/Dt', 'BookgDt/DtTm', 'ValDt/Dt', 'ValDt/DtTm');
  if (!day) throw new Error('Booking date missing');
  // An ISO date may carry a time zone (2026-01-05Z)
  const date = parseDate(day.replace(/^(\d{4}-\d{2}-\d{2}).*$/, '$1'));
  if (!date) throw new Error(`${BOOKING_DATE} “${day.slice(0, 40)}” is not a valid date (allowed: YYYY-MM-DD or DD.MM.YYYY)`);

  const amount = sign * unsigned;
  const details = all(entry, 'NtryDtls/TxDtls');
  const parts = splitAmounts(details, amount, currency);
  const row = (d, value) => ({
    booking_date: date,
    amount: value,
    counterparty: d ? counterparty(d, Math.sign(value), text(entry, 'RvslInd') === 'true' || !!first(d, 'RtrInf'), account) : '',
    reference: purpose(d, entry),
    account,
    raw: JSON.stringify({
      format: 'camt',
      account,
      bank_reference: firstText(entry, 'AcctSvcrRef'),
      end_to_end_id: firstText(d, 'Refs/EndToEndId'),
      booking_text: firstText(entry, 'AddtlNtryInf'),
    }),
  });
  if (parts) return details.map((d, i) => row(d, parts[i]));
  return [row(details.length === 1 ? details[0] : null, amount)];
}

/**
 * @param {unknown} xml
 * @param {{ currency?: string }} [opts] currency of the company; bookings in another one are reported
 * @returns {{ rows: { booking_date: string, amount: number, counterparty: string, reference: string, account: string, raw: string }[],
 *   errors: { row: number, message: string }[], warnings: { row: number, message: string }[], accounts: string[] }}
 */
function readCamt(xml, { currency = 'EUR' } = {}) {
  if (typeof xml !== 'string' || !xml.trim()) throw badFile('The file is empty.');
  const root = parseXml(xml, { maxElements: MAX_ELEMENTS });
  const message = root.children.find((c) => REPORTS[c.local]);
  if (root.local !== 'Document' || !message) throw badFile('This is not a bank statement in the format CAMT.053 or CAMT.052.');

  const rows = [];
  const errors = [];
  const warnings = [];
  const accounts = new Set();
  let row = 0;
  for (const statement of all(message, REPORTS[message.local])) {
    const account = accountId(statement, 'Acct');
    if (account) accounts.add(account);
    for (const entry of all(statement, 'Ntry')) {
      row += 1;
      // The status may also be a code of the bank (Sts/Prtry); only BOOK is certainly booked
      if (first(entry, 'Sts') && firstText(entry, 'Sts/Cd', 'Sts') !== 'BOOK') {
        warnings.push({ row, message: 'Not booked yet, skipped' });
        continue;
      }
      try {
        const found = readEntry(entry, account, currency).filter((r) => r.amount);
        if (found.length) rows.push(...found);
        else warnings.push({ row, message: 'Row without an amount skipped' });
      } catch (e) {
        errors.push({ row, message: e.message });
      }
      if (rows.length > MAX_TRANSACTIONS) throw badFile('At most 5000 transactions per import');
    }
  }
  return { rows, errors, warnings, accounts: [...accounts] };
}

module.exports = { readCamt };
