'use strict';

/**
 * Server error messages in the language of the interface (ADR-0008). The code throws English messages;
 * `localizeErrors` puts them into German in the response using src/locales/errors.de.js – also for requests without a
 * language, because German is the default of the API. Unknown messages stay as they are.
 * test/errorMessages.test.js checks completeness against all messages in the source code.
 */

const { MESSAGES, TERMS, ENGLISH } = require('./locales/errors.de');

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** Inserted values with a pattern (report builder: "Grouping 2" …). @type {Array<[RegExp, string]>} */
const TERM_PATTERNS = [
  [/^Grouping (\d+)$/, 'Gruppierung $1'],
  [/^Metric (\d+)$/, 'Kennzahl $1'],
];

/**
 * Patterns (with placeholders or prefix) → fixed text parts; more specific ones (longer fixed text) first. Matching
 * works without regular expressions (indexOf, linear): regexes with several `(.+?)` ran into cubic backtracking on long
 * values from requests and blocked the whole instance (ReDoS).
 */
const PATTERNS = Object.entries(MESSAGES)
  .filter(([en]) => /\{\d+\}/.test(en) || en.endsWith(' '))
  .map(([en, de]) => {
    const order = [...en.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
    return { parts: en.split(/\{\d+\}/), de, order, prefix: en.endsWith(' '), weight: en.replace(/\{\d+\}/g, '').length };
  })
  .sort((a, b) => b.weight - a.weight);

/**
 * Check a message against a pattern: fixed parts in order (placeholders may be empty, shortest match like `(.*?)`).
 * @returns {{ values: string[], rest: string } | null}
 */
function matchPattern(p, message) {
  if (!message.startsWith(p.parts[0])) return null;
  let pos = p.parts[0].length;
  const values = [];
  for (let i = 1; i < p.parts.length; i++) {
    const lit = p.parts[i];
    const last = i === p.parts.length - 1;
    let idx;
    if (last && !p.prefix) {
      if (!message.endsWith(lit)) return null;
      idx = message.length - lit.length;
    } else {
      if (!lit) return null; // two placeholders without text in between: ambiguous
      idx = message.indexOf(lit, pos);
    }
    if (idx < pos) return null;
    values.push(message.slice(pos, idx));
    pos = idx + lit.length;
  }
  if (!p.prefix && pos !== message.length) return null;
  return { values, rest: message.slice(pos) };
}

/** @type {Map<string, string> | null} */
let reportTerms = null;
/** English report builder terms (field, operator …) → German ones; loaded only when needed. */
function reportTerm(v) {
  if (!reportTerms) reportTerms = require('./reportBuilder').labelTermsDe();
  return reportTerms.get(v);
}

/** Translate an inserted value (`{0t}`): a term, a list of terms or a message of its own; otherwise unchanged. */
function term(v) {
  if (has(TERMS, v)) return TERMS[v];
  for (const [re, out] of TERM_PATTERNS) if (re.test(v)) return v.replace(re, out);
  const known = reportTerm(v);
  if (known) return known;
  const list = v.split(', ');
  if (list.length > 1 && list.every((x) => has(TERMS, x))) return list.map((x) => TERMS[x]).join(', ');
  return toGerman(v);
}

/** `{0d}`: an ISO date the German way; anything else stays as it is. */
const germanDate = (v) => v.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3.$2.$1');

/** `{0n}`: an amount with two decimals the German way (`-1234.50` → `-1.234,50`); anything else stays as it is. */
const germanAmount = (v) => (/^-?\d{1,15}\.\d{2}$/.test(v)
  ? `${v.slice(0, -3).replace(/\B(?=(\d{3})+$)/g, '.')},${v.slice(-2)}`
  : v);

const FORMATS = { t: term, d: germanDate, n: germanAmount };

/** @param {string} message */
function toGerman(message) {
  if (has(MESSAGES, message)) return MESSAGES[message];
  for (const p of PATTERNS) {
    const m = matchPattern(p, message);
    if (!m) continue;
    // One pass over the template: a value that itself contains `{1}` is not filled in again
    const out = p.de.replace(/\{(\d+)([tdn]?)\}/g, (_, n, format) => {
      const value = m.values[p.order.indexOf(Number(n))];
      return format ? FORMATS[format](value) : value;
    });
    return p.prefix ? out + m.rest : out;
  }
  return message;
}

/**
 * Put a message from the code into the language `locale` (`en`, otherwise German). Unknown messages stay unchanged.
 * @param {unknown} message
 * @param {string} [locale]
 */
function translateError(message, locale) {
  if (typeof message !== 'string' || !message) return message;
  if (locale === 'en') return has(ENGLISH, message) ? ENGLISH[message] : message;
  return toGerman(message);
}

const LOCALES = ['de', 'en'];

/** Language for error messages: displayed interface (header) → portal company → user → German. */
function errorLocale(req) {
  const header = String(req.headers['x-ui-locale'] || '').slice(0, 2).toLowerCase();
  if (LOCALES.includes(header)) return header;
  if (req.portalCompany && req.portalCompany.locale) return req.portalCompany.locale;
  if (req.user && req.user.locale) return req.user.locale;
  return 'de';
}

/** Fields with a message: of the response itself, of `data` and of the entries in a list. */
const FIELDS = ['error', 'message', 'notice', 'reason', 'blocked_text', 'mail_error'];
const RECORD_FIELDS = ['error', 'notice', 'reason', 'last_error', 'config_error'];
/** Lists of notes below `data`; their entries are texts or objects with `message`. */
const NOTE_LISTS = ['errors', 'warnings', 'issues'];
/** Lists of records below `data` whose entries can carry an error of their own. */
const RECORD_LISTS = ['items', 'skipped', 'recent_failures'];

/**
 * Copy of `obj` with translated fields; the same object if there is nothing to translate.
 * @param {any} obj
 * @param {string[]} fields
 * @param {string} locale
 */
function translateFields(obj, fields, locale) {
  if (!obj || typeof obj !== 'object') return obj;
  let out = obj;
  for (const field of fields) {
    if (typeof obj[field] !== 'string') continue;
    const text = translateError(obj[field], locale);
    if (text !== obj[field]) out = out === obj ? { ...obj, [field]: text } : Object.assign(out, { [field]: text });
  }
  return out;
}

/** Translate the messages in `data`: list of records, or an object with lists of notes and records. */
function translateData(data, locale) {
  if (!data || typeof data !== 'object') return data;
  if (Array.isArray(data)) return data.map((row) => translateFields(row, RECORD_FIELDS, locale));
  const out = { ...translateFields(data, RECORD_FIELDS, locale) };
  for (const key of NOTE_LISTS) {
    if (Array.isArray(out[key])) out[key] = out[key].map((x) => (typeof x === 'string' ? translateError(x, locale) : translateFields(x, ['message', 'error'], locale)));
  }
  for (const key of RECORD_LISTS) if (Array.isArray(out[key])) out[key] = out[key].map((x) => translateFields(x, RECORD_FIELDS, locale));
  return out;
}

/** Records nested in `data` that carry messages of their own: e-invoice preview, mailbox, integrity check, last backup. */
const NESTED = ['invoice', 'config', 'chain', 'archive', 'backup'];

/**
 * Express middleware: puts the messages in JSON responses into the language of the request – `error`, `message` …
 * of the response itself, messages per row/document (`data.errors[].message`, `data.items[].error` …) and stored
 * errors of records (`last_error`). Other texts are left alone, above all the entries of the log and the hash chain.
 */
function localizeErrors(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(body);
    const locale = errorLocale(req);
    const out = { ...translateFields(body, FIELDS, locale) };
    if (out.data && typeof out.data === 'object') {
      out.data = translateData(out.data, locale);
      for (const key of NESTED) if (!Array.isArray(out.data) && out.data[key]) out.data[key] = translateData(out.data[key], locale);
    }
    return json(out);
  };
  next();
}

module.exports = { translateError, errorLocale, localizeErrors };
