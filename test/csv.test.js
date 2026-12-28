'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, num, numStrict, parseDate, parseBool, pick } = require('../src/csv');

test('parseCsv: Semikolon, BOM und Anführungszeichen', () => {
  const rows = parseCsv('\ufeffName;Ort\n"Muster, GmbH";Berlin\nAcme;Hamburg');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'Muster, GmbH');
  assert.equal(rows[0].ort, 'Berlin');
  assert.equal(rows[1].name, 'Acme');
});

test('parseCsv: Komma als Trennzeichen, wenn kein Semikolon', () => {
  const rows = parseCsv('name,city\nAcme,Berlin');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].city, 'Berlin');
});

test('parseCsv: leere Eingabe', () => {
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv(null), []);
});

test('num: deutsches und englisches Zahlenformat', () => {
  assert.equal(num('1.234,56'), 1234.56);
  assert.equal(num('1234.56'), 1234.56);
  assert.equal(num('€ 99,90'), 99.9);
  assert.equal(num(''), 0);
  assert.equal(num(null), 0);
  assert.equal(num('abc'), 0);
});

test('pick: erster nicht-leerer Treffer', () => {
  const row = { a: '', b: 'x', c: 'y' };
  assert.equal(pick(row, 'a', 'b', 'c'), 'x');
  assert.equal(pick(row, 'z'), '');
});

test('parseCsv: "" als Escape für ein Anführungszeichen', () => {
  const rows = parseCsv('name;notiz\n"Er sagte ""Hallo""";"a;b"');
  assert.equal(rows[0].name, 'Er sagte "Hallo"');
  assert.equal(rows[0].notiz, 'a;b');
});

test('parseCsv: mehrzeilige Zellen in Anführungszeichen (LF und CRLF)', () => {
  const rows = parseCsv('name;notiz\r\nAcme;"Zeile 1\r\nZeile 2"\r\nBeta;einfach\r\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].notiz, 'Zeile 1\r\nZeile 2');
  assert.equal(rows[1].name, 'Beta');
  assert.equal(parseCsv('a;b\n"x\ny";z')[0].a, 'x\ny');
});

test('parseCsv: leere Zeilen werden übersprungen, fehlende Zellen leer', () => {
  const rows = parseCsv('a;b;c\n\n1;2\n;;\n3;4;5\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].c, '');
  assert.equal(rows[1].c, '5');
});

test('parseCsv: Kopfzeilen-Aliase bleiben kleingeschrieben und nutzbar mit pick', () => {
  const rows = parseCsv('Straße;PLZ;USt-IdNr.\nMusterstr. 1;10115;DE1');
  assert.equal(pick(rows[0], 'strasse', 'straße'), 'Musterstr. 1');
  assert.equal(pick(rows[0], 'ust-idnr.'), 'DE1');
});

test('numStrict: leer = null, ungültig = NaN', () => {
  assert.equal(numStrict(''), null);
  assert.equal(numStrict(undefined), null);
  assert.equal(numStrict('1.234,56'), 1234.56);
  assert.equal(numStrict('0'), 0);
  assert.equal(numStrict('-5,5'), -5.5);
  assert.ok(Number.isNaN(numStrict('abc')));
  assert.ok(Number.isNaN(numStrict('12abc')));
});

test('parseDate: ISO und deutsches Format, ungültig = null', () => {
  assert.equal(parseDate('2025-01-31'), '2025-01-31');
  assert.equal(parseDate('31.01.2025'), '2025-01-31');
  assert.equal(parseDate('1.2.25'), '2025-02-01');
  assert.equal(parseDate(''), '');
  assert.equal(parseDate('31.02.2025'), null);
  assert.equal(parseDate('morgen'), null);
});

test('parseBool: ja/nein-Varianten', () => {
  assert.equal(parseBool('Ja'), true);
  assert.equal(parseBool('nein'), false);
  assert.equal(parseBool(''), null);
  assert.equal(parseBool('vielleicht'), undefined);
});

test('parseCsv: Obergrenzen für Spalten, Zeilen und Zellen (400)', () => {
  const { MAX_COLUMNS, MAX_RECORDS, MAX_CELL } = require('../src/csv');
  const zuBreit = Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => `s${i}`).join(';');
  assert.throws(() => parseCsv(zuBreit), (/** @type {any} */ e) => e.status === 400 && /columns per row/.test(e.message));
  const zuLang = 'name\n' + 'x\n'.repeat(MAX_RECORDS);
  assert.throws(() => parseCsv(zuLang), (/** @type {any} */ e) => e.status === 400 && /rows per import/.test(e.message));
  const grosseZelle = 'name\n"' + 'a'.repeat(MAX_CELL + 1) + '"';
  assert.throws(() => parseCsv(grosseZelle), (/** @type {any} */ e) => e.status === 400 && /A cell is longer/.test(e.message));
  // Empty rows do not count towards the limit, exactly MAX_RECORDS-1 data rows get through
  const passt = 'name\n' + 'x\n\n'.repeat(MAX_RECORDS - 1);
  assert.equal(parseCsv(passt).length, MAX_RECORDS - 1);
});
