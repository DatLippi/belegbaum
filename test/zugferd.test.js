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
const invoice = { number: 'RE-1', invoice_date: '2026-09-01', service_from: '2026-08-28', service_to: '2026-08-28', due_date: '2026-09-15', currency: 'EUR', tax_mode: 'standard', terms: 'Zahlbar in 14 Tagen', subtotal: 960, tax_total: 182.4, total: 1142.4, amount_paid: 0 };

/** Read the embedded file from a pdfkit PDF (stream of the EmbeddedFile object, compressed with zlib). */
function embeddedFile(buf) {
  const s = buf.toString('latin1');
  const m = /\/Type \/EmbeddedFile[\s\S]*?stream\r?\n/.exec(s);
  if (!m) return null;
  const start = m.index + m[0].length;
  const end = s.indexOf('endstream', start);
  return zlib.inflateSync(buf.subarray(start, end)).toString('utf8');
}

test('facturxXml: CII in the profile EN 16931 with seller, buyer, line items, tax, bank transfer and totals', () => {
  const xml = facturxXml(invoice, company, client, items);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<rsm:CrossIndustryInvoice /);
  assert.ok(xml.includes(`<ram:ID>${FACTURX_GUIDELINE}</ram:ID>`));
  assert.ok(xml.includes('<ram:TypeCode>380</ram:TypeCode>'));
  assert.ok(xml.includes('<udt:DateTimeString format="102">20260901</udt:DateTimeString>'));
  assert.ok(xml.includes('<ram:Name>Muster &amp; Co GmbH</ram:Name>'), 'company name escaped');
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
  // Without a Leitweg-ID no buyer reference (optional in EN 16931, no "n/a" as in the XRechnung)
  assert.ok(!xml.includes('<ram:BuyerReference>'));
});

test('facturxXml: credit note 381 with a reference, exemptions grouped by category, document discount', () => {
  const credit = facturxXml({ ...invoice, number: 'GS-1', invoice_type: 'credit', credit_for: { number: 'RE-1', invoice_date: '2026-08-01' } }, company, client, items);
  assert.ok(credit.includes('<ram:TypeCode>381</ram:TypeCode>'));
  assert.ok(credit.includes('<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>RE-1</ram:IssuerAssignedID>'));
  assert.ok(credit.includes('<qdt:DateTimeString format="102">20260801</qdt:DateTimeString>'));
  assert.ok(!credit.includes('<ram:SpecifiedTradeSettlementPaymentMeans>'), 'credit note without payment instructions');

  // Reverse charge with stored rates of 19 % and 7 %: one category AE (0 %), tax 0
  const rcItems = [
    { description: 'A', quantity: 1, unit_price: 100, tax_rate: 19, line_total: 100 },
    { description: 'B', quantity: 1, unit_price: 50, tax_rate: 7, line_total: 50 },
  ];
  const rc = facturxXml({ ...invoice, tax_mode: 'reverse_charge', discount_total: 15 }, company, client, rcItems);
  assert.equal((rc.match(/<ram:CategoryCode>AE<\/ram:CategoryCode><ram:ExemptionReasonCode>VATEX-EU-AE/g) || []).length, 1, 'one breakdown for AE');
  assert.ok(rc.includes('<ram:BasisAmount>135.00</ram:BasisAmount>'));
  assert.ok(rc.includes('<ram:TaxTotalAmount currencyID="EUR">0.00</ram:TaxTotalAmount>'));
  assert.ok(rc.includes('<ram:AllowanceTotalAmount>15.00</ram:AllowanceTotalAmount>'));
  assert.ok(rc.includes('<ram:GrandTotalAmount>135.00</ram:GrandTotalAmount>'));

  const ic = facturxXml({ ...invoice, tax_mode: 'intra_eu' }, company, { ...client, country: 'Frankreich' }, items);
  assert.ok(ic.includes('<ram:CategoryCode>K</ram:CategoryCode>'));
  assert.ok(ic.includes('<ram:ShipToTradeParty>'), 'delivery address for an intra-Community supply');
  assert.ok(ic.includes('<ram:CountryID>FR</ram:CountryID>'));
});

test('facturxXml: date of supply as delivery date (BT-72) or billing period (BG-14)', () => {
  const date = (d) => `<udt:DateTimeString format="102">${d}</udt:DateTimeString>`;
  const single = facturxXml(invoice, company, client, items);
  assert.ok(single.includes(`<ram:ApplicableHeaderTradeDelivery><ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>${date('20260828')}</ram:OccurrenceDateTime>`));
  assert.ok(!single.includes('BillingSpecifiedPeriod'));

  const period = facturxXml({ ...invoice, service_from: '2026-08-01', service_to: '2026-08-31', discount_total: 10 }, company, client, items);
  // Order of the CII schema: tax, period, allowances
  assert.match(period, /<\/ram:ApplicableTradeTax>\s*<ram:BillingSpecifiedPeriod><ram:StartDateTime>.*20260801.*<ram:EndDateTime>.*20260831.*<\/ram:BillingSpecifiedPeriod>\s*<ram:SpecifiedTradeAllowanceCharge>/);
  assert.ok(!period.includes('ActualDeliverySupplyChainEvent'));

  const none = { ...invoice, service_from: null, service_to: null, tax_mode: 'intra_eu' };
  assert.ok(!facturxXml(none, company, client, items).includes('ActualDeliverySupplyChainEvent'), 'no invented date');
  assert.ok(facturxXml({ ...none, service_date_legacy: true }, company, client, items).includes(`<ram:OccurrenceDateTime>${date('20260901')}`), 'issued before the field existed');
});

