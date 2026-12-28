'use strict';

/**
 * Reads the error messages from the source code (for test/errorMessages.test.js): `error: '…'` in JSON responses,
 * `httpError(4xx, '…')`, `Object.assign(new Error('…'), { status })`, `bad('…')` (report builder) and `new Error('…')`
 * in the importer (row errors). Template literals become patterns: `${…}` → `{0}`, `{1}` ….
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'fonts' ? [] : files(p);
    return e.name.endsWith('.js') ? [p] : [];
  });
}

/** Content of a template literal → pattern with {0}, {1} … (nested `${…}` are left out). */
function toPattern(body) {
  let out = '';
  let n = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '$' && body[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < body.length && depth) {
        if (body[i] === '{') depth++;
        else if (body[i] === '}') depth--;
        i++;
      }
      i--;
      out += `{${n++}}`;
    } else out += body[i];
  }
  return out;
}

const STRING = String.raw`'((?:[^'\\]|\\.)*)'|\`((?:[^\`\\]|\\.)*)\``;
const RULES = [
  new RegExp(String.raw`\berror:\s*(?:${STRING})`, 'g'),
  new RegExp(String.raw`httpError\(\s*\d{3}\s*,\s*(?:${STRING})`, 'g'),
  new RegExp(String.raw`Object\.assign\(\s*new Error\(\s*(?:${STRING})\s*\)\s*,\s*\{\s*status`, 'g'),
  new RegExp(String.raw`\bbad\(\s*(?:${STRING})`, 'g'),
];
const IMPORTER_RULES = [new RegExp(String.raw`new Error\(\s*(?:${STRING})`, 'g'), new RegExp(String.raw`message:\s*(?:${STRING})`, 'g')];
// Error texts returned by helper functions or set by the central error handler
const RETURN_RULE = new RegExp(String.raw`return\s+(?:${STRING})`, 'g');
const HANDLER_RULE = new RegExp(String.raw`(?:message:|\|\||[?:])\s*(?:${STRING})`, 'g');
const RETURNING_FUNCTIONS = ['depositApplyError', 'quoteAcceptanceError'];

/** Body of a top-level function (up to the next line that contains only `}`). */
function functionBody(text, name) {
  const start = text.indexOf(`function ${name}(`);
  if (start < 0) return '';
  const end = text.indexOf('\n}\n', start);
  return text.slice(start, end < 0 ? undefined : end);
}

/** @returns {Map<string, string[]>} pattern → places (file:line) */
function scanMessages() {
  const found = new Map();
  for (const file of files(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    const base = path.basename(file);
    /** @type {Array<[RegExp, string]>} rule + text to search */
    const jobs = RULES.map((r) => [r, text]);
    if (base === 'importer.js') for (const r of IMPORTER_RULES) jobs.push([r, text]);
    if (base === 'errorHandler.js') jobs.push([HANDLER_RULE, text]);
    if (base === 'documents.js') for (const fn of RETURNING_FUNCTIONS) jobs.push([RETURN_RULE, functionBody(text, fn)]);
    for (const [rule, haystack] of jobs) {
      for (const m of haystack.matchAll(rule)) {
        const raw = m[1] !== undefined ? m[1].replace(/\\'/g, "'") : toPattern(m[2]);
        // only sentences (capital letter/placeholder/quotation mark at the start and a space), no keys such as 'http'
        if (!raw || !/[a-zäöüß]/i.test(raw) || !/\s/.test(raw.trim()) && !/^[A-ZÄÖÜ]/.test(raw)) continue;
        const line = text.slice(0, text.indexOf(m[0])).split('\n').length;
        const where = `${path.relative(path.join(SRC, '..'), file)}:${line}`;
        found.set(raw, [...(found.get(raw) || []), where]);
      }
    }
  }
  return found;
}

module.exports = { scanMessages, toPattern };
