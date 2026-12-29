'use strict';

/**
 * Tables as cards on phones (public/js/ui.js, labelStackTables): the header row is hidden there, so every value must carry
 * the name of its column, also in the total row.
 * Runs in jsdom; the ES module is loaded by dynamic import.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
for (const [k, v] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  location: dom.window.location,
  localStorage: dom.window.localStorage,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
})) {
  Object.defineProperty(global, k, { value: v, configurable: true, writable: true });
}

const { document } = dom.window;
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'ui.js')).href);
const labels = (/** @type {string} */ row) => Array.from(document.querySelectorAll(`${row} td`)).map((td) => td.getAttribute('data-label'));

test('Cards: values and totals carry the column name, title and columns without a total do not', async () => {
  const { labelStackTables } = await load();
  document.body.innerHTML = `<table class="stack"><thead><tr><th>Client</th><th>Month</th><th>Total</th></tr></thead>
    <tbody><tr><td class="stack-title">Example Ltd</td><td>2026-11</td><td>100</td></tr></tbody>
    <tfoot><tr><td class="stack-title">Sum</td><td></td><td>100</td></tr></tfoot></table>`;
  labelStackTables(document.body);
  assert.deepEqual(labels('tbody'), [null, 'Month', 'Total']);
  assert.deepEqual(labels('tfoot'), [null, null, 'Total']);
  assert.equal(document.querySelectorAll('tfoot td')[1].childNodes.length, 0, 'an empty total cell stays empty, so that the CSS hides it');
});

test('Cards: a second pass and the row of an empty list change nothing', async () => {
  const { labelStackTables } = await load();
  document.body.innerHTML = `<table class="stack"><thead><tr><th>A</th><th>B</th></tr></thead>
    <tbody><tr><td>1</td><td>2</td></tr><tr><td colspan="2">Nothing here</td></tr></tbody></table>`;
  labelStackTables(document.body);
  const once = document.body.innerHTML;
  labelStackTables(document.body);
  assert.equal(document.body.innerHTML, once);
  assert.match(once, /<td colspan="2">Nothing here<\/td>/);
});

test('Cards: with stack-sparse, empty cells of a row stay empty and group headings stay as they are', async () => {
  const { labelStackTables } = await load();
  document.body.innerHTML = `<table class="stack stack-sparse"><thead><tr><th>Name</th><th>Base</th><th>Tax</th></tr></thead>
    <tbody><tr class="group-row"><th colspan="3">Input tax</th></tr><tr><td class="stack-title">From invoices</td><td></td><td>38</td></tr></tbody></table>`;
  labelStackTables(document.body);
  assert.deepEqual(labels('tbody'), [null, null, 'Tax']);
  assert.equal(document.querySelectorAll('tbody td')[1].childNodes.length, 0);
  assert.equal(document.querySelector('.group-row')?.innerHTML, '<th colspan="3">Input tax</th>');
});
