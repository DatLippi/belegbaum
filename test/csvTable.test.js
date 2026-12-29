'use strict';

/** Column assignment of the CSV import and reading of bank statements (src/csvTable.js, src/bankStatement.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { describeTable, mapTable, suggest, byAlias } = require('../src/csvTable');
const { FIELDS, REQUIRED, BANK_FIELDS } = require('../src/importFields');
const { describeBankCsv, readBankCsv } = require('../src/bankStatement');
const { templateCsv, KIND_NAMES } = require('../src/importer');
const { parseCsv, num, numStrict } = require('../src/csv');
const db = require('../src/db');

test.after(() => db.pool.end());

const bad = (pattern) => (/** @type {any} */ e) => e.status === 400 && pattern.test(e.message);
const clients = { required: REQUIRED.clients };

test('suggest: every template is recognised completely, each column once', () => {
  for (const kind of KIND_NAMES) {
    const header = String(templateCsv(kind)).replace(/^\ufeff/, '').split('\n')[0].split(';');
    const mapping = suggest(header, FIELDS[kind]);
    assert.deepEqual(Object.values(mapping).sort((x, y) => x - y), header.map((_, i) => i), `${kind}: ${JSON.stringify(mapping)}`);
  }
});

test('suggest: the known names win and give the same result as the import without an assignment', () => {
  for (const kind of KIND_NAMES) {
    const [header, example] = String(templateCsv(kind)).split('\n');
    const csv = `${header}\n${example}`;
    assert.deepEqual(mapTable(csv, FIELDS[kind], { required: REQUIRED[kind] }).rows, parseCsv(csv).map((r) => byAlias(r, FIELDS[kind])), kind);
  }
});

test('suggest: other notations and names within longer ones', () => {
  assert.deepEqual(suggest(['Kunden-Nr.', 'Firmenname', 'E-Mail-Adresse', 'Strasse und Hausnummer', 'Postleitzahl'], FIELDS.clients), { name: 1, email: 2, address1: 3, postal_code: 4 });
  assert.deepEqual(suggest(['Betrag in EUR', 'Datum der Buchung'], FIELDS.expenses), { amount: 0, date: 1 });
});

test('suggest: a word that changes the meaning prevents a wrong suggestion', () => {
  assert.deepEqual(suggest(['Kunde Nr.', 'Kunde ID'], FIELDS.projects), {});
  assert.deepEqual(suggest(['Betrag Steuer'], FIELDS.payments), {});
});

test('describeTable: columns with samples, required fields, lines for the choice of the header row', () => {
  const t = describeTable('Firmenname;Faxnummer;\nAlpha GmbH;;x\nBeta AG;030 1;', FIELDS.clients, clients);
  assert.equal(t.header_row, 0);
  assert.equal(t.row_count, 2);
  assert.deepEqual(t.columns, [
    { index: 0, name: 'Firmenname', samples: ['Alpha GmbH', 'Beta AG'] },
    { index: 1, name: 'Faxnummer', samples: ['030 1'] },
    { index: 2, name: '', samples: ['x'] },
  ]);
  assert.deepEqual(t.mapping, { name: 0 });
  assert.deepEqual(t.fields[0], { key: 'name', required_any: ['name'] });
  assert.equal(t.fields[1].required_any, null);
  assert.deepEqual(t.lines, ['Firmenname · Faxnummer', 'Alpha GmbH · x', 'Beta AG · 030 1']);
});

test('mapTable: assigned columns, also twice the same name; tab as separator', () => {
  const csv = 'Wer\tInfo\tInfo\nAlpha\tBerlin\tBonn';
  const [row] = mapTable(csv, FIELDS.clients, { ...clients, mapping: { name: 0, city: 2, email: null } }).rows;
  assert.equal(row.name, 'Alpha');
  assert.equal(row.city, 'Bonn');
  assert.equal(row.email, '');
});

