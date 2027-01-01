// What an invoice still lacks before it is issued, and the pre-filled due date. Pure functions without a DOM,
// checked in test/invoiceCheck.test.js; the matching question is in views/documents.js.
import { todayIso } from './ui.js';

const blank = (v) => !String(v ?? '').trim();

/** Does § 19 UStG apply to the company on this day? Mirrors `isSmallBusiness` in src/taxMode.js. */
export function isSmallBusiness(company, date) {
  if (!company || !company.small_business) return false;
  const day = String(date || todayIso()).slice(0, 10);
  const from = String(company.small_business_from || '').slice(0, 10);
  const until = String(company.small_business_until || '').slice(0, 10);
  return (!from || day >= from) && (!until || day <= until);
}

/** The tax mode does not fit the scheme on the date of supply. Mirrors `schemeConflict` in src/taxMode.js. */
function schemeConflict(invoice, company) {
  const small = isSmallBusiness(company, invoice.service_to || invoice.service_from || invoice.invoice_date);
  const mode = invoice.tax_mode || 'standard';
  if (!small) return mode === 'small_business' ? 'invoice.vat_missing' : '';
  if (mode === 'standard' && Number(invoice.tax_total)) return 'invoice.vat_charged';
  return mode === 'intra_eu' || mode === 'export' ? 'invoice.mode_exempt' : '';
}

/** Supply to another EU country, or reverse charge for a client abroad: VAT IDs of both sides (§ 14a Abs. 1 and 3 UStG). */
function needsVatIds(invoice, client) {
  if (invoice.tax_mode === 'intra_eu') return true;
  return invoice.tax_mode === 'reverse_charge' && !blank(client.country) && !/^(de|deu|d|brd|deutschland|germany)$/i.test(String(client.country).trim());
}

/**
 * Details still missing before issuing, in the order of the document. Mirrors src/invoiceDetails.js, with the sources there.
 * The due date is a recommendation, not mandatory. `company.*` is completed in the settings, `client.*` at the client,
 * `invoice.*` in the invoice.
 * @param {Record<string, any>} invoice  with `client` and `items`
 * @param {Record<string, any>} company
 * @returns {string[]}
 */
export function missingInvoiceDetails(invoice, company) {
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
  const conflict = schemeConflict(invoice, company);
  if (conflict) missing.push(conflict);
  return missing;
}

/**
 * Due date from the invoice date and the company's payment term. Empty without a valid date; without a payment term
 * 14 days apply as in the backend (src/db.js), 0 means due immediately.
 * @param {string} invoiceDate  YYYY-MM-DD
 * @param {number | string | null | undefined} termDays
 */
export function dueDateFor(invoiceDate, termDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(invoiceDate || ''));
  if (!m) return '';
  const days = blank(termDays) || !(Number(termDays) >= 0) ? 14 : Math.floor(Number(termDays));
  return todayIso(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
}
