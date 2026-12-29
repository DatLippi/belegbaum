'use strict';

/** Upper limits so that a large or malicious file does not tie up the server's memory and CPU. */
const MAX_COLUMNS = 200;
const MAX_RECORDS = 5001; // header row + 5000 data rows (MAX_ROWS in the importer)
const MAX_CELL = 10000;

const tooLarge = (msg) => Object.assign(new Error(msg), { status: 400 });

function detectDelimiter(headerLine) {
  return (headerLine.match(/;/g) || []).length >= (headerLine.match(/,/g) || []).length ? ';' : ',';
}

/**
 * Splits the entire text into records (arrays of cells).
 * Supports cells in quotation marks with `""` as the escape for a quotation mark, separators and line breaks inside the
 * quotation marks, and LF/CRLF/CR.
 * @param {string} text
 * @param {string} delim
 * @param {{ max?: number, stopAfter?: number, raws?: string[] }} [opts] `max`: more records are an error; `stopAfter`:
 *   read only so many; `raws` receives the unchanged source text of every record
 */
function splitRecords(text, delim, { max = MAX_RECORDS, stopAfter = Infinity, raws } = {}) {
  const records = [];
  let start = 0;
  let cells = [];
  let cur = '';
  let q = false;
  const endCell = () => {
    if (cells.length >= MAX_COLUMNS) throw tooLarge(`At most ${MAX_COLUMNS} columns per row allowed.`);
    cells.push(cur.trim().replace(/^\ufeff/, ''));
    cur = '';
  };
  const endRecord = (end) => {
    endCell();
    if (cells.some((v) => v !== '')) {
      if (records.length >= max) throw tooLarge(`At most ${MAX_RECORDS - 1} rows per import allowed. Please split the file.`);
      records.push(cells);
      if (raws) raws.push(text.slice(start, end).trim());
    }
    cells = [];
    start = end + 1;
  };
  for (let i = 0; i < text.length && records.length < stopAfter; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
      if (cur.length > MAX_CELL) throw tooLarge(`A cell is longer than ${MAX_CELL} characters.`);
    } else if (ch === '"' && !cur.trim()) q = true; // within a cell (19" monitor) it is an ordinary character
    else if (ch === delim) endCell();
    else if (ch === '\n') endRecord(i);
    else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      endRecord(i);
    } else {
      cur += ch;
      if (cur.length > MAX_CELL) throw tooLarge(`A cell is longer than ${MAX_CELL} characters.`);
    }
  }
  if (q && stopAfter === Infinity) throw tooLarge('A quotation mark in the file is not closed.');
  if ((cur !== '' || cells.length) && records.length < stopAfter) endRecord(text.length);
  // Completely empty rows were already skipped in endRecord
  return records;
}

/** CSV to an array of objects (header = keys, in lower case). */
function parseCsv(text) {
  const src = String(text || '');
  const firstLine = src.replace(/^\ufeff/, '').split(/\r?\n/).find((l) => l.trim());
  if (!firstLine) return [];
  const records = splitRecords(src, detectDelimiter(firstLine));
  if (!records.length) return [];
  const header = records[0].map((h) => h.toLowerCase());
  return records.slice(1).map((cells) => {
    const obj = {};
    header.forEach((h, idx) => (obj[h] = cells[idx] !== undefined ? cells[idx] : ''));
    return obj;
  });
}

/**
 * German or English notation → text with a decimal point. With both signs the last one separates the decimals:
 * `1.234,56` and `1,234.56` are the same number.
 */
function decimalText(v) {
  const s = String(v).replace(/\s/g, '').replace(/€/g, '');
  if (!s.includes(',')) return s;
  if (!s.includes('.')) return s.replace(',', '.');
  return s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
}

/** Number from the German/English format; not readable → 0. */
const num = (v) => {
  if (v === undefined || v === null || v === '') return 0;
  return parseFloat(decimalText(v)) || 0;
};

/** Like `num`, but strict: empty → null, not readable → NaN (for validation on import). */
const numStrict = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const s = decimalText(v);
  return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s) ? parseFloat(s) : NaN;
};

/**
 * Date from `YYYY-MM-DD` or `DD.MM.YYYY` (also `D.M.YY`) → ISO string.
 * Empty → '' ; invalid (also 31.02.) → null.
 */
function parseDate(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (!s) return '';
  let y;
  let m;
  let d;
  let mt = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (mt) [, y, m, d] = mt;
  else if ((mt = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/))) {
    [, d, m, y] = mt;
    if (y.length === 2) y = String(2000 + Number(y));
  } else return null;
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return dt.toISOString().slice(0, 10);
}

/** Boolean from ja/nein, true/false, 1/0, x. Empty → null, unclear → undefined. */
function parseBool(v) {
  const s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  if (!s) return null;
  if (['ja', 'j', 'yes', 'y', 'true', 'wahr', '1', 'x'].includes(s)) return true;
  if (['nein', 'n', 'no', 'false', 'falsch', '0'].includes(s)) return false;
  return undefined;
}

const pick = (row, ...keys) => {
  for (const k of keys) if (row[k] !== undefined && row[k] !== '') return row[k];
  return '';
};

module.exports = { MAX_COLUMNS, MAX_RECORDS, MAX_CELL, splitRecords, parseCsv, num, numStrict, parseDate, parseBool, pick };