test('mapTable: another header row than the detected one', () => {
  const csv = 'Liste;Stand\nWer;Wo\nAlpha;Bonn';
  assert.deepEqual(mapTable(csv, FIELDS.clients, { ...clients, headerRow: 1, mapping: { name: 0 } }).rows.map((r) => r.name), ['Alpha']);
  assert.throws(() => mapTable(csv, FIELDS.clients, { ...clients, headerRow: 9, mapping: { name: 0 } }), bad(/header row/));
  assert.throws(() => mapTable(csv, FIELDS.clients, { ...clients, headerRow: '1', mapping: { name: 0 } }), bad(/header row/));
});

test('mapTable: invalid assignments and missing required fields are refused', () => {
  const run = (mapping, kind = 'clients') => () => mapTable('A;B\n1;2', FIELDS[kind], { required: REQUIRED[kind], mapping });
  for (const mapping of ['x', [], { name: 2 }, { name: -1 }, { name: 0.5 }, { name: '0' }, { nope: 0 }, { constructor: 0 }, JSON.parse('{"__proto__":0}')]) {
    assert.throws(run(mapping), bad(/Invalid column assignment/), JSON.stringify(mapping));
  }
  assert.throws(run({ city: 0 }), bad(/assign a column to “Name”/));
  assert.throws(run({ project: 0 }, 'time_entries'), bad(/“Duration”/));
  assert.doesNotThrow(run({ minutes: 0 }, 'time_entries'), 'one of duration and minutes is enough');
  assert.throws(() => describeTable('', FIELDS.clients, clients), bad(/no rows/));
});

test('the known column names of a kind are unambiguous', () => {
  for (const [kind, fields] of Object.entries({ ...FIELDS, bank: BANK_FIELDS })) {
    const all = Object.values(fields).flatMap((f) => f.aliases);
    assert.deepEqual(all.filter((a, i) => all.indexOf(a) !== i), [], kind);
  }
});

test('numbers: the last sign separates the decimals', () => {
  assert.equal(numStrict('1,234.56'), 1234.56);
  assert.equal(numStrict('1.234.567,89'), 1234567.89);
  assert.equal(num('-1,234.56'), -1234.56);
});

test('bank: the purpose wins over the booking text, the payer over the bank name', () => {
  const csv = [
    'Auftragskonto;Bankname Auftragskonto;Buchungstag;Valutadatum;Name Zahlungsbeteiligter;Buchungstext;Verwendungszweck;Umsatztyp;Betrag;Waehrung;Saldo nach Buchung',
    'DE02120300000000202051;Musterbank;05.01.2026;06.01.2026;Alpha GmbH;GUTSCHRIFT;RE-1;Eingang;1.234,56;EUR;9.999,00',
  ].join('\n');
  const { rows, errors } = readBankCsv(csv);
  assert.deepEqual(errors, []);
  assert.deepEqual([rows[0].booking_date, rows[0].amount, rows[0].counterparty, rows[0].reference], ['2026-01-05', 1234.56, 'Alpha GmbH', 'RE-1']);
  assert.equal(rows[0].raw, csv.split('\n')[1], 'the source line stays as it is');
});

test('bank: account details above the header row, quoted cells and line breaks in them', () => {
  const csv = '"Girokonto";"DE02120300000000202051"\r\n"Kontostand vom 31.01.2026:";"100,00 EUR"\r\n\r\n"Buchungsdatum";"Zahlungspflichtige*r";"Verwendungszweck";"Umsatztyp";"Betrag (€)"\r\n"05.01.26";"Beta ""Bau"" AG";"RE-2\r\nDanke";"Eingang";"-5,50"';
  const t = describeBankCsv(csv);
  assert.equal(t.header_row, 2);
  assert.equal(t.row_count, 1);
  const { rows } = readBankCsv(csv);
  assert.deepEqual([rows[0].booking_date, rows[0].amount, rows[0].counterparty, rows[0].reference], ['2026-01-05', -5.5, 'Beta "Bau" AG', 'RE-2\r\nDanke']);
});

test('bank: comma file with a line of text above it', () => {
  const csv = 'Statement of January\nDate,Payee,Payment reference,Amount (EUR)\n2026-01-05,"Alpha, Ltd",RE-3,"1,234.56"';
  const { rows } = readBankCsv(csv);
  assert.deepEqual([rows[0].booking_date, rows[0].amount, rows[0].counterparty, rows[0].reference], ['2026-01-05', 1234.56, 'Alpha, Ltd', 'RE-3']);
});

