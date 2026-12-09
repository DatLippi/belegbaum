'use strict';

/** Obergrenzen, damit eine große oder bösartige Datei nicht Speicher und CPU des Servers bindet. */
const MAX_COLUMNS = 200;
const MAX_RECORDS = 5001; // Kopfzeile + 5000 Datenzeilen (MAX_ROWS im Importer)
const MAX_CELL = 10000;

const tooLarge = (msg) => Object.assign(new Error(msg), { status: 400 });

function detectDelimiter(headerLine) {
  return (headerLine.match(/;/g) || []).length >= (headerLine.match(/,/g) || []).length ? ';' : ',';
}

/**
 * Zerlegt den gesamten Text in Datensätze (Zellen-Arrays).
 * Unterstützt Zellen in Anführungszeichen mit `""` als Escape für ein Anführungszeichen,
 * Trennzeichen und Zeilenumbrüche innerhalb der Anführungszeichen sowie LF/CRLF/CR.
 */
function splitRecords(text, delim) {
  const records = [];
  let cells = [];
  let cur = '';
  let q = false;
  const endCell = () => {
    if (cells.length >= MAX_COLUMNS) throw tooLarge(`Maximal ${MAX_COLUMNS} Spalten pro Zeile erlaubt.`);
    cells.push(cur.trim().replace(/^\ufeff/, ''));
    cur = '';
  };
  const endRecord = () => {
    endCell();
    if (cells.some((v) => v !== '')) {
      if (records.length >= MAX_RECORDS) throw tooLarge(`Maximal ${MAX_RECORDS - 1} Zeilen pro Import erlaubt. Bitte die Datei aufteilen.`);
      records.push(cells);
    }
    cells = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
      if (cur.length > MAX_CELL) throw tooLarge(`Eine Zelle ist länger als ${MAX_CELL} Zeichen.`);
    } else if (ch === '"') q = true;
    else if (ch === delim) endCell();
    else if (ch === '\n') endRecord();
    else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      endRecord();
    } else {
      cur += ch;
      if (cur.length > MAX_CELL) throw tooLarge(`Eine Zelle ist länger als ${MAX_CELL} Zeichen.`);
    }
  }
  if (cur !== '' || cells.length) endRecord();
  // Komplett leere Zeilen wurden schon in endRecord übersprungen
  return records;
}

/** CSV zu Objekt-Array (Header = Schlüssel, kleingeschrieben). */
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

/** Zahl aus deutschem/englischem Format; nicht lesbar → 0. */
const num = (v) => {
  if (v === undefined || v === null || v === '') return 0;
  let s = String(v).replace(/\s/g, '').replace(/€/g, '');
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  return parseFloat(s) || 0;
};

/** Wie `num`, aber streng: leer → null, nicht lesbar → NaN (für Validierung beim Import). */
const numStrict = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  let s = String(v).replace(/\s/g, '').replace(/€/g, '');
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s) ? parseFloat(s) : NaN;
};

/**
 * Datum aus `YYYY-MM-DD` oder `TT.MM.JJJJ` (auch `T.M.JJ`) → ISO-String.
 * Leer → '' ; ungültig (auch 31.02.) → null.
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

/** Wahrheitswert aus ja/nein, true/false, 1/0, x. Leer → null, unklar → undefined. */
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

module.exports = { MAX_COLUMNS, MAX_RECORDS, MAX_CELL, parseCsv, num, numStrict, parseDate, parseBool, pick };
