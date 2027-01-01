'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPdfBuffer, DESIGN_IDS } = require('../src/pdf');
const { pdfLayout, overlaps } = require('./helpers/pdfLayout');

const company = { name: 'Muster GmbH', address1: 'Weg 1', postal_code: '10115', city: 'Berlin', country: 'DE', tax_number: '30/123/45678', currency: 'EUR', locale: 'de' };
const client = { name: 'Kunde AG', address1: 'Weg 2', postal_code: '20095', city: 'Hamburg' };
const item = (description, extra = {}) => ({ description, quantity: 2, unit_price: 50, tax_rate: 19, line_total: 100, ...extra });
const doc = {
  kind: 'invoice', number: 'RE-1', status: 'sent', document_date: '2027-01-01', due_date: '2027-01-15',
  subtotal: 100, discount_total: 0, tax_total: 19, total: 119, amount_paid: 0, balance: 119,
};
const LONG = 'Montage und Anschluss der Anlage im Keller nach Aufmaß. '.repeat(260).trim();

/**
 * Pages of the document, each checked for overlapping texts, margins and footer.
 * @param {any[]} items
 * @param {Record<string, any>} [options]
 */
async function layout(items, { design = 'classic', company: own = {}, ...extra } = {}) {
  const full = { ...company, ...own };
  const pages = pdfLayout(await buildPdfBuffer({ ...doc, ...extra }, { company: full, client, items, design, compress: false }));
  pages.forEach((page, i) => {
    assert.deepEqual(overlaps(page), [], `${design}: overlapping texts on page ${i + 1}`);
    for (const t of page) assert.ok(t.x >= 49 && t.x + t.width <= 546, `${design}, page ${i + 1}: "${t.text}" leaves the page margins`);
    const last = Math.max(...page.filter((t) => !isFooter(t)).map((t) => t.y));
    assert.ok(last < Math.min(...page.filter(isFooter).map((t) => t.y)) - 8, `${design}, page ${i + 1}: text runs into the footer`);
  });
  return pages;
}
const isFooter = (t) => t.y > 800;
const find = (page, text) => page.find((t) => t.text === text);
const words = (pages) => pages.flat().map((t) => t.text).join(' ').replace(/\s+/g, ' ');

test('100 items: table header on every page with items, every number beside its amount', async () => {
  for (const design of DESIGN_IDS) {
    const items = Array.from({ length: 100 }, (_, i) => item(`Artikel ${i + 1}`));
    const pages = await layout(items, { design });
    assert.ok(pages.length > 2, design);
    let seen = 0;
    for (const page of pages) {
      const rows = page.filter((t) => /^Artikel \d+$/.test(t.text));
      if (!rows.length) continue;
      const head = find(page, 'Beschreibung');
      assert.ok(head && find(page, 'Betrag') && head.y < rows[0].y, `${design}: no table header`);
      for (const row of rows) {
        seen++;
        assert.equal(row.text, `Artikel ${seen}`, design);
        const line = page.filter((t) => Math.abs(t.y - row.y) < 0.1).map((t) => t.text);
        assert.deepEqual(line.sort(), [String(seen), row.text, '2', '50,00', '19%', '100,00'].sort(), design);
      }
    }
    assert.equal(seen, 100, design);
  }
});

test('a description over several pages starts on the first page, with number and amount at its beginning', async () => {
  for (const design of DESIGN_IDS) {
    const pages = await layout([item(LONG), item('Danach')], { design });
    const begin = pages[0].find((t) => t.text.startsWith('Montage und Anschluss'));
    assert.ok(begin, `${design}: the item starts on page 1`);
    for (const text of ['1', '2', '50,00', '100,00']) {
      assert.ok(pages[0].some((t) => t.text === text && Math.abs(t.y - begin.y) < 0.1), `${design}: "${text}" beside the beginning`);
    }
    const parts = pages.filter((page) => page.some((t) => t.text.includes('Montage')));
    assert.ok(parts.length >= 3, design);
    for (const page of parts) assert.ok(find(page, 'Beschreibung'), `${design}: table header on the continued page`);
    assert.equal(words(pages).match(/Aufmaß/g).length, 260, `${design}: no text is lost`);
  }
});

