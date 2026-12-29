'use strict';

/** Column assignment in the interface (public/js/csvColumns.js), without a DOM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { FIELDS, BANK_FIELDS } = require('../src/importFields');

const url = (...parts) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', ...parts)).href;
const load = () => import(url('csvColumns.js'));
const buffer = (bytes) => Uint8Array.from(bytes).buffer;

test('decodeCsv: UTF-8, Windows-1252 and UTF-16', async () => {
  const { decodeCsv } = await load();
  const text = 'Empfänger;Straße';
  assert.equal(decodeCsv(buffer(Buffer.from(text, 'utf8'))), text);
  assert.equal(decodeCsv(buffer(Buffer.from(text, 'latin1'))), text);
  assert.equal(decodeCsv(buffer(Buffer.from(`\ufeff${text}`, 'utf16le'))), text);
  assert.equal(decodeCsv(buffer([0x80])), '€', 'the euro sign of Windows-1252');
});

test('missingFields: optional ones never, one of several is enough', async () => {
  const { missingFields } = await load();
  const either = ['amount', 'credit'];
  const fields = [
    { key: 'date', required_any: ['date'] },
    { key: 'amount', required_any: either },
    { key: 'credit', required_any: either },
    { key: 'note', required_any: null },
  ];
  assert.deepEqual(missingFields(fields, {}), [['date'], either]);
  assert.deepEqual(missingFields(fields, { date: 0, credit: 1 }), [], 'column 0 counts');
  assert.deepEqual(missingFields(fields, { date: null, amount: 1 }), [['date']]);
});

test('usableMapping: only fields and columns that still exist', async () => {
  const { usableMapping } = await load();
  const table = { fields: [{ key: 'name' }, { key: 'city' }], columns: [{ index: 0 }, { index: 2 }] };
  assert.deepEqual(usableMapping({ name: 2, city: 1, old: 0 }, table), { name: 2 });
});

test('layoutOf: a column more or in another place is another layout, sample values do not matter', async () => {
  const { layoutOf } = await load();
  const table = (...names) => ({ columns: names.map((name, index) => ({ index, name, samples: [] })) });
  assert.equal(layoutOf(table('a', 'b')), layoutOf({ columns: [{ index: 0, name: 'a', samples: ['1'] }, { index: 1, name: 'b', samples: [] }, { index: 2, name: '', samples: ['x'] }] }));
  assert.notEqual(layoutOf(table('a', 'b')), layoutOf(table('a', '', 'b')));
  assert.notEqual(layoutOf(table('a', 'b')), layoutOf(table('b', 'a')));
});

test('every field of every kind has a label in both languages', async () => {
  await load();
  const { getRegisteredMessages } = await import(url('i18n', 'admin.js'));
  const messages = getRegisteredMessages();
  const keys = new Set([...Object.values(FIELDS), BANK_FIELDS].flatMap((fields) => Object.keys(fields)));
  for (const key of keys) {
    for (const locale of ['de', 'en']) assert.ok(messages[locale][`csv.field.${key}`], `${locale}: ${key}`);
  }
});
