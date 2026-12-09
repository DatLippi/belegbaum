'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { facturxXml, facturxIssues, facturxXmp, zugferdApplies, FACTURX_GUIDELINE } = require('../src/zugferd');
const { xrechnungIssues } = require('../src/exports');
const { buildInvoicePdf, generateInvoicePdf } = require('../src/pdfService');
const { buildPdfBuffer } = require('../src/pdf');

const company = {
  name: 'Muster & Co GmbH', email: 'rechnung@muster.example', phone: '+49 30 123456', address1: 'Musterstraße 1', city: 'Berlin',
  postal_code: '10115', country: 'Deutschland', vat_number: 'DE123456789', tax_number: '30/123/45678', currency: 'EUR',
  bank_details: 'IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX', zugferd: true,
};
const client = { name: 'Kunde AG', email: 'ap@kunde.example', address1: 'Hafenweg 2', city: 'Hamburg', postal_code: '20095', country: 'DE', vat_number: 'DE987654321' };
const items = [{ description: 'Beratung', quantity: 8, unit_price: 120, tax_rate: 19, line_total: 960 }];
const invoice = { number: 'RE-1', invoice_date: '2026-09-01', due_date: '2026-09-15', currency: 'EUR', tax_mode: 'standard', terms: 'Zahlbar in 14 Tagen', subtotal: 960, tax_total: 182.4, total: 1142.4, amount_paid: 0 };

/** Eingebettete Datei aus einem pdfkit-PDF lesen (Stream des EmbeddedFile-Objekts, zlib-komprimiert). */
function embeddedFile(buf) {
  const s = buf.toString('latin1');
  const m = /\/Type \/EmbeddedFile[\s\S]*?stream\r?\n/.exec(s);
  if (!m) return null;
  const start = m.index + m[0].length;
  const end = s.indexOf('endstream', start);
  return zlib.inflateSync(buf.subarray(start, end)).toString('utf8');
}

test('facturxXml: CII im Profil EN 16931 mit Verkäufer, Käufer, Positionen, Steuer, Überweisung und Summen', () => {
  const xml = facturxXml(invoice, company, client, items);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<rsm:CrossIndustryInvoice /);
  assert.ok(xml.includes(`<ram:ID>${FACTURX_GUIDELINE}</ram:ID>`));
  assert.ok(xml.includes('<ram:TypeCode>380</ram:TypeCode>'));
  assert.ok(xml.includes('<udt:DateTimeString format="102">20260901</udt:DateTimeString>'));
  assert.ok(xml.includes('<ram:Name>Muster &amp; Co GmbH</ram:Name>'), 'Firmenname maskiert');
  assert.ok(xml.includes('<ram:ID schemeID="VA">DE123456789</ram:ID>'));
  assert.ok(xml.includes('<ram:ID schemeID="FC">30/123/45678</ram:ID>'));
  assert.ok(xml.includes('<ram:CountryID>DE</ram:CountryID>'));
  assert.ok(xml.includes('<ram:BilledQuantity unitCode="C62">8.0000</ram:BilledQuantity>'));
  assert.ok(xml.includes('<ram:IBANID>DE89370400440532013000</ram:IBANID>'));
  assert.ok(xml.includes('<ram:BICID>COBADEFFXXX</ram:BICID>'));
  assert.ok(xml.includes('<ram:PaymentReference>RE-1</ram:PaymentReference>'));
  assert.ok(xml.includes('<ram:CalculatedAmount>182.40</ram:CalculatedAmount>'));
  assert.ok(xml.includes('<ram:TaxTotalAmount currencyID="EUR">182.40</ram:TaxTotalAmount>'));
  assert.ok(xml.includes('<ram:GrandTotalAmount>1142.40</ram:GrandTotalAmount>'));
  assert.ok(xml.includes('<ram:DuePayableAmount>1142.40</ram:DuePayableAmount>'));
  assert.ok(xml.includes('<ram:Description>Zahlbar in 14 Tagen</ram:Description>'));
  // Ohne Leitweg-ID keine Käuferreferenz (in EN 16931 optional, kein „n/a“ wie in der XRechnung)
  assert.ok(!xml.includes('<ram:BuyerReference>'));
});

