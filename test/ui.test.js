'use strict';

/** Frontend helpers without a DOM (ES module from public/js, by dynamic import). */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const loadUi = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'ui.js')).href);

test('html: values are escaped automatically, raw()/nested html not twice', async () => {
  const { html, raw, esc } = await loadUi();
  const name = '<img src=x onerror="alert(1)">';
  assert.equal(String(html`<td>${name}</td>`), '<td>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</td>');
  assert.equal(String(html`<input value="${`x" onfocus="alert(1)`}">`), '<input value="x&quot; onfocus=&quot;alert(1)">');
  assert.equal(String(html`<p>${raw('<b>fett</b>')}</p>`), '<p><b>fett</b></p>');
  const rows = ['<a>', 'b'].map((r) => html`<li>${r}</li>`);
  assert.equal(String(html`<ul>${rows}</ul>`), '<ul><li>&lt;a&gt;</li><li>b</li></ul>');
  assert.equal(String(html`${null}${undefined}${false}${0}`), '0');
  assert.equal(String(html`${esc('<')}`), '&amp;lt;', 'strings already escaped are escaped again – leave out esc() in html``');
});

test('todayIso: local date of the device instead of the UTC date', async () => {
  const { todayIso } = await loadUi();
  assert.equal(todayIso(new Date(2027, 0, 1, 0, 30)), '2027-01-01', 'shortly after midnight (local time)');
  assert.equal(todayIso(new Date(2026, 8, 30, 23, 59)), '2026-09-30');
  assert.match(todayIso(), /^\d{4}-\d{2}-\d{2}$/);
});

test('quoteAcceptable: same rule as in the backend', async () => {
  const { quoteAcceptable } = await loadUi();
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  assert.equal(quoteAcceptable({ status: 'sent', valid_until: day(3) }), true);
  assert.equal(quoteAcceptable({ status: 'draft' }), true);
  assert.equal(quoteAcceptable({ status: 'viewed', valid_until: day(-1) }), false, 'expired');
  assert.equal(quoteAcceptable({ status: 'approved' }), false);
  assert.equal(quoteAcceptable({ status: 'sent', converted_invoice_id: 7 }), false);
});

test('portal translations: DE and EN have the same keys and placeholders', async () => {
  const { DICT } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'i18n.js')).href);
  const vars = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
  assert.deepEqual(Object.keys(DICT.en).sort(), Object.keys(DICT.de).sort(), 'missing translations otherwise fall back to German silently');
  for (const key of Object.keys(DICT.de)) assert.equal(vars(DICT.en[key]), vars(DICT.de[key]), `placeholders in "${key}“`);
});
