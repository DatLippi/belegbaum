// Reading and writing numbers in input fields. The input type "number" is no option: how it reads a comma or a point depends on the
// language of the browser, not on that of Belegbaum. Chrome in English turns "450,50" into 45050, in German "1.234,56" into 1.23456.
// This module knows no HTML; attributes, hints and events are in numberInput.js.
import { at, getAdminLocale } from './i18n/admin.js';
import './i18n/locales/numbers.js';

/** Decimal separator of the interface language. */
export const decimalSeparator = () => (getAdminLocale() === 'en' ? '.' : ',');

/**
 * @typedef {{ value?: string, problem?: 'unreadable'|'ambiguous'|'decimals'|'min'|'max', readings?: string[] }} NumberRead
 *   either `value` with a point as decimal separator, '' for an empty field, or `problem`
 */

const unreadable = () => /** @type {NumberRead} */ ({ problem: 'unreadable' });

/**
 * Reads a number as people write it in German or English: "450,50", "450.50", "1.234,56", "1,234.56", "1 234,56 €".
 * A single separator before exactly three digits can mean both ("1.234"). Only the decimal separator of the interface language is
 * taken as such there, and only if the field allows three decimals; everything else is reported with the possible readings.
 * @param {string} text
 * @param {number} [decimals]  decimals the field allows
 * @param {string} [separator]
 * @returns {NumberRead}
 */
export function parseNumber(text, decimals = 2, separator = decimalSeparator()) {
  const entered = String(text ?? '').trim().replace(/^(?:\p{Sc}|EUR)\s*|\s*(?:\p{Sc}|EUR)$/giu, '');
  // Only blanks are no empty field: `required` would let them pass, and they would count as 0
  if (!entered) return text ? unreadable() : { value: '' };
  const sign = /^[-−–]/.test(entered) ? '-' : '';
  let s = entered.replace(/^[-−–+]\s*/, '');

  /** @returns {NumberRead} */
  const result = (/** @type {string} */ whole, fraction = '') => {
    const rest = fraction.replace(/0+$/, '');
    if (rest.length > decimals) return { problem: 'decimals' };
    const digits = whole.replace(/^0+(?=\d)/, '') || '0';
    const value = rest ? `${digits}.${rest}` : digits;
    return { value: value === '0' ? value : sign + value };
  };

  // Spaces and apostrophes only ever group digits, so the separator after them is the decimal one
  const spaced = /^(\d{1,3}(?:[\s'’]\d{3})+)(?:[.,](\d*))?$/.exec(s);
  if (spaced) return result(spaced[1].replace(/\D/g, ''), spaced[2]);
  if (/^\d+$/.test(s)) return result(s);
  if (!/^[\d.,]*\d[\d.,]*$/.test(s)) return unreadable();

  const both = /^(\d{1,3}(?:\.\d{3})+),(\d*)$/.exec(s) || /^(\d{1,3}(?:,\d{3})+)\.(\d*)$/.exec(s);
  if (both) return result(both[1].replace(/\D/g, ''), both[2]);
  if (/^\d{1,3}(?:(?:\.\d{3}){2,}|(?:,\d{3}){2,})$/.test(s)) return result(s.replace(/\D/g, ''));

  const single = /^(\d*)([.,])(\d*)$/.exec(s);
  if (!single) return unreadable();
  const [, whole, used, fraction] = single;
  if (/^[1-9]\d{0,2}$/.test(whole) && fraction.length === 3 && !(used === separator && decimals >= 3)) {
    const readings = [`${sign}${whole}${fraction}`];
    const asDecimal = result(whole, fraction);
    if (asDecimal.value !== undefined) readings.push(asDecimal.value);
    return { problem: 'ambiguous', readings };
  }
  return result(whole, fraction);
}

/** A stored number for an input field: decimal separator of the interface language, no grouping. */
export const formatNumber = (/** @type {any} */ value) => String(value ?? '').replace('.', decimalSeparator());

/**
 * What a field made with `numeric()` contains. The value it was filled with counts as long as nobody changed the text, even if the
 * field itself would not accept it (older entry with more decimals).
 * @param {HTMLInputElement} input
 * @returns {NumberRead}
 */
export function readField(input) {
  const { number, min, max, raw, shown } = input.dataset;
  const read = raw !== undefined && input.value === shown ? { value: raw } : parseNumber(input.value, Number(number));
  if (!read.value) return read;
  if (min !== undefined && Number(read.value) < Number(min)) return { problem: 'min' };
  if (max !== undefined && Number(read.value) > Number(max)) return { problem: 'max' };
  return read;
}

/** Message for a problem of `readField()`, in the interface language. */
export function problemText(/** @type {HTMLInputElement} */ input, /** @type {NumberRead} */ { problem, readings = [] }) {
  const { number, min, max } = input.dataset;
  if (problem === 'min') return at('numbers.min', { limit: formatNumber(min) });
  if (problem === 'max') return at('numbers.max', { limit: formatNumber(max) });
  if (problem === 'decimals') return at('numbers.decimals', { n: Number(number) });
  if (problem === 'ambiguous') return at(readings.length > 1 ? 'numbers.ambiguous' : 'numbers.ambiguous_one', { text: input.value.trim() });
  return at('numbers.unreadable', { example: formatNumber('1234.56') });
}

/** Fields that are hidden do not apply at the moment; nobody could correct them either. */
export const applies = (/** @type {HTMLInputElement} */ input) => !input.disabled && !input.closest('[hidden]');

/**
 * Value of a field for sending: text with a point as decimal separator, '' if empty. Throws instead of passing on a number nobody
 * meant; before that, `checkForm()` resp. `checkNumbers()` shows the problem at the field.
 * @param {HTMLInputElement} input
 */
export function fieldValue(input) {
  const read = readField(input);
  if (read.problem === undefined) return read.value;
  if (!applies(input)) return '';
  throw new Error(problemText(input, read));
}

/** The same as a number for calculations while typing: null if empty, NaN if the text is not clear (yet). */
export function numberOf(/** @type {HTMLInputElement} */ input) {
  const read = readField(input);
  if (read.problem !== undefined) return NaN;
  return read.value === '' ? null : Number(read.value);
}
