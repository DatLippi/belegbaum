#!/usr/bin/env node
'use strict';

/**
 * Creates sample e-invoices for all supported cases (tax modes, discounts, deposit, final invoice, credit note) in a
 * directory – input for the check with the validator (scripts/validate-einvoice.sh, runs in the CI). Each case yields
 * the
 * XRechnung (`<case>.xml`, UBL) and the ZUGFeRD PDF (`<case>.pdf`, PDF/A-3b with embedded CII XML). Aborts if a sample
 * is incomplete according to the pre-check or no ZUGFeRD PDF is created.
 *
 * Usage: node scripts/einvoice-samples.js <target directory>
 */
const fs = require('fs');
const path = require('path');
const { xrechnung, xrechnungIssues, xrechnungTotals, TAX_EXEMPTION } = require('../src/exports');
const { buildInvoicePdf } = require('../src/pdfService');

const out = process.argv[2];
if (!out) {
  console.error('Usage: node scripts/einvoice-samples.js <target folder>');
  process.exit(2);
}

const company = {
  name: 'Belegbaum Demo GmbH',
  email: 'rechnung@belegbaum.example',
  phone: '+49 30 1234567',
  address1: 'Musterstraße 1',
  city: 'Berlin',
  postal_code: '10115',
  country: 'Deutschland',
  vat_number: 'DE123456789',
  tax_number: '30/123/45678',
  currency: 'EUR',
  bank_details: 'Musterbank Berlin · IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX',
  girocode: true, // the QR code must keep the PDF valid as PDF/A-3
};
const client = {
  name: 'Kunde & Partner GmbH',
  contact_name: 'Erika Muster',
  email: 'einkauf@kunde.example',
  phone: '+49 40 555',
  address1: 'Hafenweg 2',
  city: 'Hamburg',
  postal_code: '20095',
  country: 'DE',
  vat_number: 'DE987654321',
};
// 2 × 2 pixels, RGBA (semi-transparent)
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGUlEQVR4nGNQTX79XzX5dQODavJrByCDAQBIPgeMQ3uH8AAAAABJRU5ErkJggg==';
const base = { invoice_date: '2026-09-01', service_from: '2026-08-28', service_to: '2026-08-28', due_date: '2026-09-15', currency: 'EUR', terms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.', tax_mode: 'standard' };
const line = (description, quantity, unit_price, tax_rate, extra = {}) => ({
  description, quantity, unit_price, tax_rate, line_total: Math.round(quantity * unit_price * 100) / 100, ...extra,
});

const cases = {
  standard: { invoice: { ...base, number: 'RE-1001', po_number: 'PO-4711', notes: 'Vielen Dank für Ihren Auftrag.' }, items: [line('Beratung', 8, 120, 19)] },
  'mehrere-steuersaetze-rabatt': {
    invoice: { ...base, number: 'RE-1002', discount_total: 50 },
    items: [
      line('Montage', 1, 1000, 19),
      // Item discount: 2 × 100 = 200, net 180
      { description: 'Fachbuch', quantity: 2, unit_price: 100, tax_rate: 7, line_total: 180 },
    ],
  },
  // Unit price with more than two decimals (BT-146)
  'preis-mit-drei-nachkommastellen': { invoice: { ...base, number: 'RE-1032', total: 148.75 }, items: [line('Schrauben', 1000, 0.125, 19)] },
  // Rounded per rate the VAT is 1.90 + 0.70 = 2.60; rounded once over both rates it would be 2.61
  'steuer-je-satz-gerundet': { invoice: { ...base, number: 'RE-1030', total: 22.68 }, items: [line('Reinigung', 1, 10.02, 19), line('Broschüre', 1, 10.06, 7)] },
  // The return has another tax rate: its share of the discount is a charge (BG-21)
  'rabatt-mit-ruecknahme': { invoice: { ...base, number: 'RE-1031', discount_total: 8, total: 87.84 }, items: [line('Reinigung', 1, 100, 19), line('Rücknahme Fachbuch', -1, 20, 7)] },
  // Service period (BG-14) instead of a delivery date
  leistungszeitraum: { invoice: { ...base, number: 'RE-1016', po_number: 'PO-4712', service_from: '2026-08-01', service_to: '2026-08-31', discount_total: 20 }, items: [line('Wartung August', 1, 250, 19)] },
  anzahlung: { invoice: { ...base, service_from: null, service_to: null, number: 'RE-1003', is_deposit: true }, items: [line('Anzahlung 30 % auf Angebot AN-12', 1, 900, 19)] },
  schlussrechnung: {
    invoice: { ...base, number: 'RE-1004', applied_deposits: [{ number: 'RE-1003', invoice_date: '2026-08-01' }] },
    items: [
      line('Gesamtleistung laut Angebot AN-12', 1, 3000, 19),
      line('abzgl. Anzahlung RE-1003 vom 01.08.2026, USt 19 %', -1, 900, 19, { deposit_invoice_id: 3 }),
    ],
  },
  'mahngebuehr-rabatt': {
    // The document discount of 100 applies to the service only, not to the dunning fee
    invoice: { ...base, number: 'RE-1015', discount_total: 100 },
    items: [line('Beratung', 1, 1000, 19), line('Mahngebühr (15.10.2026)', 1, 5, 0, { discount_exempt: true })],
  },
  'gutschrift-zeitraum': {
    invoice: { ...base, number: 'GS-1002', invoice_type: 'credit', service_from: '2026-08-01', service_to: '2026-08-31', due_date: null, credit_for: { number: 'RE-1016', invoice_date: '2026-09-01' } },
    items: [line('Gutschrift Wartung August', 1, 250, 19)],
  },
  gutschrift: {
    invoice: { ...base, number: 'GS-1001', invoice_type: 'credit', po_number: 'RE-1001', due_date: null, credit_for: { number: 'RE-1001', invoice_date: '2026-09-01' } },
    items: [line('Gutschrift Beratung (2 Stunden)', 2, 120, 19)],
  },
  'reverse-charge': {
    // with a document discount: allowance at document level in the exempt category AE
    invoice: { ...base, number: 'RE-1005', tax_mode: 'reverse_charge', discount_total: 250 },
    client: { ...client, name: 'Bau Nord GmbH' },
    items: [line('Bauleistung', 1, 5000, 0)],
  },
  'innergemeinschaftlich': {
    invoice: { ...base, number: 'RE-1006', tax_mode: 'intra_eu' },
    client: { ...client, name: 'Client SARL', city: 'Paris', postal_code: '75001', country: 'Frankreich', vat_number: 'FR12345678901' },
    items: [line('Maschine', 1, 12000, 0)],
  },
  'innergemeinschaftlich-zeitraum': {
    invoice: { ...base, number: 'RE-1017', tax_mode: 'intra_eu', service_from: '2026-08-03', service_to: '2026-08-21' },
    client: { ...client, name: 'Client SARL', city: 'Paris', postal_code: '75001', country: 'Frankreich', vat_number: 'FR12345678901' },
    items: [line('Ersatzteile in Teillieferungen', 3, 800, 0)],
  },
  ausfuhr: {
    invoice: { ...base, number: 'RE-1007', tax_mode: 'export' },
    client: { ...client, name: 'Client Inc.', city: 'New York', postal_code: '10001', country: 'USA', vat_number: '' },
    items: [line('Software-Lizenz', 3, 400, 0)],
  },
  'nur-steuernummer': {
    invoice: { ...base, number: 'RE-1008' },
    company: { ...company, vat_number: '' },
    client: { ...client, buyer_reference: '04011000-12345-34' },
    items: [line('Reinigung', 4, 45.5, 19)],
  },
  // Cash discount in the notation of BT-20 (BR-DE-18), after free text with a # and as the only entry
  skonto: {
    invoice: { ...base, number: 'RE-1021', terms: 'Bestellung #4711, zahlbar in 30 Tagen', cash_discount_percent: 2.5, cash_discount_days: 10, total: 1184 },
    items: [line('Beratung', 10, 95, 19), line('Fachbuch', 1, 50, 7)],
  },
  'skonto-ohne-text': {
    invoice: { ...base, number: 'RE-1022', terms: '', cash_discount_percent: 3, cash_discount_days: 7, total: 476 },
    items: [line('Montage', 1, 400, 19)],
  },
  // § 19 UStG: category E with the reason as text; no VAT ID, no date of supply, document discount 10 %
  kleinunternehmer: {
    invoice: { ...base, number: 'RE-1018', tax_mode: 'small_business', service_from: null, service_to: null, discount_total: 50 },
    company: { ...company, name: 'Atelier Muster', vat_number: '' },
    items: [line('Illustration', 5, 80, 0), line('Nutzungsrecht', 1, 100, 0)],
  },
  'kleinunternehmer-schlussrechnung': {
    invoice: { ...base, number: 'RE-1019', tax_mode: 'small_business', applied_deposits: [{ number: 'RE-1020', invoice_date: '2026-08-01' }] },
    company: { ...company, name: 'Atelier Muster', vat_number: '' },
    items: [line('Wandbild', 1, 1000, 0), line('abzgl. Anzahlung RE-1020 vom 01.08.2026', -1, 300, 0, { deposit_invoice_id: 3 }), line('Mahngebühr (15.10.2026)', 1, 5, 0, { discount_exempt: true })],
  },
  'kleinunternehmer-gutschrift': {
    invoice: { ...base, number: 'GS-1003', invoice_type: 'credit', tax_mode: 'small_business', due_date: null, credit_for: { number: 'RE-1018', invoice_date: '2026-09-01' } },
    company: { ...company, name: 'Atelier Muster', vat_number: '' },
    items: [line('Gutschrift Illustration', 1, 80, 0)],
  },
  'nullsatz': { invoice: { ...base, number: 'RE-1009' }, items: [line('Photovoltaik-Anlage (§ 12 Abs. 3 UStG)', 1, 8000, 0)] },
  // ZUGFeRD only (profile EN 16931): without contact details and electronic addresses, which only the XRechnung
  // requires
  'zugferd-ohne-kontakt': {
    only: 'zugferd',
    invoice: { ...base, number: 'RE-1011' },
    company: { ...company, email: '', phone: '', bank_details: '' },
    client: { ...client, email: '', phone: '', contact_name: '' },
    items: [line('Wartung', 2, 75, 19)],
  },
  // Logo with transparency, characters outside the PDF font (PDF/A forbids .notdef) and XML special characters
  sonderzeichen: {
    invoice: { ...base, number: 'RE-1010', notes: 'Danke <3 & bis bald ✓' },
    company: { ...company, name: 'Müller & Söhne <Bau> GmbH', logo: LOGO },
    client: { ...client, name: 'Łódź Sp. z o.o. „Nord“' },
    items: [line('Prüfung ✓ inkl. Zuschlag – 50 % 🚀', 1, 99.99, 19)],
  },
};

(async () => {
  fs.mkdirSync(out, { recursive: true });
  let failed = 0;
  for (const [name, c] of Object.entries(cases)) {
    const co = c.company || company;
    const cl = c.client || client;
    if (c.only !== 'zugferd') {
      const errors = xrechnungIssues(c.invoice, co, cl, c.items).filter((i) => i.level === 'error');
      if (errors.length) {
        failed++;
        console.error(`✗ ${name}: ${errors.map((e) => e.message).join(' | ')}`);
        continue;
      }
      fs.writeFileSync(path.join(out, `${name}.xml`), xrechnung(c.invoice, co, cl, c.items));
      console.log(`✓ ${name}.xml`);
    }
    // Totals for the print image (the embedded XML calculates for itself)
    const t = xrechnungTotals(c.invoice, c.items);
    const exempt = !!TAX_EXEMPTION[c.invoice.tax_mode];
    const sums = { subtotal: t.lineSum, tax_total: exempt ? 0 : t.taxTotal, total: exempt ? t.taxExclusive : t.payable, amount_paid: 0 };
    const pdf = await buildInvoicePdf({ ...c.invoice, ...sums, client: cl, items: c.items }, { ...co, zugferd: true });
    if (pdf.zugferd !== 'embedded') {
      failed++;
      console.error(`✗ ${name}.pdf: no e-invoice embedded (${pdf.issues.map((i) => i.message).join(' | ')})`);
      continue;
    }
    fs.writeFileSync(path.join(out, `${name}.pdf`), pdf.buffer);
    console.log(`✓ ${name}.pdf`);
  }
  process.exit(failed ? 1 : 0);
})();
