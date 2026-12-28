'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, num, numStrict, parseDate, parseBool, pick } = require('../src/csv');

test('parseCsv: semicolon, BOM and quotation marks', () => {
  const rows = parseCsv('\ufeffName;Ort\n"Muster, GmbH";Berlin\nAcme;Hamburg');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'Muster, GmbH');
  assert.equal(rows[0].ort, 'Berlin');
  assert.equal(rows[1].name, 'Acme');
});

test('parseCsv: comma as the separator if there is no semicolon', () => {
  const rows = parseCsv('name,city\nAcme,Berlin');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].city, 'Berlin');
});

test('parseCsv: empty input', () => {
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv(null), []);
});

test('num: German and English number format', () => {
  assert.equal(num('1.234,56'), 1234.56);
  assert.equal(num('1234.56'), 1234.56);
  assert.equal(num('€ 99,90'), 99.9);
  assert.equal(num(''), 0);
  assert.equal(num(null), 0);
  assert.equal(num('abc'), 0);
});

test('pick: first non-empty match', () => {
  const row = { a: '', b: 'x', c: 'y' };
  assert.equal(pick(row, 'a', 'b', 'c'), 'x');
  assert.equal(pick(row, 'z'), '');
});

test('parseCsv: "" as the escape for a quotation mark', () => {
  const rows = parseCsv('name;notiz\n"Er sagte ""Hallo""";"a;b"');
  assert.equal(rows[0].name, 'Er sagte "Hallo"');
  assert.equal(rows[0].notiz, 'a;b');
});

test('parseCsv: multi-line cells in quotation marks (LF and CRLF)', () => {
  const rows = parseCsv('name;notiz\r\nAcme;"Zeile 1\r\nZeile 2"\r\nBeta;einfach\r\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].notiz, 'Zeile 1\r\nZeile 2');
  assert.equal(rows[1].name, 'Beta');
  assert.equal(parseCsv('a;b\n"x\ny";z')[0].a, 'x\ny');
});

test('parseCsv: empty lines are skipped, missing cells are empty', () => {
  const rows = parseCsv('a;b;c\n\n1;2\n;;\n3;4;5\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].c, '');
  assert.equal(rows[1].c, '5');
});

test('parseCsv: aliases of the header stay lower-case and usable with pick', () => {
  const rows = parseCsv('Straße;PLZ;USt-IdNr.\nMusterstr. 1;10115;DE1');
  assert.equal(pick(rows[0], 'strasse', 'straße'), 'Musterstr. 1');
  assert.equal(pick(rows[0], 'ust-idnr.'), 'DE1');
});

test('numStrict: empty = null, invalid = NaN', () => {
  assert.equal(numStrict(''), null);
  assert.equal(numStrict(undefined), null);
  assert.equal(numStrict('1.234,56'), 1234.56);
  assert.equal(numStrict('0'), 0);
  assert.equal(numStrict('-5,5'), -5.5);
  assert.ok(Number.isNaN(numStrict('abc')));
  assert.ok(Number.isNaN(numStrict('12abc')));
});

test('parseDate: ISO and German format, invalid = null', () => {
  assert.equal(parseDate('2025-01-31'), '2025-01-31');
  assert.equal(parseDate('31.01.2025'), '2025-01-31');
  assert.equal(parseDate('1.2.25'), '2025-02-01');
  assert.equal(parseDate(''), '');
  assert.equal(parseDate('31.02.2025'), null);
  assert.equal(parseDate('morgen'), null);
});

test('parseBool: ja/nein variants', () => {
  assert.equal(parseBool('Ja'), true);
  assert.equal(parseBool('nein'), false);
  assert.equal(parseBool(''), null);
  assert.equal(parseBool('vielleicht'), undefined);
});

test('parseCsv: upper limits for columns, rows and cells (400)', () => {
  const { MAX_COLUMNS, MAX_RECORDS, MAX_CELL } = require('../src/csv');
  const tooWide = Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => `s${i}`).join(';');
  assert.throws(() => parseCsv(tooWide), (/** @type {any} */ e) => e.status === 400 && /columns per row/.test(e.message));
  const tooLong = 'name\n' + 'x\n'.repeat(MAX_RECORDS);
  assert.throws(() => parseCsv(tooLong), (/** @type {any} */ e) => e.status === 400 && /rows per import/.test(e.message));
  const largeCell = 'name\n"' + 'a'.repeat(MAX_CELL + 1) + '"';
  assert.throws(() => parseCsv(largeCell), (/** @type {any} */ e) => e.status === 400 && /A cell is longer/.test(e.message));
  // Empty rows do not count towards the limit, exactly MAX_RECORDS-1 data rows get through
  const fits = 'name\n' + 'x\n\n'.repeat(MAX_RECORDS - 1);
  assert.equal(parseCsv(fits).length, MAX_RECORDS - 1);
});
