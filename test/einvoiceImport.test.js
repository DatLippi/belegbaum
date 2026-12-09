'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseEinvoice, extractXmlFromPdf, isoDate } = require('../src/einvoiceImport');
const { xrechnung } = require('../src/exports');
const { facturxXml } = require('../src/zugferd');
const { buildInvoicePdf, generatePdf } = require('../src/pdfService');

const FIXTURES = path.join(__dirname, 'fixtures', 'einvoice');
const seller = {
  name: 'Lieferant & Co KG', email: 'rechnung@lieferant.example', phone: '+49 30 555', address1: 'Werkstraße 5', city: 'Berlin',
  postal_code: '10115', country: 'Deutschland', vat_number: 'DE111111111', currency: 'EUR', bank_details: 'IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX',
};
const buyer = { name: 'Käufer GmbH', email: 'ap@kaeufer.example', address1: 'Hafen 1', city: 'Hamburg', postal_code: '20095', country: 'DE', vat_number: 'DE222222222' };
const own = { name: 'Käufer GmbH', vat_number: 'DE 222 222 222', currency: 'EUR' };
const items = [
  { description: 'Schrauben', quantity: 10, unit_price: 2.5, tax_rate: 19, line_total: 25 },
  { description: 'Fachbuch', quantity: 1, unit_price: 30, tax_rate: 7, line_total: 30 },
];
const invoice = { number: 'L-2026-77', invoice_date: '2026-09-10', due_date: '2026-09-24', currency: 'EUR', tax_mode: 'standard', terms: '14 Tage netto' };

test('isoDate: ISO und CII-Format 102', () => {
  assert.equal(isoDate('20260910'), '2026-09-10');
  assert.equal(isoDate('2026-09-10T00:00:00'), '2026-09-10');
  assert.equal(isoDate(''), '');
  assert.equal(isoDate('10.09.2026'), '');
});

