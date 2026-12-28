'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPdfBuffer, isHexColor, isDesign, listDesigns, DESIGN_IDS } = require('../src/pdf');

function sampleDoc() {
  return {
    kind: 'invoice',
    number: 'RE-1',
    status: 'sent',
    document_date: '2026-01-05',
    due_date: '2026-01-19',
    subtotal: 100,
    discount_total: 0,
    tax_total: 19,
    total: 119,
    amount_paid: 0,
    balance: 119,
    items: [{ description: 'Testleistung', quantity: 1, unit_price: 100, tax_rate: 19, line_total: 100 }],
  };
}

const opts = {
  company: { name: 'Muster GmbH', currency: 'EUR', locale: 'de' },
  client: { name: 'Kunde AG', address1: 'Weg 1', postal_code: '10115', city: 'Berlin', country: 'DE' },
  items: sampleDoc().items,
};

test('buildPdfBuffer: creates a valid PDF', async () => {
  const buf = await buildPdfBuffer(sampleDoc(), opts);
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.slice(0, 5).toString(), '%PDF-');
  assert.ok(buf.length > 1000, `too small: ${buf.length}`);
});

test('buildPdfBuffer: English localisation', async () => {
  const buf = await buildPdfBuffer(sampleDoc(), { ...opts, company: { ...opts.company, locale: 'en', currency: 'USD' } });
  assert.equal(buf.slice(0, 5).toString(), '%PDF-');
});

test('buildPdfBuffer: quote without payment fields', async () => {
  const doc = { ...sampleDoc(), kind: 'quote', status: 'sent', valid_until: '2026-02-01' };
  const buf = await buildPdfBuffer(doc, opts);
  assert.equal(buf.slice(0, 5).toString(), '%PDF-');
});

test('isHexColor: valid and invalid values', () => {
  assert.equal(isHexColor('#fff'), true);
  assert.equal(isHexColor('#2563eb'), true);
  assert.equal(isHexColor('#2563ebff'), true);
  assert.equal(isHexColor('2563eb'), false);
  assert.equal(isHexColor('red'), false);
  assert.equal(isHexColor(null), false);
});

/* ---------------- PDF designs ---------------- */

/** Extracts the text from a PDF generated without compression (`compress: false`). */
function pdfText(buf) {
  return [...buf.toString('latin1').matchAll(/\[([^\]]*)\] TJ/g)]
    .map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''))
    .join('\n');
}
const pageCount = (buf) => (buf.toString('latin1').match(/\/Type \/Page\n/g) || []).length;
/** Removes time stamps and the random file ID, so that outputs can be compared. */
const stable = (buf) => buf.toString('latin1').replace(/\(D:\d+Z\)/g, '').replace(/\/ID \[[^\]]*\]/, '');
const raw = (doc, extra = {}) => buildPdfBuffer(doc, { ...opts, compress: false, ...extra });

function manyItems(n) {
  return Array.from({ length: n }, (_, i) => ({
    description: `Position ${i + 1}`, quantity: 1, unit_price: 10, tax_rate: 19, line_total: 10,
  }));
}

test('designs: allow list and list', () => {
  assert.deepEqual(DESIGN_IDS, ['classic', 'modern', 'compact']);
  assert.equal(isDesign('modern'), true);
  assert.equal(isDesign('neon'), false);
  assert.equal(isDesign('toString'), false);
  assert.equal(isDesign(undefined), false);
  assert.deepEqual(listDesigns().map((d) => d.id), DESIGN_IDS);
  assert.ok(listDesigns().every((d) => d.label && d.description));
});

test('designs: all three create a valid PDF with the text of the document', async () => {
  for (const design of DESIGN_IDS) {
    const buf = await raw(sampleDoc(), { design });
    assert.equal(buf.slice(0, 5).toString(), '%PDF-', design);
    const text = pdfText(buf);
    for (const needle of ['Rechnung', 'RE-1', 'Testleistung', 'Muster GmbH', 'Kunde AG', 'Seite 1 von 1']) {
      assert.ok(text.includes(needle), `${design}: "${needle}" is missing`);
    }
    assert.equal(pageCount(buf), 1, design);
  }
});

test('date of supply: a single day, a period or nothing (DE + EN)', async () => {
  const text = async (service, locale = 'de') => pdfText(await raw({ ...sampleDoc(), service }, { company: { ...opts.company, locale } }));
  assert.match(await text({ from: '2026-01-03', to: '2026-01-03', period: false }), /Leistungsdatum: 03\.01\.2026/);
  const period = { from: '2025-12-01', to: '2025-12-31', period: true };
  assert.match(await text(period), /Leistungszeitraum: 01\.12\.2025 . 31\.12\.2025/);
  assert.match(await text(period, 'en'), /Service period: 12\/01\/2025 . 12\/31\/2025/);
  assert.doesNotMatch(await text(null), /Leistungs(datum|zeitraum)/);
});

