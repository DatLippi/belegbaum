'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { toCsv, csvEscape, datevText, deDate, xrechnung } = require('../src/exports');

test('toCsv: BOM, semicolon and escaping', () => {
  const csv = toCsv(
    [
      { label: 'Name', key: 'name' },
      { label: 'Summe', value: (r) => r.total.toFixed(2) },
    ],
    [{ name: 'A;B', total: 12.5 }, { name: 'Mit "Quote"', total: 0 }]
  );
  assert.ok(csv.startsWith('\ufeff'), 'the BOM is missing');
  assert.ok(csv.includes('"A;B"'));
  assert.ok(csv.includes('"Mit ""Quote"""'));
  assert.ok(csv.includes('12.50'));
  assert.ok(csv.endsWith('\r\n'));
});

test('csvEscape: formulas are defused, amounts and phone numbers stay', () => {
  assert.equal(csvEscape('=HYPERLINK("https://boese.example","Klick")'), '"\'=HYPERLINK(""https://boese.example"",""Klick"")"');
  assert.equal(csvEscape("+cmd|' /C calc'!A0"), "'+cmd|' /C calc'!A0");
  assert.equal(csvEscape('-2+3+cmd|x'), "'-2+3+cmd|x");
  assert.equal(csvEscape('@SUMME(A1:A9)'), "'@SUMME(A1:A9)");
  assert.equal(csvEscape('\t=1+1'), "'\t=1+1");
  assert.equal(csvEscape('\r=1+1'), '"\'\r=1+1"');
  // unchanged: negative amounts (credit notes), phone numbers, normal texts, numbers
  assert.equal(csvEscape('-12.50'), '-12.50');
  assert.equal(csvEscape(-12.5), '-12.5');
  assert.equal(csvEscape('+49 30 1234-5'), '+49 30 1234-5');
  assert.equal(csvEscape('Müller GmbH'), 'Müller GmbH');
  assert.equal(csvEscape('Summe = 5'), 'Summe = 5');
  const csv = toCsv([{ label: 'Kunde', key: 'name' }], [{ name: '=1+1' }]);
  assert.ok(csv.includes("\r\n'=1+1\r\n"));
});

test('datevText: no separator/line break in the posting batch, formulas defused', () => {
  assert.equal(datevText('A;B "C"\r\nD'), 'A B  C D');
  assert.equal(datevText('=HYPERLINK("x")'), "'=HYPERLINK( x )");
  assert.equal(datevText(null), '');
  assert.equal(datevText('RE-2026-001'), 'RE-2026-001');
});

test('deDate: German date format', () => {
  assert.equal(deDate('2026-01-05'), '05.01.2026');
  assert.equal(deDate(null), '');
});

test('xrechnung: valid UBL/EN16931 XML with escaping', () => {
  const invoice = {
    number: 'RE-1',
    invoice_date: '2026-01-05',
    due_date: '2026-01-19',
    subtotal: 100,
    discount_total: 0,
    tax_total: 19,
    total: 119,
    currency: 'EUR',
    notes: 'Danke',
  };
  const company = { name: 'Muster GmbH', address1: 'Str. 1', city: 'Berlin', postal_code: '10115', country_code: 'DE', vat_number: 'DE1' };
  const client = { name: 'A & B GmbH', address1: 'Weg 2', city: 'Hamburg', postal_code: '20095', country_code: 'DE' };
  const items = [{ description: 'Leistung & mehr', quantity: 1, unit_price: 100, tax_rate: 19, line_total: 100 }];
  const xml = xrechnung(invoice, company, client, items);
  assert.ok(xml.startsWith('<?xml version="1.0"'));
  assert.ok(xml.includes('<cbc:ID>RE-1</cbc:ID>'));
  assert.ok(xml.includes('<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>'));
  assert.ok(xml.includes('<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>'));
  assert.ok(xml.includes('<cbc:TaxInclusiveAmount currencyID="EUR">119.00</cbc:TaxInclusiveAmount>'));
  assert.ok(xml.includes('<cbc:ID>S</cbc:ID>')); // Default tax rate
  assert.ok(xml.includes('A &amp; B GmbH'), 'the client name is not escaped');
  assert.ok(xml.includes('Leistung &amp; mehr'), 'the description is not escaped');
});

