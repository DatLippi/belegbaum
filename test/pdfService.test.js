'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { toDocShape, resolveLogo, resolveDesign, isValidLogo, createPdfCache } = require('../src/pdfService');

test('toDocShape: invoice', () => {
  const inv = {
    number: 'RE-1',
    status: 'sent',
    invoice_date: '2026-01-01',
    due_date: '2026-01-15',
    subtotal: 100,
    discount_total: 0,
    tax_total: 19,
    total: 119,
    amount_paid: 19,
    balance: 100,
    currency: 'CHF',
    items: [{ description: 'x' }],
  };
  const d = toDocShape(inv, 'invoice');
  assert.equal(d.kind, 'invoice');
  assert.equal(d.currency, 'CHF', 'the document currency is passed through');
  assert.equal(d.document_date, '2026-01-01');
  assert.equal(d.due_date, '2026-01-15');
  assert.equal(d.balance, 100);
  assert.equal(d.amount_paid, 19);
  assert.equal(d.items.length, 1);
});

test('toDocShape: a quote has no due date/remaining amount field', () => {
  const q = { number: 'AN-1', status: 'sent', quote_date: '2026-01-01', valid_until: '2026-02-01', total: 50 };
  const d = toDocShape(q, 'quote');
  assert.equal(d.kind, 'quote');
  assert.equal(d.document_date, '2026-01-01');
  assert.equal(d.valid_until, '2026-02-01');
  assert.equal(d.balance, 50);
});

// Real 1×1 PNG (dimensions are checked)
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** PNG header (signature + IHDR) with arbitrary dimensions – without image data, enough for the size check. */
function pngHeader(w, h, interlace = 0) {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  ihdr[16] = 8;
  ihdr[17] = 2;
  ihdr[20] = interlace;
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), ihdr]).toString('base64');
}

test('resolveLogo: a data URL PNG is recognised', async () => {
  const png = PNG_1X1;
  const r = await resolveLogo({ logo: png });
  assert.ok(r && r.buffer && r.mime === 'image/png');
});

test('resolveLogo: a missing/invalid logo returns null', async () => {
  assert.equal(await resolveLogo({}), null);
  assert.equal(await resolveLogo({ logo: 'data:image/gif;base64,R0lGOD' }), null);
  assert.equal(await resolveLogo({ logo: pngHeader(14000, 14000) }), null, 'decompression bomb from old data');
});