test('facturxXml: Gutschrift 381 mit Verweis, Befreiungen je Kategorie zusammengefasst, Belegrabatt', () => {
  const credit = facturxXml({ ...invoice, number: 'GS-1', invoice_type: 'credit', credit_for: { number: 'RE-1', invoice_date: '2026-08-01' } }, company, client, items);
  assert.ok(credit.includes('<ram:TypeCode>381</ram:TypeCode>'));
  assert.ok(credit.includes('<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>RE-1</ram:IssuerAssignedID>'));
  assert.ok(credit.includes('<qdt:DateTimeString format="102">20260801</qdt:DateTimeString>'));
  assert.ok(!credit.includes('<ram:SpecifiedTradeSettlementPaymentMeans>'), 'Gutschrift ohne Zahlungsanweisung');

  // Reverse-Charge mit gespeicherten Sätzen 19 % und 7 %: eine Kategorie AE (0 %), Steuer 0
  const rcItems = [
    { description: 'A', quantity: 1, unit_price: 100, tax_rate: 19, line_total: 100 },
    { description: 'B', quantity: 1, unit_price: 50, tax_rate: 7, line_total: 50 },
  ];
  const rc = facturxXml({ ...invoice, tax_mode: 'reverse_charge', discount_total: 15 }, company, client, rcItems);
  assert.equal((rc.match(/<ram:CategoryCode>AE<\/ram:CategoryCode><ram:ExemptionReasonCode>VATEX-EU-AE/g) || []).length, 1, 'eine Aufschlüsselung für AE');
  assert.ok(rc.includes('<ram:BasisAmount>135.00</ram:BasisAmount>'));
  assert.ok(rc.includes('<ram:TaxTotalAmount currencyID="EUR">0.00</ram:TaxTotalAmount>'));
  assert.ok(rc.includes('<ram:AllowanceTotalAmount>15.00</ram:AllowanceTotalAmount>'));
  assert.ok(rc.includes('<ram:GrandTotalAmount>135.00</ram:GrandTotalAmount>'));

  const ic = facturxXml({ ...invoice, tax_mode: 'intra_eu' }, company, { ...client, country: 'Frankreich' }, items);
  assert.ok(ic.includes('<ram:CategoryCode>K</ram:CategoryCode>'));
  assert.ok(ic.includes('<ram:ShipToTradeParty>'), 'Lieferanschrift bei innergemeinschaftlicher Lieferung');
  assert.ok(ic.includes('<ram:CountryID>FR</ram:CountryID>'));
});

test('facturxIssues: ohne die nur in der XRechnung geforderten Angaben', () => {
  const noContact = { ...company, email: '', phone: '' };
  const noMail = { ...client, email: '' };
  const xr = xrechnungIssues(invoice, noContact, noMail, items).filter((i) => i.level === 'error').map((i) => i.field);
  assert.deepEqual(xr.sort(), ['client.email', 'company.email', 'company.phone']);
  assert.deepEqual(facturxIssues(invoice, noContact, noMail, items), [], 'für ZUGFeRD vollständig (auch ohne Leitweg-ID-Hinweis)');
  // Gutschrift ohne Fälligkeit und Zahlungsbedingungen: im CII ungültig (BR-CO-25), in der UBL-CreditNote nicht
  const credit = { ...invoice, invoice_type: 'credit', due_date: null, terms: '' };
  assert.deepEqual(facturxIssues(credit, company, client, items).map((i) => i.field), ['invoice.terms']);
  assert.ok(!xrechnungIssues(credit, company, client, items).some((i) => i.level === 'error'));
  // Adresse, Steuerkennung und Fälligkeit bleiben Pflicht
  const errs = facturxIssues({ ...invoice, due_date: null, terms: '' }, { ...company, vat_number: '', tax_number: '', city: '' }, client, items).map((i) => i.field);
  assert.deepEqual(errs.sort(), ['company.address', 'company.vat_number', 'invoice.due_date']);
});

test('zugferdApplies: nur bei eingeschaltetem ZUGFeRD und nicht für Proforma-Rechnungen', () => {
  assert.equal(zugferdApplies(company, invoice), true);
  assert.equal(zugferdApplies({ ...company, zugferd: false }, invoice), false);
  assert.equal(zugferdApplies(company, { ...invoice, invoice_type: 'proforma' }), false);
  assert.equal(zugferdApplies(company, { ...invoice, invoice_type: 'credit' }), true);
});