test('xrechnung: the document discount leaves the dunning fee alone', () => {
  const { xrechnungTotals } = require('../src/exports');
  const t = xrechnungTotals({ discount_total: 100 }, [
    { tax_rate: 19, line_total: 1000 },
    { tax_rate: 0, line_total: 5, discount_exempt: true },
  ]);
  assert.deepEqual(t.groups.map((g) => [g.rate, g.allowance, g.taxable, g.tax]), [[19, 100, 900, 171], [0, 0, 5, 0]]);
  assert.equal(t.payable, 1076);
});

test('xrechnung: final invoice with deposit deductions – consistent totals, no negative prices', () => {
  const { xrechnungTotals } = require('../src/exports');
  const items = [
    { description: 'Montage', quantity: 1, unit_price: 1000, tax_rate: 19, line_total: 1000 },
    { description: 'Fachbuch', quantity: 2, unit_price: 100, tax_rate: 7, line_total: 200 },
    { description: 'abzgl. Anzahlung RE-1 vom 01.02.2026, USt 19 %', quantity: -1, unit_price: 300, tax_rate: 19, line_total: -300, deposit_invoice_id: 1 },
    { description: 'abzgl. Anzahlung RE-1 vom 01.02.2026, USt 7 %', quantity: -1, unit_price: 60, tax_rate: 7, line_total: -60, deposit_invoice_id: 1 },
  ];
  const invoice = {
    number: 'RE-2', invoice_date: '2026-03-01', subtotal: 840, discount_total: 84, tax_total: 0, total: 0, currency: 'EUR',
    applied_deposits: [{ number: 'RE-1', invoice_date: '2026-02-01' }],
  };
  const company = { name: 'Muster GmbH', address1: 'Str. 1', city: 'Berlin', postal_code: '10115', vat_number: 'DE1' };
  const xml = xrechnung(invoice, company, { name: 'Kunde' }, items);
  const val = (tag) => Number(new RegExp(`<cbc:${tag} currencyID="EUR">([-\\d.]+)<`).exec(xml)[1]);

  // BT-106 Σ item net amounts, BT-107 discount (only on regular items, spread per rate)
  assert.equal(val('LineExtensionAmount'), 840);
  assert.equal(val('AllowanceTotalAmount'), 84);
  // BT-109 = BT-106 − BT-107
  assert.equal(val('TaxExclusiveAmount'), 756);
  const t = xrechnungTotals(invoice, items);
  const g19 = t.groups.find((g) => g.rate === 19);
  const g7 = t.groups.find((g) => g.rate === 7);
  assert.equal(g19.allowance + g7.allowance, 84);
  assert.equal(g19.allowance, 70); // 84 × 1000/1200
  assert.equal(g19.taxable, 630);
  assert.equal(g7.taxable, 126);
  // BT-110 = Σ tax per rate; BT-112 = BT-109 + BT-110; BT-115 = BT-112 (no BT-113)
  assert.equal(t.taxTotal, 119.7 + 8.82);
  assert.equal(val('TaxInclusiveAmount'), Math.round((756 + 128.52) * 100) / 100);
  assert.equal(val('PayableAmount'), val('TaxInclusiveAmount'));
  assert.ok(!xml.includes('PrepaidAmount'));
  // Σ item LineExtensionAmount = BT-106
  const lineSum = [...xml.matchAll(/<cac:InvoiceLine>[\s\S]*?<cbc:LineExtensionAmount currencyID="EUR">([-\d.]+)</g)]
    .reduce((s, m) => s + Number(m[1]), 0);
  assert.equal(Math.round(lineSum * 100) / 100, 840);
  // BR-27: no negative prices; deduction via a negative quantity
  assert.doesNotMatch(xml, /<cbc:PriceAmount[^>]*>-/);
  assert.match(xml, /<cbc:InvoicedQuantity unitCode="C62">-1.0000<\/cbc:InvoicedQuantity>/);
  // Reference to the deposit invoice (BG-3), commercial invoice 380
  assert.match(xml, /<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>RE-1<\/cbc:ID><cbc:IssueDate>2026-02-01<\/cbc:IssueDate>/);
  assert.match(xml, /<cbc:InvoiceTypeCode>380<\/cbc:InvoiceTypeCode>/);
});