test('facturxIssues: without the details that only XRechnung requires', () => {
  const noContact = { ...company, email: '', phone: '' };
  const noMail = { ...client, email: '' };
  const xr = xrechnungIssues(invoice, noContact, noMail, items).filter((i) => i.level === 'error').map((i) => i.field);
  assert.deepEqual(xr.sort(), ['client.email', 'company.email', 'company.phone']);
  assert.deepEqual(facturxIssues(invoice, noContact, noMail, items), [], 'complete for ZUGFeRD (also without the Leitweg-ID note)');
  // Credit note without a due date and payment terms: invalid in CII (BR-CO-25), not in the UBL CreditNote
  const credit = { ...invoice, invoice_type: 'credit', due_date: null, terms: '' };
  assert.deepEqual(facturxIssues(credit, company, client, items).map((i) => i.field), ['invoice.terms']);
  assert.ok(!xrechnungIssues(credit, company, client, items).some((i) => i.level === 'error'));
  // Address, tax identifier and due date stay mandatory
  const errs = facturxIssues({ ...invoice, due_date: null, terms: '' }, { ...company, vat_number: '', tax_number: '', city: '' }, client, items).map((i) => i.field);
  assert.deepEqual(errs.sort(), ['company.address', 'company.vat_number', 'invoice.due_date']);
});

test('zugferdApplies: only with ZUGFeRD switched on and not for pro forma invoices', () => {
  assert.equal(zugferdApplies(company, invoice), true);
  assert.equal(zugferdApplies({ ...company, zugferd: false }, invoice), false);
  assert.equal(zugferdApplies(company, { ...invoice, invoice_type: 'proforma' }), false);
  assert.equal(zugferdApplies(company, { ...invoice, invoice_type: 'credit' }), true);
});

test('buildInvoicePdf: PDF/A-3b with factur-x.xml, Factur-X XMP and embedded font', async () => {
  const { buffer, zugferd, issues } = await buildInvoicePdf({ ...invoice, client, items }, company);
  assert.equal(zugferd, 'embedded');
  assert.deepEqual(issues, []);
  const s = buffer.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.7'));
  assert.ok(s.includes('/AFRelationship /Alternative'));
  assert.ok(s.includes('/F (factur-x.xml)') && s.includes('/UF (factur-x.xml)'));
  assert.ok(s.includes('/Subtype /text#2Fxml'));
  assert.ok(s.includes('/OutputIntents'), 'sRGB output intent');
  assert.ok(s.includes('<pdfaid:part>3</pdfaid:part>') && s.includes('<pdfaid:conformance>B</pdfaid:conformance>'));
  assert.ok(s.includes('<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>') && s.includes('<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>'));
  assert.ok(s.includes('/FontFile2'), 'font embedded');
  assert.ok(!/\/BaseFont \/Helvetica/.test(s), 'no standard font that is not embedded');
  const xml = embeddedFile(buffer);
  assert.ok(xml && xml.includes('<ram:ID>RE-1</ram:ID>'), 'the embedded XML is the invoice');
});

test('buildInvoicePdf: without ZUGFeRD, for pro forma or with missing details the normal PDF', async () => {
  const plain = await buildInvoicePdf({ ...invoice, client, items }, { ...company, zugferd: false });
  assert.equal(plain.zugferd, null);
  assert.ok(!plain.buffer.toString('latin1').includes('factur-x.xml'));
  assert.ok(plain.buffer.toString('latin1').startsWith('%PDF-1.3'), 'previous PDF unchanged');

  const proforma = await buildInvoicePdf({ ...invoice, invoice_type: 'proforma', client, items }, company);
  assert.equal(proforma.zugferd, null);

  const incomplete = await buildInvoicePdf({ ...invoice, client: { ...client, city: '', postal_code: '' }, items }, company);
  assert.equal(incomplete.zugferd, 'incomplete');
  assert.deepEqual(incomplete.issues.filter((i) => i.level === 'error').map((i) => i.field), ['client.address']);
  assert.ok(!incomplete.buffer.toString('latin1').includes('factur-x.xml'));

  // generateInvoicePdf embeds only on request (e.g. not for reproducing the archive)
  assert.ok(!(await generateInvoicePdf({ ...invoice, client, items }, company)).toString('latin1').includes('factur-x.xml'));
  assert.ok((await generateInvoicePdf({ ...invoice, client, items }, company, { einvoice: true })).toString('latin1').includes('factur-x.xml'));
});

test('PDF/A: characters without a glyph in the font become "?", control characters a space (no .notdef)', async () => {
  const doc = {
    kind: 'invoice', invoice_type: 'invoice', number: 'RE-2', document_date: '2026-09-01', subtotal: 1, tax_total: 0, total: 1, amount_paid: 0, balance: 1,
    notes: 'Łódź „Nord“ ✓\tEnde', items: [{ description: 'Rakete 🚀', quantity: 1, unit_price: 1, tax_rate: 0, line_total: 1 }], tax_breakdown: [],
  };
  const einvoice = { xml: '<x/>', filename: 'factur-x.xml', xmp: facturxXmp() };
  const buf = await buildPdfBuffer(doc, { company, client, items: doc.items, accent: '#2563eb', compress: false, einvoice });
  const s = buf.toString('latin1');
  // The text consists of glyph IDs – the check is that only glyphs of the font are used (no ID 0 = .notdef)
  const hexRuns = [...s.matchAll(/\[([^\]]*)\] TJ/g)].flatMap((m) => [...m[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => h[1]));
  assert.ok(hexRuns.length > 0);
  for (const run of hexRuns) for (let i = 0; i < run.length; i += 4) assert.notEqual(run.slice(i, i + 4), '0000', '.notdef in the text');
});
