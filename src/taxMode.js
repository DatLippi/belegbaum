'use strict';

/**
 * Tax mode of a document and the exemption for small businesses (Kleinunternehmer, § 19 UStG).
 *
 * Preview, not reviewed by a tax adviser. Sources (read 2026-12-28):
 * - § 19 UStG: https://www.gesetze-im-internet.de/ustg_1980/__19.html. Supplies taxable in Germany are exempt (1); the
 *   exemption for intra-Community supplies does not apply (1 sentence 2), except for new vehicles (6)
 * - § 34a UStDV: https://www.gesetze-im-internet.de/ustdv_1980/__34a.html. Details of such an invoice: amount in one sum
 *   with a note on the exemption; neither the date of supply nor an invoice number is mandatory
 * - Federal Ministry of Finance, letter of 2025-03-18, III C 3 - S 7360/00027/044/105: note (UStAE 14.7a), change of the
 *   scheme (UStAE 19.7): a supply carried out before the change keeps the old treatment
 *
 * The user sets the period. `src/turnover.js` warns before the turnover limits (25,000 / 100,000 euros), but never changes the setting.
 */
const { countryCode } = require('./exports');
const { businessToday } = require('./utils');

/** Modes that a client or the company can have as a default. */
const TAX_MODES = ['standard', 'reverse_charge', 'intra_eu', 'export'];
/** Modes of a document. `small_business` results from the setting of the company. */
const DOCUMENT_TAX_MODES = [...TAX_MODES, 'small_business'];
/** No VAT on the document, whatever rate the item has. */
const ZERO_TAX_MODES = DOCUMENT_TAX_MODES.filter((m) => m !== 'standard');

const day = (v) => (v ? String(v).slice(0, 10) : '');

/** Does the exemption apply to the company on this day? Both limits are inclusive, empty = open. */
function isSmallBusiness(company, date) {
  if (!company || !company.small_business) return false;
  const d = day(date) || businessToday();
  const from = day(company.small_business_from);
  const until = day(company.small_business_until);
  return (!from || d >= from) && (!until || d <= until);
}

/** The day that decides about the scheme: end of the supply, otherwise the date of the document. */
const decisiveDate = (doc) => day(doc.service_to || doc.service_from || doc.invoice_date || doc.quote_date) || businessToday();

const FOREIGN_VAT_ID = /^(AT|BE|BG|CH|CY|CZ|DK|EE|EL|ES|FI|FR|GB|GR|HR|HU|IE|IT|LI|LT|LU|LV|MT|NL|NO|PL|PT|RO|SE|SI|SK|XI)[0-9A-Z+*]{2,13}$/;

/**
 * A service taxable in the client's country is not covered by § 19 UStG, reverse charge stays.
 * A country name that is not recognised ("BRD") does not count as abroad without a foreign VAT ID.
 */
const isAbroad = (client) => {
  const vat = String(client.vat_number || '').toUpperCase().replace(/[\s.-]/g, '');
  // At least two digits: "USt-IdNr." or a word is not a VAT ID
  return (FOREIGN_VAT_ID.test(vat) && /\d.*\d/.test(vat)) || (countryCode(client.country) || 'DE') !== 'DE';
};

/**
 * Tax mode of a new document that does not name one itself.
 * @param {Record<string, any>} company
 * @param {Record<string, any> | null | undefined} client  tax_mode, country, vat_number
 * @param {string} date  see decisiveDate()
 */
function defaultTaxMode(company, client, date) {
  const mode = (client && client.tax_mode) || company.default_tax_mode || 'standard';
  if (!isSmallBusiness(company, date)) return mode;
  return mode === 'reverse_charge' && client && isAbroad(client) ? mode : 'small_business';
}

/**
 * Does the tax mode not fit the scheme on the decisive date, e.g. a draft from before a change? '' = it fits.
 * - `vat_charged`: VAT although the exemption applies (§ 14c (1) UStG: the VAT shown is owed)
 * - `mode_exempt`: EU supply or export although the exemption applies (right only for new vehicles, § 19 (6) UStG)
 * - `vat_missing`: exempt although the exemption does not apply
 * Mirrored in public/js/invoiceCheck.js.
 */
function schemeConflict(company, doc) {
  const mode = doc.tax_mode || 'standard';
  if (!isSmallBusiness(company, decisiveDate(doc))) return mode === 'small_business' ? 'vat_missing' : '';
  if (mode === 'standard' && Number(doc.tax_total)) return 'vat_charged';
  return mode === 'intra_eu' || mode === 'export' ? 'mode_exempt' : '';
}

module.exports = { TAX_MODES, DOCUMENT_TAX_MODES, ZERO_TAX_MODES, isAbroad, isSmallBusiness, decisiveDate, defaultTaxMode, schemeConflict };
