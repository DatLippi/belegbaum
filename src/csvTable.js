'use strict';

/**
 * Reading a CSV file whose columns are assigned to fields: find separator and header row, suggest a column per field,
 * check the assignment and turn the rows into `{ field: value }`. The fields come from `src/importFields.js`.
 */

const { MAX_RECORDS, splitRecords, pick } = require('./csv');

/** So many records at the start of a file are searched for the header row (bank statements begin with account details). */
const HEAD_RECORDS = 30;
const DELIMITERS = [';', ',', '\t'];
const SAMPLES = 3;
const PREVIEW_LENGTH = 80;

const invalid = (message) => Object.assign(new Error(message), { status: 400 });
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const shorten = (s) => {
  const line = String(s).replace(/\s+/g, ' ').trim();
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line;
};

/** Words of a column name without case, umlauts, accents and special characters: "Straße/Nr." → ["strasse", "nr"]. */
function words(name) {
  return String(name)
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
const compact = (name) => words(name).join('');

/**
 * Words that give a column another meaning: "Kunde Nr." is not the client's name, "Betrag Steuer" not the amount.
 * A column with one of them is only suggested if the word belongs to the name of the field.
 */
const OTHER_MEANING = new Set(
  ('nr nummer no number id kennung code typ type art iban bic konto account bank steuer ust mwst vat tax netto net saldo balance ' +
    'waehrung currency skonto rabatt mail email telefon ort plz strasse status faellig faelligkeit bis von gebuehr fee ' +
    'mandatsreferenz glaeubiger ursprungsbetrag original soll haben eingang ausgang credit debit out').split(' ')
);

/** Does the column name contain the words of `name` in a row and otherwise nothing that changes the meaning? */
function containsWords(column, name) {
  if (!name.length || column.length <= name.length) return false;
  const at = column.findIndex((_, i) => name.every((w, k) => column[i + k] === w));
  return at >= 0 && column.every((w, i) => (i >= at && i < at + name.length) || !OTHER_MEANING.has(w));
}

/**
 * Suggest a column per field; each column at most once, the surest matches first: known name, same name in another
 * notation, name within a longer one ("Betrag (EUR)").
 * @param {string[]} header
 * @param {Record<string, import('./importFields').Field>} fields
 * @param {{ exactOnly?: boolean }} [opts]
 * @returns {Record<string, number>}
 */
function suggest(header, fields, { exactOnly = false } = {}) {
  const lower = header.map((h) => h.toLowerCase());
  const compacted = header.map(compact);
  const split = header.map(words);
  const stages = [
    (f) => f.aliases.map((a) => (i) => lower[i] === a),
    (f) => [...f.aliases, ...f.hints].map((a) => compact(a)).map((a) => (i) => compacted[i] === a),
    ...(exactOnly ? [] : [(f) => [...f.aliases, ...f.hints].map((a) => words(a)).map((a) => (i) => containsWords(split[i], a))]),
  ];
  const mapping = {};
  const used = new Set();
  for (const stage of stages) {
    for (const [key, f] of Object.entries(fields)) {
      if (has(mapping, key)) continue;
      for (const matches of stage(f)) {
        const i = header.findIndex((h, idx) => h && !used.has(idx) && matches(idx));
        if (i < 0) continue;
        mapping[key] = i;
        used.add(i);
        break;
      }
    }
  }
  return mapping;
}

/** Width of the table: the number of cells that most records share, and how many do. Lines of text do not count. */
function commonWidth(records) {
  const counts = new Map();
  for (const { length } of records) if (length > 1) counts.set(length, (counts.get(length) || 0) + 1);
  let best = { width: 1, rows: 0 };
  for (const [width, rows] of counts) if (rows > best.rows || (rows === best.rows && width > best.width)) best = { width, rows };
  return best;
}

/** Header row = record with the most recognised fields, without any the first one as wide as the table. */
function findHeader(records, fields) {
  const known = records.map((cells) => Object.keys(suggest(cells, fields, { exactOnly: true })).length);
  const most = Math.max(0, ...known);
  const { width, rows } = commonWidth(records);
  const index = most > 0 ? known.indexOf(most) : Math.max(0, records.findIndex((cells) => cells.length === width));
  return { index, score: [most, rows, width] };
}

/** Separator with which the start of the file yields the most recognised fields, then the most even table. */
function detect(text, fields) {
  let best = null;
  let failure = null;
  for (const delimiter of DELIMITERS) {
    let head;
    try {
      head = splitRecords(text, delimiter, { stopAfter: HEAD_RECORDS });
    } catch (e) {
      failure = failure || e; // e.g. too long a cell, because this is not the separator
      continue;
    }
    if (!head.length) continue;
    const { index, score } = findHeader(head, fields);
    const step = best ? score.findIndex((n, i) => n !== best.score[i]) : 0;
    if (!best || (step >= 0 && score[step] > best.score[step])) best = { delimiter, index, score, head };
  }
  if (!best && failure) throw failure;
  return best;
}

/** @param {unknown} csv @param {Record<string, import('./importFields').Field>} fields @param {unknown} headerRow */
function readTable(csv, fields, headerRow) {
  const text = String(csv || '').replace(/^\ufeff/, '');
  const found = detect(text, fields);
  if (!found) throw invalid('The file contains no rows.');
  let index = found.index;
  if (headerRow !== undefined && headerRow !== null) {
    if (typeof headerRow !== 'number' || !Number.isInteger(headerRow) || headerRow < 0 || headerRow >= found.head.length) throw invalid('Invalid header row');
    index = headerRow;
  }
  /** @type {string[]} */
  const raws = [];
  const records = splitRecords(text, found.delimiter, { max: MAX_RECORDS + index, raws });
  return { head: found.head, headerRow: index, header: records[index], rows: records.slice(index + 1), raws: raws.slice(index + 1) };
}

/** Assigned columns after checking: only known fields and existing columns, required fields present. */
function checkMapping(mapping, fields, required, columnCount) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw invalid('Invalid column assignment');
  /** @type {Record<string, number>} */
  const out = {};
  for (const [key, index] of Object.entries(mapping)) {
    if (!has(fields, key)) throw invalid('Invalid column assignment');
    if (index === null) continue;
    if (!Number.isInteger(index) || index < 0 || index >= columnCount) throw invalid('Invalid column assignment');
    out[key] = index;
  }
  for (const { any, label } of required) {
    if (!any.some((key) => has(out, key))) throw invalid(`Please assign a column to “${label}”.`);
  }
  return out;
}

