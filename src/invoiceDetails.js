'use strict';

/**
 * Mandatory details that an invoice lacks. Nothing is refused: the interface asks before issuing (mirrored in
 * public/js/invoiceCheck.js, test/invoiceCheck.test.js keeps both equal), the API names them in `missing_details`.
 *
 * Sources (read 2027-01-01):
 * - § 14 Abs. 4 UStG: https://www.gesetze-im-internet.de/ustg_1980/__14.html
 * - § 14a UStG (EU supplies, reverse charge: VAT IDs of both sides): https://www.gesetze-im-internet.de/ustg_1980/__14a.html
 * - § 34a UStDV (small businesses): https://www.gesetze-im-internet.de/ustdv_1980/__34a.html
 * Which detail is checked where: docs/architektur.md.
 */
const blank = (v) => !String(v ?? '').trim();

/** Codes in the order of the document; the due date is a recommendation. */
const DETAIL_CODES = [
  'company.name', 'company.address', 'company.tax', 'company.vat_id', 'client.address', 'client.vat_id', 'invoice.service_date', 'invoice.due_date',
  'invoice.exemption_reason', 'invoice.vat_missing', 'invoice.vat_charged', 'invoice.mode_exempt',
];

/** Supply to another EU country, or reverse charge for a client abroad: VAT IDs of both sides (§ 14a Abs. 1 and 3 UStG). */
function needsVatIds(invoice, client) {
  if (invoice.tax_mode === 'intra_eu') return true;
  return invoice.tax_mode === 'reverse_charge' && !blank(client.country) && !/^(de|deu|d|brd|deutschland|germany)$/i.test(String(client.country).trim());
}

/**
 * @param {Record<string, any>} invoice  with `client` and `items`
 * @param {Record<string, any>} company
 * @returns {string[]}
 */
function missingInvoiceDetails(invoice, company) {
  const client = invoice.client || {};
  const missing = [];
  // "Meine Firma" is the name of a company whose owner has not entered one yet (src/auth.js)
  if (blank(company.name) || company.name === 'Meine Firma') missing.push('company.name');
  if (blank(company.address1) || blank(company.postal_code) || blank(company.city)) missing.push('company.address');
  const vatIds = needsVatIds(invoice, client);
  if (blank(company.vat_number) && blank(company.tax_number)) missing.push('company.tax');
  else if (vatIds && blank(company.vat_number)) missing.push('company.vat_id');
  if (blank(client.address1) || blank(client.postal_code) || blank(client.city)) missing.push('client.address');
  if (vatIds && blank(client.vat_number)) missing.push('client.vat_id');
  // § 34a UStDV does not ask small businesses for the date of supply.
  // A deposit invoice is issued before the supply; the e-invoice for an EU supply needs a date even then
  if (invoice.tax_mode !== 'small_business' && (!invoice.is_deposit || invoice.tax_mode === 'intra_eu') && blank(invoice.service_from)) missing.push('invoice.service_date');
  if (blank(invoice.due_date)) missing.push('invoice.due_date');
  // An exemption needs its reason (§ 14 Abs. 4 Nr. 8 UStG); the other tax modes print one themselves
  const untaxed = (invoice.items || []).some((it) => !Number(it.tax_rate) && Number(it.line_total) > 0);
  if ((invoice.tax_mode || 'standard') === 'standard' && untaxed && [invoice.notes, invoice.terms, invoice.footer].every(blank)) missing.push('invoice.exemption_reason');
  // Loaded here: src/openapi.js needs only the codes, and ./taxMode loads the database
  const conflict = require('./taxMode').schemeConflict(company, invoice);
  if (conflict) missing.push(`invoice.${conflict}`);
  return missing;
}

/** For the answer of the API when a document is issued: only for invoices, a credit note corrects one as it was issued. */
const issuedDetails = (invoice, company) => ((invoice.invoice_type || 'invoice') === 'invoice' ? { missing_details: missingInvoiceDetails(invoice, company) } : {});

module.exports = { DETAIL_CODES, missingInvoiceDetails, issuedDetails };
