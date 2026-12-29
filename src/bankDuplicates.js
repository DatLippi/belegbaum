'use strict';

/**
 * Transactions of a statement that are already stored.
 *
 * Every stored transaction accounts for at most one row of the file. Two equal bookings in one statement (the same fee twice
 * on one day) therefore both stay, and importing the file again adds neither. Two CSV files of one bank have equal texts. A
 * CAMT file words the same booking differently than a CSV file, and the report of the day (camt.052) differently than the
 * statement (camt.053). There the reference of the bank, a matching purpose or the name is enough.
 */

/** @typedef {{ booking_date: string, amount: number, counterparty: string, reference: string, account?: string, raw?: string }} Transaction */

const MIN_TEXT = 3;
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const bucketKey = (t) => `${String(t.booking_date).slice(0, 10)}|${Math.round(Number(t.amount) * 100)}`;

/** Reference the bank gave the booking; only CAMT has one (see `raw` in src/camt.js). */
function bankReference(t) {
  if (!t.account) return '';
  try {
    const reference = plain(JSON.parse(t.raw || '{}').bank_reference);
    return ['nonref', 'notprovided'].includes(reference) ? '' : reference;
  } catch (_) {
    return '';
  }
}

const prepare = (t) => ({
  account: t.account || '',
  name: plain(t.counterparty),
  purpose: plain(t.reference),
  digits: String(t.reference || '').match(/\d+/g) || [],
  bankReference: bankReference(t),
  used: false,
});

const similar = (a, b) => Math.min(a.length, b.length) >= MIN_TEXT && (a.includes(b) || b.includes(a));
/** One purpose contains the other, with whole numbers: RE-1 is not in RE-10. */
function similarPurpose(a, b) {
  if (!similar(a.purpose, b.purpose)) return false;
  const [short, long] = a.purpose.length <= b.purpose.length ? [a, b] : [b, a];
  return short.purpose === long.purpose || short.digits.every((d) => long.digits.includes(d));
}
/** Different wording is only expected when a CAMT file is involved; it names the account, which must not differ then. */
const mayDiffer = (a, b) => !!(a.account || b.account) && (!a.account || !b.account || a.account === b.account);

/** From the surest to the weakest sign; a stored transaction goes to the surest row. */
const RULES = [
  (a, b) => a.account === b.account && a.name === b.name && a.purpose === b.purpose,
  (a, b) => !!a.bankReference && a.account === b.account && a.bankReference === b.bankReference,
  (a, b) => mayDiffer(a, b) && similarPurpose(a, b),
  // The same payer, unless both purposes carry a number and so name different things
  (a, b) => mayDiffer(a, b) && similar(a.name, b.name) && !(a.digits.length && b.digits.length),
  // One of the files has neither name nor purpose: nothing speaks against the same booking
  (a, b) => mayDiffer(a, b) && ((!a.name && !a.purpose) || (!b.name && !b.purpose)),
];

/**
 * @param {Transaction[]} rows rows of the file
 * @param {Transaction[]} stored transactions of the company, at least those on the days of the file
 * @returns {Set<number>} indexes of the rows that are already stored
 */
function findDuplicates(rows, stored) {
  /** @type {Map<string, ReturnType<typeof prepare>[]>} */
  const buckets = new Map();
  for (const t of stored) {
    const key = bucketKey(t);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(prepare(t));
  }
  const prepared = rows.map(prepare);
  const duplicates = new Set();
  for (const rule of RULES) {
    rows.forEach((r, i) => {
      if (duplicates.has(i)) return;
      const hit = (buckets.get(bucketKey(r)) || []).find((s) => !s.used && rule(prepared[i], s));
      if (!hit) return;
      hit.used = true;
      duplicates.add(i);
    });
  }
  return duplicates;
}

module.exports = { findDuplicates };
