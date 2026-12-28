'use strict';

/**
 * Dialog „Wiederkehrende Rechnung/Angebot“: Positionen sind am Handy beschriftet und umbrechen wie im Beleg-Editor.
 * Früher legte ein Inline-Stil die Spalten fest; er schlug die Handy-Regel, und Menge, Preis und USt. waren
 * nur 27 bis 52 px breit und ohne Beschriftung.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const load = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

test('wiederkehrende Positionen: jedes Zahlenfeld hat eine Beschriftung, kein Inline-Raster', async () => {
  const { itemRows } = await load('public/js/views/recurring.js');
  const out = String(itemRows([{ description: 'Wartung', quantity: 2, unit_price: 50, tax_rate: 19 }]));
  assert.match(out, /class="item-row item-row-short"/);
  assert.doesNotMatch(out, /style="[^"]*grid-template-columns/, 'Inline-Spalten übersteuern die Handy-Regel');
  for (const [f, label] of [['quantity', 'Menge'], ['unit_price', 'Einzelpreis'], ['tax_rate', 'USt. %']]) {
    const re = new RegExp(`<label class="item-f"><span>${label.replace('.', '\\.')}</span><input [^>]*data-f="${f}"`);
    assert.match(out, re, `${f} steckt in einer Beschriftung`);
  }
  assert.match(out, /data-f="description" aria-label="Beschreibung"/);
  assert.match(out, /<button type="button"[^>]*data-del-row/, 'Entfernen schickt das Formular nicht ab');
});

test('wiederkehrende Positionen: unter 900 px zwei Spalten wie im Beleg-Editor', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/app.css'), 'utf8');
  // Der Block unter 900 px, der die Positionen des Beleg-Editors umbricht
  const block = css.split('@media').find((b) => b.startsWith(' (max-width: 900px)') && b.includes('.item-head { display: none; }'));
  assert.ok(block, 'Handy-Regel für Positionen vorhanden');
  assert.match(block, /\.item-row\.item-row-short[^{]*\{ grid-template-columns: 1fr 1fr;/);
  assert.match(block, /\.item-f > span \{ position: static;/, 'Beschriftungen werden am Handy sichtbar');
});