test('an item of up to ten lines stays in one piece, whatever its place on the page', async () => {
  const lines = Array.from({ length: 9 }, (_, i) => `Zeile ${i + 1} der Position`);
  for (const design of DESIGN_IDS) {
    for (let n = 0; n <= 45; n += 3) {
      const pages = await layout([...Array.from({ length: n }, () => item('Artikel')), item(lines.join('\n'))], { design });
      const page = pages.find((p) => find(p, lines[0]));
      for (const line of lines) assert.ok(find(page, line), `${design}, after ${n} items: "${line}"`);
    }
  }
});

test('totals stay together and above the footer', async () => {
  const extra = { amount_paid: 50, cash_discount_taken: 2, balance: 67, discount_total: 5, tax_breakdown: [{ rate: 19, net: 70, tax: 13.3 }, { rate: 7, net: 30, tax: 2.1 }] };
  for (const design of DESIGN_IDS) {
    for (let n = 10; n <= 44; n++) {
      const pages = await layout(Array.from({ length: n }, () => item('Artikel')), { design, ...extra });
      const page = pages.find((p) => find(p, 'Zwischensumme'));
      for (const text of ['Rabatt', 'Gesamt', 'Bereits bezahlt', 'Offener Betrag']) assert.ok(find(page, text), `${design}, ${n} items: "${text}"`);
    }
  }
});

test('long notes continue on the next page and the following text comes after them', async () => {
  for (const design of DESIGN_IDS) {
    const pages = await layout([item('Artikel')], { design, notes: LONG, footer: 'Schlusszeile', terms: 'Zeile\n'.repeat(30) });
    assert.equal(words(pages).match(/Aufmaß/g).length, 260, design);
    const end = pages.findIndex((p) => find(p, 'Schlusszeile'));
    const last = pages[end].filter((t) => t.text.includes('Montage')).at(-1);
    if (last) assert.ok(find(pages[end], 'Fußtext').y > last.y, design);
  }
});

test('words without a space are cut, large amounts and long company names stay in their place', async () => {
  for (const design of DESIGN_IDS) {
    await layout([item('X'.repeat(300), { quantity: 1234567.8912, unit_price: 123456789.12, line_total: 987654321098.76 })], {
      design, subtotal: 987654321098.76, total: 1175308642107.52, tax_total: 187654321008.76,
      company: { website: `https://${'lang'.repeat(60)}.example` },
    });
  }
});

test('quantity and rate with a decimal comma, a discount of the item is named', async () => {
  const text = words(await layout([item('Artikel', { quantity: 1.5, tax_rate: 5.5, discount: 10 })]));
  assert.match(text, /\b1,5\b/);
  assert.match(text, /5,5%/);
  assert.match(text, /abzgl\. 10 % Rabatt/);
  const exact = words(await layout([item('Artikel', { tax_rate: 8.875, discount: 12.345 })]));
  assert.match(exact, /8,875%/);
  assert.match(exact, /abzgl\. 12,345 % Rabatt/);
});

test('several rates: net amount and tax per rate, the tax-free part too', async () => {
  const text = words(await layout([item('Artikel')], { tax_breakdown: [{ rate: 19, net: 100, tax: 19 }, { rate: 0, net: 40, tax: 0 }] }));
  assert.match(text, /MwSt\. 19 % auf 100,00/);
  assert.match(text, /MwSt\. 0 % auf 40,00/);
  const free = words(await layout([item('Artikel')], { tax_breakdown: [{ rate: 19, net: 100, tax: 19 }, { rate: 0, net: 0, tax: 0 }] }));
  assert.doesNotMatch(free, /MwSt\. \d+ % auf/, 'an item that costs nothing is no second rate');
});