test('bank: separate columns for money out and in, whatever the sign', () => {
  const csv = 'Buchungstag;Verwendungszweck;Soll;Haben\n05.01.2026;Miete;-500,00;\n06.01.2026;Strom;80,00;\n07.01.2026;RE-4;;119,00';
  assert.deepEqual(readBankCsv(csv).rows.map((r) => r.amount), [-500, -80, 119]);
  const both = describeBankCsv('Buchungstag;Betrag;Soll;Haben\n05.01.2026;-5;5;');
  assert.deepEqual(both.mapping, { booking_date: 0, amount: 1 }, 'one signed amount is enough');
});

test('bank: notations of the amount and the date', () => {
  const read = (date, amount) => readBankCsv(`Datum;Betrag\n${date};${amount}`);
  assert.equal(read('05/01/2026', '119,00-').rows[0].amount, -119);
  assert.equal(read('05/01/2026', '−119,00 EUR').rows[0].amount, -119);
  assert.equal(read('05/01/2026', '1').rows[0].booking_date, '2026-01-05');
  assert.equal(read('2026-01-05 10:30:00', '1').rows[0].booking_date, '2026-01-05');
});

test('bank: unreadable rows are reported, never booked with a guessed date', () => {
  const { rows, errors, warnings } = readBankCsv('Datum;Betrag;Name\nmorgen;5;A\n31.02.2026;5;B\n;5;C\n05.01.2026;abc;D\nKontostand;;\n05.01.2026;5;E');
  assert.deepEqual(rows.map((r) => r.counterparty), ['E']);
  assert.deepEqual(errors.map((e) => e.row), [1, 2, 3, 4]);
  assert.match(errors[0].message, /Booking date “morgen” is not a valid date/);
  assert.deepEqual(warnings.map((w) => w.row), [5]);
  assert.throws(() => readBankCsv('Tag;Summe\n05.01.2026;5'), bad(/“Booking date”/));
  assert.deepEqual(readBankCsv('Tag;Summe\n05.01.2026;5', { mapping: { booking_date: 0, amount: 1 } }).rows.length, 1);
});

test('bank: money in and out in columns with longer names are not the signed amount', () => {
  const csv = 'Buchungstag;Betrag Soll EUR;Betrag Haben EUR;Verwendungszweck\n05.01.2026;500,00;;Miete\n06.01.2026;;119,00;RE-5';
  assert.deepEqual(readBankCsv(csv).rows.map((r) => r.amount), [-500, 119]);
});

test('bank: other currencies behind the amount; too large a number is a row error', () => {
  const read = (amount) => readBankCsv(`Datum;Betrag\n05.01.2026;${amount}`);
  assert.equal(read('100,00 CHF').rows[0].amount, 100);
  assert.equal(read('USD -5.50').rows[0].amount, -5.5);
  assert.equal(read('99999999999999').errors.length, 1);
  assert.equal(read('abc').errors.length, 1);
});

test('a quotation mark within a cell does not swallow the following rows, an open one is an error', () => {
  const csv = 'Datum;Betrag;Name;Verwendungszweck\n05.01.2026;5;A;19" Monitor\n06.01.2026;6;B;x\n07.01.2026;7;C;y';
  const { rows } = readBankCsv(csv);
  assert.deepEqual(rows.map((r) => r.reference), ['19" Monitor', 'x', 'y']);
  assert.throws(() => readBankCsv('Datum;Betrag;Name\n05.01.2026;5;"A\n06.01.2026;6;B'), bad(/not closed/));
});

test('separator: commas in one cell do not beat an even table with semicolons', () => {
  const t = describeTable('Wer;Info\nAlpha;a, b, c, d\nBeta;x', FIELDS.clients, clients);
  assert.deepEqual([t.header_row, t.columns.map((c) => c.name)], [0, ['Wer', 'Info']]);
});
