'use strict';

// Brand: logo files exist, the app uses them, and every README shows logo and slogan.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (/** @type {string} */ file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('brand: the browser tab uses the icon, the app colours the mark via --logo', () => {
  assert.match(read('public/index.html'), /<link rel="icon" href="\/img\/belegbaum-icon\.svg" type="image\/svg\+xml"/);
  const css = read('public/css/app.css');
  assert.match(css, /\.logo \{[^}]*background: var\(--logo\);[^}]*mask: url\("\.\.\/img\/belegbaum-mark\.svg"\)/);
  assert.match(css, /\.sidebar \.brand \.logo \{[^}]*--logo: #fff/);
});

test('brand: the mark has one colour, the icon adds only white', () => {
  const colours = (/** @type {string} */ file) => [...new Set([...read(file).matchAll(/fill="(#[0-9a-f]+)"/g)].map((m) => m[1]))].sort();
  assert.deepEqual(colours('public/img/belegbaum-mark.svg'), ['#1d5b3e']);
  assert.deepEqual(colours('public/img/belegbaum-icon.svg'), ['#1d5b3e', '#fff']);
});

test('brand: every README shows the logo for light and dark pages and the slogan', () => {
  const slogans = {
    'README.md': 'All your paperwork on one tree.',
    'README.de.md': 'Alle Belege, ein Baum.',
    'README.es.md': 'Todos tus documentos en un solo árbol.',
    'README.pt-BR.md': 'Todos os seus documentos em uma só árvore.',
  };
  for (const [file, slogan] of Object.entries(slogans)) {
    const text = read(file);
    assert.ok(text.includes(`<strong>${slogan}</strong>`), file);
    for (const variant of ['light', 'dark']) {
      const logo = `docs/media/logo/belegbaum-logo-${variant}.svg`;
      assert.ok(text.includes(logo), `${file}: ${logo}`);
      assert.ok(fs.existsSync(path.join(ROOT, logo)), logo);
    }
  }
});