test('resolveLogo: URLs and file paths are not loaded (SSRF/file access)', async () => {
  const originalFetch = global.fetch;
  let fetched = 0;
  global.fetch = async () => {
    fetched += 1;
    throw new Error('darf nicht aufgerufen werden');
  };
  try {
    for (const logo of ['http://127.0.0.1:1/logo.png', 'https://169.254.169.254/latest/meta-data', '/etc/hostname', '/dev/zero', 'package.json']) {
      assert.equal(await resolveLogo({ logo }), null, logo);
    }
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(fetched, 0);
});

test('isValidLogo: only PNG/JPEG as a base64 data URL', () => {
  assert.equal(isValidLogo(PNG_1X1), true);
  assert.equal(isValidLogo(pngHeader(2000, 1000)), true);
  assert.equal(isValidLogo(pngHeader(14000, 14000)), false, 'too large (decompression bomb)');
  assert.equal(isValidLogo(pngHeader(100, 100, 1)), false, 'Interlacing');
  assert.equal(isValidLogo('data:image/png;base64,iVBORw0KGgo='), false, 'only a signature, no dimensions');
  for (const v of ['http://example.com/logo.png', '/etc/passwd', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png,roh', '', null]) {
    assert.equal(isValidLogo(v), false, String(v));
  }
});

test('toDocShape: the document type (credit note/pro forma) is passed to the PDF, the default is invoice', () => {
  assert.equal(toDocShape({ number: 'GS-1', invoice_type: 'credit' }, 'invoice').invoice_type, 'credit');
  assert.equal(toDocShape({ number: 'PF-1', invoice_type: 'proforma' }, 'invoice').invoice_type, 'proforma');
  assert.equal(toDocShape({ number: 'RE-1' }, 'invoice').invoice_type, 'invoice');
});

test('resolveDesign: valid designs, otherwise classic', () => {
  assert.equal(resolveDesign({ pdf_design: 'modern' }), 'modern');
  assert.equal(resolveDesign({ pdf_design: 'compact' }), 'compact');
  assert.equal(resolveDesign({ pdf_design: 'unbekannt' }), 'classic');
  assert.equal(resolveDesign({}), 'classic');
  assert.equal(resolveDesign(null), 'classic');
});

test('toDocShape: deposit and tax breakdown (deduction lines without the document discount)', () => {
  const shape = toDocShape(
    {
      number: 'RE-9',
      is_deposit: true,
      discount: 10,
      items: [
        { quantity: 1, unit_price: 1000, tax_rate: 19 },
        { quantity: -1, unit_price: 450, tax_rate: 19, deposit_invoice_id: 3 },
      ],
    },
    'invoice'
  );
  assert.equal(shape.is_deposit, true);
  assert.deepEqual(shape.tax_breakdown, [{ rate: 19, net: 450, tax: 85.5 }]);
  assert.equal(toDocShape({ number: 'RE-1' }, 'invoice').is_deposit, false);
  assert.equal(toDocShape({ number: 'AN-1', is_deposit: true }, 'quote').is_deposit, false);
});

test('createPdfCache: the same key is generated only once within the TTL, anew afterwards', async () => {
  let clock = 1000;
  let builds = 0;
  const cached = createPdfCache({ ttlMs: 100, max: 10, now: () => clock });
  const build = async () => Buffer.from(`pdf-${++builds}`);
  // Simultaneous requests share one generation
  const [a, b] = await Promise.all([cached('k', build), cached('k', build)]);
  assert.equal(builds, 1);
  assert.equal(a.toString(), 'pdf-1');
  assert.equal(b, a);
  clock += 99;
  assert.equal((await cached('k', build)).toString(), 'pdf-1');
  // A different key (e.g. changed document) is generated again at once
  assert.equal((await cached('k2', build)).toString(), 'pdf-2');
  clock += 1; // TTL expired
  assert.equal((await cached('k', build)).toString(), 'pdf-3');
  assert.equal(builds, 3);
});

test('createPdfCache: errors are not cached, at most max entries', async () => {
  let builds = 0;
  const cached = createPdfCache({ ttlMs: 60000, max: 2 });
  await assert.rejects(cached('x', async () => { builds++; throw new Error('kaputt'); }), /kaputt/);
  await new Promise((r) => setImmediate(r));
  assert.equal((await cached('x', async () => { builds++; return Buffer.from('ok'); })).toString(), 'ok');
  assert.equal(builds, 2);
  // The oldest entry drops out as soon as more than max keys are in the cache
  const build = (tag) => async () => { builds++; return Buffer.from(tag); };
  await cached('y', build('y'));
  await cached('z', build('z'));
  const before = builds;
  await cached('x', build('x-neu'));
  assert.equal(builds, before + 1);
  await cached('z', build('z-neu'));
  assert.equal(builds, before + 1);
});

test('credit note: the PDF names the invoice it corrects, not as an order number', async () => {
  const { buildPdfBuffer } = require('../src/pdf');
  const { pdfLayout } = require('./helpers/pdfLayout');
  const record = { number: 'GS-1', invoice_type: 'credit', invoice_date: '2027-01-02', po_number: 'RE-1', credit_for: { number: 'RE-1', invoice_date: '2027-01-01' }, items: [] };
  const text = async (r) => pdfLayout(await buildPdfBuffer(toDocShape(r, 'invoice'), { company: { name: 'Muster GmbH' }, client: {}, items: [], compress: false })).flat().map((t) => t.text).join('');
  assert.match(await text(record), /Rechnung RE-1 vom 01\.01\.2027/);
  assert.doesNotMatch(await text(record), /Bestellnr/);
  assert.match(await text({ ...record, po_number: 'B-7' }), /Bestellnr\.: B-7/);
});