test('buildInvoicePdf: PDF/A-3b mit factur-x.xml, Factur-X-XMP und eingebetteter Schrift', async () => {
  const { buffer, zugferd, issues } = await buildInvoicePdf({ ...invoice, client, items }, company);
  assert.equal(zugferd, 'embedded');
  assert.deepEqual(issues, []);
  const s = buffer.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.7'));
  assert.ok(s.includes('/AFRelationship /Alternative'));
  assert.ok(s.includes('/F (factur-x.xml)') && s.includes('/UF (factur-x.xml)'));
  assert.ok(s.includes('/Subtype /text#2Fxml'));
  assert.ok(s.includes('/OutputIntents'), 'sRGB-Ausgabebedingung');
  assert.ok(s.includes('<pdfaid:part>3</pdfaid:part>') && s.includes('<pdfaid:conformance>B</pdfaid:conformance>'));
  assert.ok(s.includes('<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>') && s.includes('<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>'));
  assert.ok(s.includes('/FontFile2'), 'Schrift eingebettet');
  assert.ok(!/\/BaseFont \/Helvetica/.test(s), 'keine nicht eingebettete Standardschrift');
  const xml = embeddedFile(buffer);
  assert.ok(xml && xml.includes('<ram:ID>RE-1</ram:ID>'), 'eingebettetes XML ist die Rechnung');
});

test('buildInvoicePdf: ohne ZUGFeRD, bei Proforma oder fehlenden Angaben das normale PDF', async () => {
  const plain = await buildInvoicePdf({ ...invoice, client, items }, { ...company, zugferd: false });
  assert.equal(plain.zugferd, null);
  assert.ok(!plain.buffer.toString('latin1').includes('factur-x.xml'));
  assert.ok(plain.buffer.toString('latin1').startsWith('%PDF-1.3'), 'bisheriges PDF unverändert');

  const proforma = await buildInvoicePdf({ ...invoice, invoice_type: 'proforma', client, items }, company);
  assert.equal(proforma.zugferd, null);

  const incomplete = await buildInvoicePdf({ ...invoice, client: { ...client, city: '', postal_code: '' }, items }, company);
  assert.equal(incomplete.zugferd, 'incomplete');
  assert.deepEqual(incomplete.issues.filter((i) => i.level === 'error').map((i) => i.field), ['client.address']);
  assert.ok(!incomplete.buffer.toString('latin1').includes('factur-x.xml'));

  // generateInvoicePdf bettet nur auf Wunsch ein (z. B. nicht bei der Archiv-Reproduktion)
  assert.ok(!(await generateInvoicePdf({ ...invoice, client, items }, company)).toString('latin1').includes('factur-x.xml'));
  assert.ok((await generateInvoicePdf({ ...invoice, client, items }, company, { einvoice: true })).toString('latin1').includes('factur-x.xml'));
});

test('PDF/A: Zeichen ohne Glyph in der Schrift werden „?“, Steuerzeichen Leerzeichen (kein .notdef)', async () => {
  const doc = {
    kind: 'invoice', invoice_type: 'invoice', number: 'RE-2', document_date: '2026-09-01', subtotal: 1, tax_total: 0, total: 1, amount_paid: 0, balance: 1,
    notes: 'Łódź „Nord“ ✓\tEnde', items: [{ description: 'Rakete 🚀', quantity: 1, unit_price: 1, tax_rate: 0, line_total: 1 }], tax_breakdown: [],
  };
  const einvoice = { xml: '<x/>', filename: 'factur-x.xml', xmp: facturxXmp() };
  const buf = await buildPdfBuffer(doc, { company, client, items: doc.items, accent: '#2563eb', compress: false, einvoice });
  const s = buf.toString('latin1');
  // Text liegt als Glyph-IDs vor – geprüft wird, dass nur Glyphen der Schrift verwendet werden (keine ID 0 = .notdef)
  const hexRuns = [...s.matchAll(/\[([^\]]*)\] TJ/g)].flatMap((m) => [...m[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => h[1]));
  assert.ok(hexRuns.length > 0);
  for (const run of hexRuns) for (let i = 0; i < run.length; i += 4) assert.notEqual(run.slice(i, i + 4), '0000', '.notdef im Text');
});