/**
 * Columns with sample values, suggestion and the first lines (to choose another header row).
 * @param {unknown} csv
 * @param {Record<string, import('./importFields').Field>} fields
 * @param {{ required: import('./importFields').Required, headerRow?: unknown }} opts
 */
function describeTable(csv, fields, { required, headerRow }) {
  const t = readTable(csv, fields, headerRow);
  // Data rows can be wider than the header (a missing name at the end): those columns can be assigned too
  const width = t.rows.reduce((n, cells) => Math.max(n, cells.length), t.header.length);
  const columns = Array.from({ length: width }, (_, index) => {
    const samples = [];
    for (const cells of t.rows) {
      if (cells[index]) samples.push(shorten(cells[index]));
      if (samples.length === SAMPLES) break;
    }
    return { index, name: t.header[index] || '', samples };
  }).filter((c) => c.name || c.samples.length);
  const inOneOf = (key) => required.find((r) => r.any.includes(key));
  return {
    header_row: t.headerRow,
    lines: t.head.map((cells) => shorten(cells.filter(Boolean).join(' · '))),
    row_count: t.rows.length,
    columns,
    fields: Object.keys(fields).map((key) => ({ key, required_any: inOneOf(key) ? inOneOf(key).any : null })),
    mapping: suggest(t.header, fields),
  };
}

/**
 * Rows as `{ field: value }` by an assignment; without one the suggestion counts. Fields without a column are empty.
 * @param {unknown} csv
 * @param {Record<string, import('./importFields').Field>} fields
 * @param {{ mapping?: unknown, headerRow?: unknown, required: import('./importFields').Required }} opts
 */
function mapTable(csv, fields, { mapping, headerRow, required }) {
  const t = readTable(csv, fields, headerRow);
  const width = t.rows.reduce((n, cells) => Math.max(n, cells.length), t.header.length);
  const assigned = checkMapping(mapping === undefined || mapping === null ? suggest(t.header, fields) : mapping, fields, required, width);
  const keys = Object.keys(fields);
  const rows = t.rows.map((cells) => Object.fromEntries(keys.map((key) => [key, (has(assigned, key) && cells[assigned[key]]) || ''])));
  return { rows, raws: t.raws };
}

/** Row of `parseCsv` as `{ field: value }`, by the known column names only (import without an assignment). */
const byAlias = (row, fields) => Object.fromEntries(Object.entries(fields).map(([key, f]) => [key, pick(row, ...f.aliases)]));

module.exports = { describeTable, mapTable, byAlias, suggest };
