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

/** EU countries except Germany, as code or name (the spellings of `countryCode()` in src/exports.js). */
const EU_COUNTRY = new RegExp(`^(${[
  'at|be|bg|cy|cz|dk|ee|es|fi|fr|gr|hr|hu|ie|it|lt|lu|lv|mt|nl|pl|pt|ro|se|si|sk',
  'österreich|oesterreich|austria|frankreich|france|italien|italy|spanien|spain|portugal|niederlande|netherlands|holland|belgien|belgium',
  'luxemburg|luxembourg|polen|poland|tschechien|czechia|czech republic|slowakei|slovakia|slowenien|slovenia|ungarn|hungary|kroatien|croatia',
  'rumänien|romania|bulgarien|bulgaria|griechenland|greece|zypern|cyprus|malta|dänemark|daenemark|denmark|schweden|sweden|finnland|finland',
  'irland|ireland|estland|estonia|lettland|latvia|litauen|lithuania',
].join('|')})$`, 'i');
const EU_VAT_ID = /^(AT|BE|BG|CY|CZ|DK|EE|EL|ES|FI|FR|GR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)(?=.*\d.*\d)[0-9A-Z+*]{2,13}$/;

/** Supply to another EU country, or reverse charge for a client there: VAT IDs of both sides (§ 14a Abs. 1 and 3 UStG). */
function needsVatIds(invoice, client) {
  if (invoice.tax_mode === 'intra_eu') return true;
  if (invoice.tax_mode !== 'reverse_charge') return false;
  // The VAT ID decides: the form fills in Germany as the country
  const vat = String(client.vat_number || '').toUpperCase().replace(/[\s.-]/g, '');
  return EU_VAT_ID.test(vat) || (!/^DE\d/.test(vat) && EU_COUNTRY.test(String(client.country || '').trim()));
}

/** Words or a paragraph that say why an item has no VAT, for example "§ 4 Nr. 21 UStG" or "§ 12 Abs. 3 UStG". */
const EXEMPTION = /steuerfrei|befreit|befreiung|nicht steuerbar|nullsteuersatz|exempt|zero.rate|§\s*\d/i;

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
  const items = invoice.items || [];
  const untaxed = items.some((it) => !Number(it.tax_rate) && Number(it.line_total) > 0);
  const texts = [invoice.notes, invoice.terms, invoice.footer, ...items.map((it) => it.description)];
  if ((invoice.tax_mode || 'standard') === 'standard' && untaxed && !texts.some((v) => EXEMPTION.test(String(v ?? '')))) missing.push('invoice.exemption_reason');
  // Loaded here: src/openapi.js needs only the codes, and ./taxMode loads the database
  const conflict = require('./taxMode').schemeConflict(company, invoice);
  if (conflict) missing.push(`invoice.${conflict}`);
  return missing;
}

/** For the answer of the API when a document is issued: only for invoices, a credit note corrects one as it was issued. */
const issuedDetails = (invoice, company) => ((invoice.invoice_type || 'invoice') === 'invoice' ? { missing_details: missingInvoiceDetails(invoice, company) } : {});

module.exports = { DETAIL_CODES, missingInvoiceDetails, issuedDetails };
