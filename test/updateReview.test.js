'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CHECKS, LIMITS, misreadAmount, inventedDate } = require('../src/updateReview');

test('a misread amount is recognised in the row of the file', () => {
  assert.equal(misreadAmount({ amount: 1.23, raw: 'Muster;1,234.56' }), 1234.56);
  assert.equal(misreadAmount({ amount: -12.35, raw: 'Muster;-12,345.67' }), 12345.67);
  assert.equal(misreadAmount({ amount: 1.23, raw: 'Muster;1,234' }), null, 'can also be 1.234 in German notation');
  assert.equal(misreadAmount({ amount: 1.23, raw: 'Muster;1,23' }), null);
  assert.equal(misreadAmount({ amount: 1234.56, raw: 'Muster;1.234,56' }), null, 'German notation was read correctly');
  assert.equal(misreadAmount({ amount: 50, raw: 'Muster;50,00;Rechnung über 1,234.56' }), null, 'another number in the row');
  assert.equal(misreadAmount({ amount: 1.23, raw: null }), null);
});

test('a date that is not in the row of the file was invented', () => {
  const row = (raw) => ({ booking_date: '2026-03-05', raw });
  for (const text of ['2026-03-05;x', '05.03.2026;x', '5.3.26;x', '05/03/2026;x']) assert.equal(inventedDate(row(text)), false, text);
  assert.equal(inventedDate(row('unlesbar;x')), true);
  assert.equal(inventedDate(row('15.03.2026;x')), true, 'the 15th is not the 5th');
  assert.equal(inventedDate(row('')), false, 'without the row nothing is claimed');
});

test('every check has its texts in both languages, a limit and a line in the document', async () => {
  const dictionary = fs.readFileSync(path.join(__dirname, '../public/js/i18n/locales/updateReview.js'), 'utf8');
  const document = fs.readFileSync(path.join(__dirname, '../docs/nach-dem-update.md'), 'utf8');
  const count = (key) => dictionary.split(`'${key}':`).length - 1;
  for (const c of CHECKS) {
    for (const part of ['title', 'text', 'todo']) assert.equal(count(`check.${c.id}.${part}`), 2, `${c.id}.${part}`);
    for (const r of c.reports) assert.equal(count(`report.${r}`), 2, `report.${r}`);
    assert.ok(fs.existsSync(path.join(__dirname, `../src/migrations/${LIMITS[c.fixed]}.js`)), c.fixed);
    assert.ok(document.includes(`\`${c.id}\``), `${c.id} is missing in docs/nach-dem-update.md`);
  }
});
