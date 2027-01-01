'use strict';

/** Exemption for small businesses (§ 19 UStG): period, tax mode, worked examples, e-invoice, DATEV, interface. */
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { isSmallBusiness, decisiveDate, defaultTaxMode, schemeConflict } = require('../src/taxMode');
const { xrechnung, xrechnungIssues } = require('../src/exports');
const { facturxXml, facturxIssues } = require('../src/zugferd');
const { calculateTotals } = require('../src/utils');
const datev = require('../src/datev');

test.after(() => db.pool.end());

const small = { small_business: true };
const year2026 = { ...small, small_business_from: '2026-01-01', small_business_until: '2026-12-31' };

test('period: off by default, both limits belong to it, empty limits are open', () => {
  assert.equal(isSmallBusiness({}, '2026-06-01'), false);
  assert.equal(isSmallBusiness({ small_business_from: '2026-01-01' }, '2026-06-01'), false, 'dates without the switch do nothing');
  assert.equal(isSmallBusiness(small, '1999-01-01'), true);
  const days = ['2025-12-31', '2026-01-01', '2026-12-31', '2027-01-01'];
  assert.deepEqual(days.map((d) => isSmallBusiness(year2026, d)), [false, true, true, false]);
});

test('the end of the supply decides, otherwise the date of the document (UStAE 19.7)', () => {
  // Supplied in December, invoiced in January: the old scheme applies
  assert.equal(decisiveDate({ invoice_date: '2027-01-05', service_from: '2026-12-01', service_to: '2026-12-20' }), '2026-12-20');
  assert.equal(decisiveDate({ invoice_date: '2027-01-05' }), '2027-01-05');
  assert.equal(decisiveDate({ quote_date: '2026-05-01' }), '2026-05-01');
});

test('tax mode of a new document', () => {
  const mode = (client, owner = {}) => defaultTaxMode({ ...small, ...owner }, client, '2026-06-01');
  assert.equal(mode({ tax_mode: 'standard' }, { small_business: false }), 'standard');
  assert.equal(mode({ tax_mode: 'standard' }), 'small_business');
  assert.equal(mode(null), 'small_business');
  // § 19 (1) sentence 2 UStG: no exemption as an intra-Community supply
  assert.equal(mode({ tax_mode: 'intra_eu', country: 'FR' }), 'small_business');
  assert.equal(mode({ tax_mode: 'export', country: 'USA' }), 'small_business');
  // A service taxable abroad is not covered by § 19 UStG
  assert.equal(mode({ tax_mode: 'reverse_charge', country: 'Österreich' }), 'reverse_charge');
  assert.equal(mode({ tax_mode: 'reverse_charge', country: 'Deutschland', vat_number: 'ATU12345678' }), 'reverse_charge');
  assert.equal(mode({ tax_mode: 'reverse_charge', country: 'Deutschland', vat_number: 'DE123456789' }), 'small_business');
});

test('reverse charge: an unclear country or VAT field of a German client does not count as abroad', () => {
  const mode = (country, vat_number) => defaultTaxMode(small, { tax_mode: 'reverse_charge', country, vat_number }, '2026-06-01');
  for (const [country, vat] of [['BRD', 'DE123456789'], ['Germany (DE)', ''], ['Deutschland', 'USt-IdNr. DE123456789'], ['', 'beantragt']]) {
    assert.equal(mode(country, vat), 'small_business', `${country} ${vat}`);
  }
  assert.equal(mode('Republik Österreich', 'ATU 123 456 78'), 'reverse_charge');
  assert.equal(mode('Schweiz', ''), 'reverse_charge');
});

test('a draft that does not fit the scheme is recognised', () => {
  const draft = { tax_mode: 'standard', tax_total: 19, invoice_date: '2026-01-10' };
  assert.equal(schemeConflict(year2026, draft), 'vat_charged');
  assert.equal(schemeConflict(year2026, { ...draft, service_to: '2025-12-20' }), '');
  assert.equal(schemeConflict(year2026, { ...draft, tax_total: 0 }), '');
  assert.equal(schemeConflict({}, draft), '');
  assert.equal(schemeConflict(year2026, { ...draft, tax_mode: 'intra_eu', tax_total: 0 }), 'mode_exempt');
  assert.equal(schemeConflict(year2026, { tax_mode: 'small_business', invoice_date: '2027-01-02' }), 'vat_missing');
  assert.equal(schemeConflict(year2026, { tax_mode: 'reverse_charge', tax_total: 0, invoice_date: '2026-01-10' }), '');
});

const company = { name: 'Atelier Muster', email: 'post@atelier.example', phone: '+49 30 1234567', address1: 'Weg 1', city: 'Berlin', postal_code: '10115', country: 'DE', tax_number: '30/123/45678' };
const client = { name: 'Kunde AG', email: 'einkauf@kunde.example', city: 'Hamburg', postal_code: '20095', country: 'DE' };
const invoice = { number: 'RE-1', invoice_date: '2026-09-01', due_date: '2026-09-15', currency: 'EUR', tax_mode: 'small_business', discount_total: 50 };
// Worked example: 5 × 80 = 400 plus 100 = 500, less 10 % = 450, no VAT, to pay 450
const items = calculateTotals([
  { description: 'Illustration', quantity: 5, unit_price: 80, tax_rate: 0 },
  { description: 'Nutzungsrecht', quantity: 1, unit_price: 100, tax_rate: 0 },
], 10).items;