test('xrechnung: a deposit invoice has type code 386, a negative price becomes a negative quantity', () => {
  const invoice = { number: 'RE-3', invoice_date: '2026-03-01', subtotal: 50, discount_total: 0, total: 59.5, is_deposit: true };
  const items = [
    { description: 'Anzahlung', quantity: 1, unit_price: 100, tax_rate: 19, line_total: 100 },
    { description: 'Nachlass', quantity: 1, unit_price: -50, tax_rate: 19, line_total: -50 },
  ];
  const xml = xrechnung(invoice, { name: 'A' }, { name: 'B' }, items);
  assert.match(xml, /<cbc:InvoiceTypeCode>386<\/cbc:InvoiceTypeCode>/);
  assert.doesNotMatch(xml, /<cbc:PriceAmount[^>]*>-/);
  assert.match(xml, /<cbc:PayableAmount currencyID="EUR">59.50</);
});

// ---- XRechnung 3.0: mandatory details, tax modes, credit note (check against the rules: scripts/validate-einvoice.sh)
// ----
const { countryCode, validIban, bankAccount, taxCategory, xrechnungIssues } = require('../src/exports');
const xrCompany = {
  name: 'Muster GmbH', email: 'rechnung@muster.de', phone: '+49 30 123', address1: 'Str. 1', city: 'Berlin', postal_code: '10115',
  country: 'Deutschland', vat_number: 'DE123456789', tax_number: '30/123/45678',
  bank_details: 'Musterbank · IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX',
};
const xrClient = { name: 'Kunde AG', email: 'einkauf@kunde.de', city: 'Hamburg', postal_code: '20095', country: 'DE', vat_number: 'DE987654321' };
const xrItems = [{ description: 'Beratung', quantity: 2, unit_price: 100, tax_rate: 19, line_total: 200 }];
const xrInvoice = { number: 'RE-10', invoice_date: '2026-09-01', service_from: '2026-08-28', service_to: '2026-08-28', due_date: '2026-09-15', currency: 'EUR', terms: 'Zahlbar in 14 Tagen.' };

