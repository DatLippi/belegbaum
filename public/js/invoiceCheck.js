// What an invoice still lacks before it is issued, and the pre-filled due date. Pure functions without a DOM,
// checked in test/invoiceCheck.test.js; the matching question is in views/documents.js.
import { todayIso } from './ui.js';

const blank = (v) => !String(v ?? '').trim();

/**
 * Details still missing before issuing, in the order of the document. The due date is a recommendation, not mandatory.
 * `company.*` is completed in the settings, `client.address` at the client, `invoice.*` in the invoice.
 * @param {Record<string, any>} invoice  invoice with `client`
 * @param {Record<string, any>} company
 * @returns {string[]}
 */
export function missingInvoiceDetails(invoice, company) {
  const client = invoice.client || {};
  const missing = [];
  if (blank(company.address1) || blank(company.postal_code) || blank(company.city)) missing.push('company.address');
  if (blank(company.vat_number) && blank(company.tax_number)) missing.push('company.tax');
  if (blank(client.address1) || blank(client.postal_code) || blank(client.city)) missing.push('client.address');
  // A deposit invoice is issued before the supply; the e-invoice for an EU supply needs a date even then
  if ((!invoice.is_deposit || invoice.tax_mode === 'intra_eu') && blank(invoice.service_from)) missing.push('invoice.service_date');
  if (blank(invoice.due_date)) missing.push('invoice.due_date');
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