test('worked example: 500 less 10 % = 450 to pay, exempt with a reason in XRechnung and ZUGFeRD', () => {
  const totals = calculateTotals(items, 10);
  assert.deepEqual([totals.subtotal, totals.discount_total, totals.tax_total, totals.total], [500, 50, 0, 450]);

  const ubl = xrechnung(invoice, company, client, items);
  assert.match(ubl, /<cac:TaxCategory><cbc:ID>E<\/cbc:ID><cbc:Percent>0.00<\/cbc:Percent><cbc:TaxExemptionReason>Steuerbefreiung für Kleinunternehmer \(§ 19 UStG\)</);
  assert.doesNotMatch(ubl, /TaxExemptionReasonCode|<cbc:ID>Z</);
  assert.match(ubl, /<cbc:TaxAmount currencyID="EUR">0.00</);
  assert.match(ubl, /<cbc:PayableAmount currencyID="EUR">450.00</);

  const cii = facturxXml(invoice, company, client, items);
  assert.match(cii, /<ram:ExemptionReason>Steuerbefreiung für Kleinunternehmer \(§ 19 UStG\)<\/ram:ExemptionReason><ram:BasisAmount>450.00<\/ram:BasisAmount><ram:CategoryCode>E</);
  assert.doesNotMatch(cii, /ExemptionReasonCode/);
  assert.match(cii, /<ram:DuePayableAmount>450.00</);
});

test('mandatory details: tax number is enough, the date of supply is not asked for (§ 34a UStDV)', () => {
  const fields = (issues, level) => issues.filter((i) => i.level === level).map((i) => i.field);
  assert.deepEqual(fields(facturxIssues(invoice, company, client, items), 'error'), []);
  assert.ok(!fields(xrechnungIssues(invoice, company, client, items), 'warning').includes('invoice.service_date'));
  assert.ok(fields(xrechnungIssues({ ...invoice, tax_mode: 'standard' }, company, client, items), 'warning').includes('invoice.service_date'));
  assert.deepEqual(fields(facturxIssues(invoice, { ...company, tax_number: '' }, client, items), 'error'), ['company.vat_number']);
});

test('DATEV: own revenue account, expenses without input tax', () => {
  const booked = (r) => r.bookings.map((b) => [b.gross, b.contra, b.key]);
  const inv = { ...invoice, invoice_type: 'invoice', exchange_rate: 1, total: 450, client_name: 'Kunde' };
  assert.deepEqual(booked(datev.invoiceBookings(inv, items, datev.accountsOf({}).accounts)), [[450, '8192', '']]);
  assert.deepEqual(booked(datev.invoiceBookings(inv, items, datev.accountsOf({ datev_chart: '04' }).accounts)), [[450, '4184', '']]);
  const expense = { id: 1, amount: 119, tax_amount: 19, expense_date: '2026-03-01', vendor: 'Büro GmbH' };
  const { accounts } = datev.accountsOf({});
  assert.deepEqual(booked(datev.expenseBookings(expense, accounts, 'EUR')), [[-119, '4900', '9']]);
  assert.deepEqual(booked(datev.expenseBookings(expense, accounts, 'EUR', true)), [[-119, '4900', '']]);
});

test('interface: same period as the server, a document of the wrong scheme is named before issuing', async () => {
  const ui = await import('../public/js/invoiceCheck.js');
  for (const c of [{}, small, year2026, { ...small, small_business_from: '2026-07-01' }]) {
    for (const d of ['2025-12-31', '2026-01-01', '2026-06-30', '2026-07-01', '2026-12-31', '2027-01-01']) {
      assert.equal(ui.isSmallBusiness(c, d), isSmallBusiness(c, d), `${JSON.stringify(c)} on ${d}`);
    }
  }
  const ids = { vat_number: 'DE123456789' }; // § 14a UStG asks for both with some modes, that is not the point here
  const missing = (inv, c) => ui.missingInvoiceDetails({ due_date: '2026-09-15', client: { ...client, address1: 'Weg 2', ...ids }, ...inv }, { ...company, ...ids, ...c });
  const vat = { tax_mode: 'standard', tax_total: 19, service_from: '2026-06-01', service_to: '2026-06-01' };
  assert.deepEqual(missing(vat, year2026), ['invoice.vat_charged']);
  assert.deepEqual(missing(vat, {}), []);
  assert.deepEqual(missing({ tax_mode: 'small_business', tax_total: 0, invoice_date: '2026-06-01' }, year2026), []);
  assert.deepEqual(missing({ tax_mode: 'small_business', tax_total: 0, invoice_date: '2027-01-02' }, year2026), ['invoice.vat_missing']);
  for (const tax_mode of ['standard', 'reverse_charge', 'intra_eu', 'export', 'small_business']) {
    for (const day of ['2026-06-01', '2027-06-01']) {
      const doc = { tax_mode, tax_total: tax_mode === 'standard' ? 19 : 0, service_from: day };
      const expected = schemeConflict(year2026, doc);
      assert.deepEqual(missing(doc, year2026), expected ? [`invoice.${expected}`] : [], `${tax_mode} on ${day}`);
    }
  }
});