test('countryCode / validIban / bankAccount', () => {
  assert.equal(countryCode('Deutschland'), 'DE');
  assert.equal(countryCode('frankreich'), 'FR');
  assert.equal(countryCode('at'), 'AT');
  assert.equal(countryCode(''), 'DE', 'empty country = Germany');
  assert.equal(countryCode('Atlantis'), null);
  assert.equal(validIban('DE89 3704 0044 0532 0130 00'), true);
  assert.equal(validIban('DE88 3704 0044 0532 0130 00'), false, 'wrong check digit');
  assert.deepEqual(bankAccount(xrCompany.bank_details), { iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' });
  assert.deepEqual(bankAccount('Kontonummer 12345, BLZ 100 000 00'), { iban: null, bic: null });
  // An invalid IBAN is not taken over
  assert.equal(bankAccount('IBAN DE00 1234 5678 9012 3456 78').iban, null);
});

test('xrechnung: XRechnung 3.0 identifier, electronic addresses, seller contact, bank transfer', () => {
  const xml = xrechnung(xrInvoice, xrCompany, xrClient, xrItems);
  assert.match(xml, /<cbc:CustomizationID>urn:cen\.eu:en16931:2017#compliant#urn:xeinkauf\.de:kosit:xrechnung_3\.0<\/cbc:CustomizationID>/);
  assert.match(xml, /<cbc:EndpointID schemeID="EM">rechnung@muster\.de<\/cbc:EndpointID>/);
  assert.match(xml, /<cbc:EndpointID schemeID="EM">einkauf@kunde\.de<\/cbc:EndpointID>/);
  assert.match(xml, /<cac:Contact><cbc:Name>Muster GmbH<\/cbc:Name><cbc:Telephone>\+49 30 123<\/cbc:Telephone><cbc:ElectronicMail>rechnung@muster\.de/);
  assert.match(xml, /<cbc:PaymentMeansCode>58<\/cbc:PaymentMeansCode>[\s\S]*<cbc:ID>DE89370400440532013000<\/cbc:ID>[\s\S]*<cbc:ID>COBADEFFXXX<\/cbc:ID>/);
  // Due date at document level (not in PaymentMeans – a schema error before)
  assert.match(xml, /<cbc:DueDate>2026-09-15<\/cbc:DueDate>\s*<cbc:InvoiceTypeCode>380/);
  assert.doesNotMatch(xml, /<cac:PaymentMeans>[\s\S]*<cbc:DueDate>/);
  // Tax number as BT-32, "n/a" without a buyer reference
  assert.match(xml, /<cbc:CompanyID>30\/123\/45678<\/cbc:CompanyID><cac:TaxScheme><cbc:ID>FC<\/cbc:ID>/);
  assert.match(xml, /<cbc:BuyerReference>n\/a<\/cbc:BuyerReference>/);
  assert.match(xrechnung(xrInvoice, xrCompany, { ...xrClient, buyer_reference: '04011000-1234-56' }, xrItems), /<cbc:BuyerReference>04011000-1234-56</);
  assert.match(xrechnung({ ...xrInvoice, po_number: 'PO-7' }, xrCompany, xrClient, xrItems), /<cbc:BuyerReference>PO-7<\/cbc:BuyerReference>\s*<cac:OrderReference><cbc:ID>PO-7</);
});

test('xrechnung: tax modes – reverse charge (AE), intra-Community (K), export (G)', () => {
  assert.deepEqual(taxCategory('standard', 19), { id: 'S', rate: 19 });
  assert.deepEqual(taxCategory('standard', 0), { id: 'Z', rate: 0 });
  assert.equal(taxCategory('reverse_charge', 19).rate, 0, 'exempt categories always 0 %');
  const zero = [{ description: 'Bauleistung', quantity: 1, unit_price: 1000, tax_rate: 0, line_total: 1000 }];
  const rc = xrechnung({ ...xrInvoice, tax_mode: 'reverse_charge' }, xrCompany, xrClient, zero);
  assert.match(rc, /<cac:TaxCategory><cbc:ID>AE<\/cbc:ID><cbc:Percent>0\.00<\/cbc:Percent><cbc:TaxExemptionReasonCode>VATEX-EU-AE<\/cbc:TaxExemptionReasonCode>/);
  assert.match(rc, /<cbc:PayableAmount currencyID="EUR">1000\.00</);
  const ic = xrechnung({ ...xrInvoice, tax_mode: 'intra_eu' }, xrCompany, { ...xrClient, country: 'Frankreich', city: 'Paris', postal_code: '75001', vat_number: 'FR12345678901' }, zero);
  assert.match(ic, /<cbc:ID>K<\/cbc:ID>/);
  assert.match(ic, /<cac:Delivery><cbc:ActualDeliveryDate>2026-08-28<\/cbc:ActualDeliveryDate><cac:DeliveryLocation>[\s\S]*<cbc:IdentificationCode>FR</);
  assert.match(xrechnung({ ...xrInvoice, tax_mode: 'export' }, xrCompany, { ...xrClient, country: 'USA' }, zero), /<cbc:TaxExemptionReasonCode>VATEX-EU-G</);
});

test('xrechnung: date of supply as delivery date (BT-72) or invoicing period (BG-14), never invented', () => {
  const none = { ...xrInvoice, service_from: null, service_to: null };
  const period = { ...xrInvoice, service_from: '2026-08-01', service_to: '2026-08-31' };
  assert.match(xrechnung(xrInvoice, xrCompany, xrClient, xrItems), /<cac:Delivery><cbc:ActualDeliveryDate>2026-08-28<\/cbc:ActualDeliveryDate><\/cac:Delivery>/);
  const xml = xrechnung({ ...period, po_number: 'PO-7' }, xrCompany, xrClient, xrItems);
  // Order of the UBL schema: BuyerReference, InvoicePeriod, OrderReference
  assert.match(xml, /<\/cbc:BuyerReference>\s*<cac:InvoicePeriod><cbc:StartDate>2026-08-01<\/cbc:StartDate><cbc:EndDate>2026-08-31<\/cbc:EndDate><\/cac:InvoicePeriod>\s*<cac:OrderReference>/);
  assert.doesNotMatch(xml, /<cac:Delivery>/);
  assert.doesNotMatch(xrechnung(none, xrCompany, xrClient, xrItems), /<cac:Delivery>|InvoicePeriod/);

  const field = (invoice) => xrechnungIssues(invoice, xrCompany, xrClient, xrItems).filter((i) => i.field === 'invoice.service_date').map((i) => i.level);
  assert.deepEqual(field(none), ['warning']);
  assert.deepEqual(field({ ...none, is_deposit: true }), [], 'a deposit invoice comes before the supply');
  assert.deepEqual(field({ ...none, tax_mode: 'intra_eu' }), ['error']);
  assert.doesNotMatch(xrechnung({ ...none, tax_mode: 'intra_eu' }, xrCompany, xrClient, xrItems), /ActualDeliveryDate/);
  // Issued before the field existed: the e-invoice stays as it was
  const legacy = { ...none, tax_mode: 'intra_eu', service_date_legacy: true };
  assert.deepEqual(field(legacy), []);
  assert.match(xrechnung(legacy, xrCompany, xrClient, xrItems), /<cbc:ActualDeliveryDate>2026-09-01</);
});

test('xrechnung: credit note as UBL CreditNote 381 with a reference to the original invoice', () => {
  const credit = { ...xrInvoice, number: 'GS-1', invoice_type: 'credit', po_number: 'RE-10', credit_for: { number: 'RE-10', invoice_date: '2026-09-01' } };
  const xml = xrechnung(credit, xrCompany, xrClient, xrItems);
  assert.match(xml, /<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"/);
  assert.match(xml, /<cbc:CreditNoteTypeCode>381<\/cbc:CreditNoteTypeCode>/);
  assert.match(xml, /<cac:CreditNoteLine>[\s\S]*<cbc:CreditedQuantity unitCode="C62">2\.0000<\/cbc:CreditedQuantity>/);
  assert.match(xml, /<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>RE-10<\/cbc:ID><cbc:IssueDate>2026-09-01</);
  assert.doesNotMatch(xml, /<cbc:DueDate>|InvoiceTypeCode|<cac:InvoiceLine>|OrderReference/);
  assert.match(xml, /<cbc:BuyerReference>n\/a</, 'the original number is not a buyer reference');
});

test('xrechnungIssues: mandatory details as errors, recommendations as notes', () => {
  const ids = (list) => list.map((i) => `${i.level}:${i.field}`).sort();
  assert.deepEqual(ids(xrechnungIssues(xrInvoice, xrCompany, { ...xrClient, buyer_reference: 'X' }, xrItems)), []);
  assert.deepEqual(ids(xrechnungIssues(xrInvoice, xrCompany, { ...xrClient, email: '' }, xrItems)), ['error:client.email', 'warning:client.buyer_reference']);
  assert.ok(ids(xrechnungIssues(xrInvoice, { ...xrCompany, bank_details: '' }, xrClient, xrItems)).includes('warning:company.bank_details'), 'formally valid without an IBAN');
  assert.ok(ids(xrechnungIssues({ ...xrInvoice, tax_mode: 'reverse_charge' }, xrCompany, { ...xrClient, vat_number: '' }, xrItems)).includes('error:client.vat_number'));
  assert.ok(ids(xrechnungIssues({ ...xrInvoice, tax_mode: 'export' }, { ...xrCompany, vat_number: '' }, xrClient, xrItems)).includes('error:company.vat_number'));
  assert.ok(ids(xrechnungIssues(xrInvoice, { ...xrCompany, vat_number: '', tax_number: '' }, xrClient, xrItems)).includes('error:company.vat_number'));
  assert.ok(ids(xrechnungIssues(xrInvoice, xrCompany, { ...xrClient, country: 'Atlantis' }, xrItems)).includes('error:client.country'));
  assert.ok(ids(xrechnungIssues({ ...xrInvoice, due_date: null, terms: '' }, xrCompany, xrClient, xrItems)).includes('error:invoice.due_date'));
  // Credit note: bank details/due date are not mandatory
  const credit = xrechnungIssues({ ...xrInvoice, invoice_type: 'credit', due_date: null, terms: '' }, { ...xrCompany, bank_details: '' }, xrClient, xrItems);
  assert.ok(!ids(credit).some((i) => /bank_details|due_date/.test(i)));
});
