'use strict';

/**
 * Dialog "Wiederkehrende Rechnung/Angebot": on phones items are labelled and wrap as in the document editor.
 * An inline style used to fix the columns; it beat the phone rule, and quantity, price and VAT were
 * only 27 to 52 px wide and without a label.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const load = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

test('recurring line items: every number field has a label, no inline grid', async () => {
  const { itemRows } = await load('public/js/views/recurring.js');
  const out = String(itemRows([{ description: 'Wartung', quantity: 2, unit_price: 50, tax_rate: 19 }]));
  assert.match(out, /class="item-row item-row-short"/);
  assert.doesNotMatch(out, /style="[^"]*grid-template-columns/, 'inline columns override the phone rule');
  for (const [f, label] of [['quantity', 'Menge'], ['unit_price', 'Einzelpreis'], ['tax_rate', 'USt. %']]) {
    const re = new RegExp(`<label class="item-f"><span>${label.replace('.', '\\.')}</span><input [^>]*data-f="${f}"`);
    assert.match(out, re, `${f} is inside a label`);
  }
  assert.match(out, /data-f="description" aria-label="Beschreibung"/);
  assert.match(out, /<button type="button"[^>]*data-del-row/, 'removing does not submit the form');
});

test('recurring line items: two columns below 900 px as in the document editor', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/app.css'), 'utf8');
  // The block below 900 px that wraps the items of the document editor
  const block = css.split('@media').find((b) => b.startsWith(' (max-width: 900px)') && b.includes('.item-head { display: none; }'));
  assert.ok(block, 'phone rule for line items present');
  assert.match(block, /\.item-row\.item-row-short[^{]*\{ grid-template-columns: 1fr 1fr;/);
  assert.match(block, /\.item-f > span \{ position: static;/, 'labels become visible on the phone');
});
