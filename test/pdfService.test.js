'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { toDocShape, resolveLogo, resolveDesign, isValidLogo, createPdfCache } = require('../src/pdfService');

test('toDocShape: Rechnung', () => {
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
  assert.equal(d.currency, 'CHF', 'Belegwährung wird durchgereicht');
  assert.equal(d.document_date, '2026-01-01');
  assert.equal(d.due_date, '2026-01-15');
  assert.equal(d.balance, 100);
  assert.equal(d.amount_paid, 19);
  assert.equal(d.items.length, 1);
});

test('toDocShape: Angebot hat kein Fälligkeits-/Restbetrags-Feld', () => {
  const q = { number: 'AN-1', status: 'sent', quote_date: '2026-01-01', valid_until: '2026-02-01', total: 50 };
  const d = toDocShape(q, 'quote');
  assert.equal(d.kind, 'quote');
  assert.equal(d.document_date, '2026-01-01');
  assert.equal(d.valid_until, '2026-02-01');
  assert.equal(d.balance, 50);
});

// Echtes 1×1-PNG (Abmessungen werden geprüft)
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** PNG-Kopf (Signatur + IHDR) mit beliebigen Abmessungen – ohne Bilddaten, reicht für die Größenprüfung. */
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

test('resolveLogo: Data-URL-PNG wird erkannt', async () => {
  const png = PNG_1X1;
  const r = await resolveLogo({ logo: png });
  assert.ok(r && r.buffer && r.mime === 'image/png');
});

test('resolveLogo: fehlendes/ungültiges Logo liefert null', async () => {
  assert.equal(await resolveLogo({}), null);
  assert.equal(await resolveLogo({ logo: 'data:image/gif;base64,R0lGOD' }), null);
  assert.equal(await resolveLogo({ logo: pngHeader(14000, 14000) }), null, 'Dekompressionsbombe aus Altbestand');
});

test('resolveLogo: URLs und Dateipfade werden nicht geladen (SSRF/Dateizugriff)', async () => {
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

test('isValidLogo: nur PNG/JPEG als Base64-Data-URL', () => {
  assert.equal(isValidLogo(PNG_1X1), true);
  assert.equal(isValidLogo(pngHeader(2000, 1000)), true);
  assert.equal(isValidLogo(pngHeader(14000, 14000)), false, 'zu groß (Dekompressionsbombe)');
  assert.equal(isValidLogo(pngHeader(100, 100, 1)), false, 'Interlacing');
  assert.equal(isValidLogo('data:image/png;base64,iVBORw0KGgo='), false, 'nur Signatur, keine Abmessungen');
  for (const v of ['http://example.com/logo.png', '/etc/passwd', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png,roh', '', null]) {
    assert.equal(isValidLogo(v), false, String(v));
  }
});

test('toDocShape: Belegtyp (Gutschrift/Proforma) wird ans PDF gereicht, Standard ist Rechnung', () => {
  assert.equal(toDocShape({ number: 'GS-1', invoice_type: 'credit' }, 'invoice').invoice_type, 'credit');
  assert.equal(toDocShape({ number: 'PF-1', invoice_type: 'proforma' }, 'invoice').invoice_type, 'proforma');
  assert.equal(toDocShape({ number: 'RE-1' }, 'invoice').invoice_type, 'invoice');
});

test('resolveDesign: gültige Designs, sonst classic', () => {
  assert.equal(resolveDesign({ pdf_design: 'modern' }), 'modern');
  assert.equal(resolveDesign({ pdf_design: 'compact' }), 'compact');
  assert.equal(resolveDesign({ pdf_design: 'unbekannt' }), 'classic');
  assert.equal(resolveDesign({}), 'classic');
  assert.equal(resolveDesign(null), 'classic');
});

test('toDocShape: Anzahlung und Steueraufschlüsselung (Abzugszeilen ohne Belegrabatt)', () => {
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

test('createPdfCache: gleicher Schlüssel innerhalb der TTL nur einmal erzeugt, danach neu', async () => {
  let clock = 1000;
  let builds = 0;
  const cached = createPdfCache({ ttlMs: 100, max: 10, now: () => clock });
  const build = async () => Buffer.from(`pdf-${++builds}`);
  // Gleichzeitige Anfragen teilen sich eine Erzeugung
  const [a, b] = await Promise.all([cached('k', build), cached('k', build)]);
  assert.equal(builds, 1);
  assert.equal(a.toString(), 'pdf-1');
  assert.equal(b, a);
  clock += 99;
  assert.equal((await cached('k', build)).toString(), 'pdf-1');
  // Anderer Schlüssel (z. B. geänderter Beleg) wird sofort neu erzeugt
  assert.equal((await cached('k2', build)).toString(), 'pdf-2');
  clock += 1; // TTL abgelaufen
  assert.equal((await cached('k', build)).toString(), 'pdf-3');
  assert.equal(builds, 3);
});

test('createPdfCache: Fehler werden nicht zwischengespeichert, höchstens max Einträge', async () => {
  let builds = 0;
  const cached = createPdfCache({ ttlMs: 60000, max: 2 });
  await assert.rejects(cached('x', async () => { builds++; throw new Error('kaputt'); }), /kaputt/);
  await new Promise((r) => setImmediate(r));
  assert.equal((await cached('x', async () => { builds++; return Buffer.from('ok'); })).toString(), 'ok');
  assert.equal(builds, 2);
  // Der älteste Eintrag fällt heraus, sobald mehr als max Schlüssel im Cache liegen
  const build = (tag) => async () => { builds++; return Buffer.from(tag); };
  await cached('y', build('y'));
  await cached('z', build('z'));
  const before = builds;
  await cached('x', build('x-neu'));
  assert.equal(builds, before + 1);
  await cached('z', build('z-neu'));
  assert.equal(builds, before + 1);
});
