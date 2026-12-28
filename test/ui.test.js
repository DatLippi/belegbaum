'use strict';

/** Frontend helpers without a DOM (ES module from public/js, by dynamic import). */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const loadUi = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'ui.js')).href);

test('html: Werte werden automatisch maskiert, raw()/verschachteltes html nicht doppelt', async () => {
  const { html, raw, esc } = await loadUi();
  const name = '<img src=x onerror="alert(1)">';
  assert.equal(String(html`<td>${name}</td>`), '<td>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</td>');
  assert.equal(String(html`<input value="${`x" onfocus="alert(1)`}">`), '<input value="x&quot; onfocus=&quot;alert(1)">');
  assert.equal(String(html`<p>${raw('<b>fett</b>')}</p>`), '<p><b>fett</b></p>');
  const rows = ['<a>', 'b'].map((r) => html`<li>${r}</li>`);
  assert.equal(String(html`<ul>${rows}</ul>`), '<ul><li>&lt;a&gt;</li><li>b</li></ul>');
  assert.equal(String(html`${null}${undefined}${false}${0}`), '0');
  assert.equal(String(html`${esc('<')}`), '&amp;lt;', 'bereits maskierte Strings werden erneut maskiert – esc() in html`` weglassen');
});

test('todayIso: Ortsdatum des Geräts statt UTC-Datum', async () => {
  const { todayIso } = await loadUi();
  assert.equal(todayIso(new Date(2027, 0, 1, 0, 30)), '2027-01-01', 'kurz nach Mitternacht (Ortszeit)');
  assert.equal(todayIso(new Date(2026, 8, 30, 23, 59)), '2026-09-30');
  assert.match(todayIso(), /^\d{4}-\d{2}-\d{2}$/);
});

test('quoteAcceptable: gleiche Regel wie im Backend', async () => {
  const { quoteAcceptable } = await loadUi();
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  assert.equal(quoteAcceptable({ status: 'sent', valid_until: day(3) }), true);
  assert.equal(quoteAcceptable({ status: 'draft' }), true);
  assert.equal(quoteAcceptable({ status: 'viewed', valid_until: day(-1) }), false, 'abgelaufen');
  assert.equal(quoteAcceptable({ status: 'approved' }), false);
  assert.equal(quoteAcceptable({ status: 'sent', converted_invoice_id: 7 }), false);
});

test('Portal-Übersetzungen: DE und EN haben dieselben Schlüssel und Platzhalter', async () => {
  const { DICT } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'i18n.js')).href);
  const vars = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
  assert.deepEqual(Object.keys(DICT.en).sort(), Object.keys(DICT.de).sort(), 'fehlende Übersetzungen fallen sonst still auf Deutsch zurück');
  for (const key of Object.keys(DICT.de)) assert.equal(vars(DICT.en[key]), vars(DICT.de[key]), `Platzhalter in „${key}“`);
});