test('parseEinvoice: XRechnung (UBL) – Kopf, Lieferant, Bank, Positionen, Steuer, Summen', () => {
  const inv = parseEinvoice(Buffer.from(xrechnung(invoice, seller, buyer, items)), own);
  assert.equal(inv.syntax, 'UBL');
  assert.equal(inv.format, 'XRechnung (UBL)');
  assert.equal(inv.type_code, '380');
  assert.equal(inv.is_credit, false);
  assert.equal(inv.number, 'L-2026-77');
  assert.equal(inv.issue_date, '2026-09-10');
  assert.equal(inv.due_date, '2026-09-24');
  assert.equal(inv.currency, 'EUR');
  assert.equal(inv.seller.name, 'Lieferant & Co KG');
  assert.equal(inv.seller.vat_number, 'DE111111111');
  assert.equal(inv.seller.country, 'DE');
  assert.equal(inv.seller.email, 'rechnung@lieferant.example');
  assert.deepEqual(inv.payment, { means_code: '58', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX', reference: 'L-2026-77' });
  assert.equal(inv.lines.length, 2);
  assert.deepEqual(inv.lines[0], { description: 'Schrauben', quantity: 10, unit: 'C62', unit_price: 2.5, net_amount: 25, tax_category: 'S', tax_rate: 19 });
  assert.deepEqual(inv.taxes.map((t) => [t.category, t.rate, t.basis, t.amount]), [['S', 19, 25, 4.75], ['S', 7, 30, 2.1]]);
  assert.deepEqual(
    [inv.totals.line_total, inv.totals.tax_basis, inv.totals.tax_total, inv.totals.grand_total, inv.totals.payable],
    [55, 55, 6.85, 61.85, 61.85]
  );
  assert.equal(inv.payment_terms, '14 Tage netto');
  assert.deepEqual(inv.warnings, [], 'stimmige Rechnung an die eigene Firma: keine Hinweise');
});

test('parseEinvoice: CII (XRechnung-CII/Factur-X) und ZUGFeRD-PDF liefern dieselben Daten wie UBL', async () => {
  const ubl = parseEinvoice(Buffer.from(xrechnung(invoice, seller, buyer, items)), own);
  const cii = parseEinvoice(Buffer.from(facturxXml(invoice, seller, buyer, items)), own);
  const pdf = await buildInvoicePdf({ ...invoice, client: buyer, items }, { ...seller, zugferd: true });
  const zf = parseEinvoice(pdf.buffer, own);
  assert.equal(cii.syntax, 'CII');
  assert.equal(cii.format, 'E-Rechnung EN 16931 (CII)');
  assert.equal(zf.format, 'ZUGFeRD/Factur-X EN 16931 (CII)');
  assert.equal(zf.from_pdf, true);
  for (const inv of [cii, zf]) {
    for (const k of ['number', 'issue_date', 'due_date', 'currency', 'type_code']) assert.equal(inv[k], ubl[k], k);
    assert.deepEqual(inv.totals, ubl.totals);
    assert.deepEqual(inv.taxes.map((t) => [t.category, t.rate, t.basis, t.amount]), ubl.taxes.map((t) => [t.category, t.rate, t.basis, t.amount]));
    assert.deepEqual(inv.lines.map((l) => [l.description, l.quantity, l.net_amount]), ubl.lines.map((l) => [l.description, l.quantity, l.net_amount]));
    assert.equal(inv.seller.vat_number, 'DE111111111');
    assert.equal(inv.payment.iban, 'DE89370400440532013000');
    assert.deepEqual(inv.warnings, []);
  }
});

test('parseEinvoice: Gutschrift (UBL-CreditNote und CII 381) ist als Gutschrift erkennbar', () => {
  const credit = { ...invoice, number: 'G-1', invoice_type: 'credit', due_date: null, credit_for: { number: 'L-2026-77', invoice_date: '2026-09-10' } };
  for (const xml of [xrechnung(credit, seller, buyer, items), facturxXml(credit, seller, buyer, items)]) {
    const inv = parseEinvoice(Buffer.from(xml), own);
    assert.equal(inv.type_code, '381');
    assert.equal(inv.is_credit, true);
    assert.equal(inv.preceding_invoice, 'L-2026-77');
    assert.equal(inv.totals.grand_total, 61.85);
  }
});

test('parseEinvoice: Dateien fremder Erzeuger (Mustang: PEPPOL-UBL, PDFBox-ZUGFeRD)', () => {
  const company = { name: 'Kunde & Partner GmbH', vat_number: 'DE987654321', currency: 'EUR' };
  const ubl = parseEinvoice(fs.readFileSync(path.join(FIXTURES, 'peppol-ubl-mustang.xml')), company);
  assert.equal(ubl.format, 'PEPPOL (UBL)');
  const pdf = parseEinvoice(fs.readFileSync(path.join(FIXTURES, 'zugferd-pdfbox.pdf')), company);
  assert.equal(pdf.format, 'ZUGFeRD/Factur-X EN 16931 (CII)');
  for (const inv of [ubl, pdf]) {
    assert.equal(inv.number, 'RE-1001');
    assert.equal(inv.issue_date, '2026-09-01');
    assert.equal(inv.seller.name, 'Belegbaum Demo GmbH');
    assert.equal(inv.seller.vat_number, 'DE123456789');
    assert.deepEqual([inv.totals.tax_basis, inv.totals.tax_total, inv.totals.grand_total], [960, 182.4, 1142.4]);
    assert.deepEqual(inv.warnings, []);
  }
});

test('parseEinvoice: andere Präfixe (UBL mit „ubl:“, CII mit „a:/b:“) werden gleich gelesen', () => {
  const ublXml = xrechnung(invoice, seller, buyer, items)
    .replace('<Invoice xmlns="', '<ubl:Invoice xmlns:ubl="')
    .replace('</Invoice>', '</ubl:Invoice>');
  const ciiXml = facturxXml(invoice, seller, buyer, items).replace(/rsm:/g, 'a:').replace(/ram:/g, 'b:');
  assert.equal(parseEinvoice(Buffer.from(ublXml), own).totals.grand_total, 61.85);
  assert.equal(parseEinvoice(Buffer.from(ciiXml), own).totals.grand_total, 61.85);
});

test('parseEinvoice: Hinweise – Rechenfehler, fremder Empfänger, Reverse-Charge, MINIMUM-Profil, Fremdwährung, IBAN', () => {
  const tampered = facturxXml(invoice, seller, buyer, items).replace('<ram:GrandTotalAmount>61.85<', '<ram:GrandTotalAmount>71.85<');
  const w1 = parseEinvoice(Buffer.from(tampered), own).warnings;
  assert.ok(w1.some((w) => /Netto plus Steuer/.test(w)), w1.join(' | '));

  const other = parseEinvoice(Buffer.from(xrechnung(invoice, seller, buyer, items)), { name: 'Andere GmbH', vat_number: 'DE333333333', currency: 'CHF' }).warnings;
  assert.ok(other.some((w) => /USt-IdNr\. DE222222222/.test(w)));
  assert.ok(other.some((w) => /Rechnungswährung EUR \(Firmenwährung CHF\)/.test(w)));

  const rc = parseEinvoice(Buffer.from(xrechnung({ ...invoice, tax_mode: 'reverse_charge' }, seller, buyer, items)), own).warnings;
  assert.ok(rc.some((w) => /§ 13b UStG/.test(w)));

  const minimum = facturxXml(invoice, seller, buyer, items).replace('<ram:ID>urn:cen.eu:en16931:2017</ram:ID>', '<ram:ID>urn:factur-x.eu:1p0:minimum</ram:ID>');
  const m = parseEinvoice(Buffer.from(minimum), own);
  assert.equal(m.format, 'E-Rechnung MINIMUM (CII)');
  assert.ok(m.warnings.some((w) => /MINIMUM\/BASIC WL/.test(w)));

  const badIban = facturxXml(invoice, seller, buyer, items).replace('DE89370400440532013000', 'DE00370400440532013000');
  assert.ok(parseEinvoice(Buffer.from(badIban), own).warnings.some((w) => /Prüfziffer/.test(w)));
});

test('parseEinvoice: keine E-Rechnung → verständlicher Fehler (400)', async () => {
  const plain = await generatePdf({ number: 'X', invoice_date: '2026-09-01', items: [], client: {} }, { name: 'A' }, 'invoice');
  /** @type {Array<[Buffer, RegExp]>} */
  const cases = [
    [plain, /enthält keine E-Rechnung/],
    [Buffer.from('<Foo/>'), /Unbekanntes Format/],
    [Buffer.from('<CrossIndustryDocument xmlns="urn:ferd:CrossIndustryDocument:invoice:1p0"/>'), /ZUGFeRD 1\.0/],
    [Buffer.from('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><ID>1</ID></Invoice>'), /es fehlt: Rechnungsdatum, Name des Verkäufers, Währung/],
    [Buffer.from('%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >> endobj'), /Verschlüsselte PDFs/],
    [Buffer.alloc(0), /Leere Datei/],
  ];
  for (const [buf, re] of cases) assert.throws(() => parseEinvoice(buf, own), (/** @type {any} */ e) => e.status === 400 && re.test(e.message), String(re));
});

test('extractXmlFromPdf: findet nur die Rechnungs-XML, nicht die XMP-Metadaten', async () => {
  const pdf = await buildInvoicePdf({ ...invoice, client: buyer, items }, { ...seller, zugferd: true });
  const xml = extractXmlFromPdf(pdf.buffer);
  assert.match(xml, /^<\?xml[^>]*\?>\s*<rsm:CrossIndustryInvoice/);
  assert.equal(extractXmlFromPdf(Buffer.from('%PDF-1.4\n%%EOF')), null);
});

test('extractXmlFromPdf: viele Datenströme in linearer Zeit', () => {
  const pdf = Buffer.from(`%PDF-1.7\n1 0 obj\n${'<< /Length 1 >> stream\nx\nendstream\n'.repeat(100000)}`);
  const t = Date.now();
  assert.equal(extractXmlFromPdf(pdf), null);
  assert.ok(Date.now() - t < 2000, `${Date.now() - t} ms`);
});