test('designs: classic is the default, unknown values fall back to it', async () => {
  const base = stable(await raw(sampleDoc()));
  assert.equal(stable(await raw(sampleDoc(), { design: 'classic' })), base);
  assert.equal(stable(await raw(sampleDoc(), { design: 'gibt-es-nicht' })), base);
  assert.equal(stable(await raw(sampleDoc(), { design: null })), base);
});

test('designs: modern and compact look different from classic', async () => {
  const classic = stable(await raw(sampleDoc(), { design: 'classic' }));
  const modern = stable(await raw(sampleDoc(), { design: 'modern' }));
  const compact = stable(await raw(sampleDoc(), { design: 'compact' }));
  assert.notEqual(modern, classic);
  assert.notEqual(compact, classic);
  assert.notEqual(modern, compact);
});

test('designs: several pages and a footer with the page number in all designs', async () => {
  const pages = {};
  for (const design of DESIGN_IDS) {
    const items = manyItems(70);
    const buf = await raw({ ...sampleDoc(), items }, { design, items });
    const n = pageCount(buf);
    pages[design] = n;
    assert.ok(n >= 2, `${design}: expected several pages, got ${n}`);
    const text = pdfText(buf);
    for (let i = 1; i <= n; i++) assert.ok(text.includes(`Seite ${i} von ${n}`), `${design}: footer page ${i}`);
    assert.ok(text.includes('Position 70'), `${design}: the last line item is missing`);
  }
  assert.ok(pages.compact < pages.classic, `compact (${pages.compact}) should need fewer pages than classic (${pages.classic})`);
});

test('document title: credit note, pro forma, quote, invoice (DE + EN)', async () => {
  const titleOf = async (doc, locale = 'de') => {
    const text = pdfText(await raw(doc, { company: { ...opts.company, locale } }));
    return text.split('\n')[1]; // 0 = company name, 1 = title
  };
  assert.equal(await titleOf(sampleDoc()), 'Rechnung');
  assert.equal(await titleOf({ ...sampleDoc(), invoice_type: 'invoice' }), 'Rechnung');
  assert.equal(await titleOf({ ...sampleDoc(), invoice_type: 'credit' }), 'Gutschrift');
  assert.equal(await titleOf({ ...sampleDoc(), invoice_type: 'proforma' }), 'Proforma-Rechnung');
  assert.equal(await titleOf({ ...sampleDoc(), kind: 'quote' }), 'Angebot');
  assert.equal(await titleOf({ ...sampleDoc(), invoice_type: 'credit' }, 'en'), 'Credit note');
  assert.equal(await titleOf({ ...sampleDoc(), invoice_type: 'proforma' }, 'en'), 'Proforma invoice');
});

test('document title: deposit invoice (DE + EN), tax breakdown only with several rates', async () => {
  const titleOf = async (doc, locale = 'de') => pdfText(await raw(doc, { company: { ...opts.company, locale } })).split('\n')[1];
  assert.equal(await titleOf({ ...sampleDoc(), is_deposit: true }), 'Anzahlungsrechnung');
  assert.equal(await titleOf({ ...sampleDoc(), is_deposit: true }, 'en'), 'Deposit invoice');
  // A credit note stays a credit note, even if the source was a deposit
  assert.equal(await titleOf({ ...sampleDoc(), is_deposit: true, invoice_type: 'credit' }), 'Gutschrift');

  const multi = {
    ...sampleDoc(),
    tax_breakdown: [
      { rate: 19, net: 100, tax: 19 },
      { rate: 7, net: 100, tax: 7 },
    ],
  };
  const text = pdfText(await raw(multi));
  assert.ok(text.includes('MwSt. 19 %') && text.includes('MwSt. 7 %'), text);
  const single = pdfText(await raw({ ...sampleDoc(), tax_breakdown: [{ rate: 19, net: 100, tax: 19 }] }));
  assert.ok(single.includes('MwSt.') && !single.includes('MwSt. 19 %'));
});

test('currency: amounts in the currency of the document, otherwise in the company currency', async () => {
  const usd = pdfText(await raw({ ...sampleDoc(), currency: 'USD' }));
  assert.ok(usd.includes('119,00 USD'), 'total amount in USD');
  assert.ok(!usd.includes('EUR'), 'no company currency on a document in a foreign currency');
  assert.ok(pdfText(await raw(sampleDoc())).includes('119,00 EUR'), 'without a document currency: company currency');
});
