'use strict';

/** Kind of revenue of an invoice by tax rate, tax mode and client: for the DATEV accounts and the codes of the VAT return. */
const { countryCode } = require('./exports');

/** VAT ID with a country code from another EU country, else ''. */
function euVatId(v) {
  const id = String(v || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return /^(AT|BE|BG|CY|CZ|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI)[A-Z0-9]{2,13}$/.test(id) ? id : '';
}

const EU_COUNTRIES = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'];

/** Reverse charge: the account depends on where the client is based. Without a country, a client counts as German. */
function reverseCharge(invoice) {
  const id = euVatId(invoice.client_vat_number);
  // Northern Ireland (XI) belongs to the EU for goods only
  if (id && !id.startsWith('XI')) return { key: 'datev_account_eu_services' };
  const vat = String(invoice.client_vat_number || '').replace(/\s/g, '').toUpperCase();
  if (/^DE\d/.test(vat)) return { key: 'datev_account_reverse_charge' };
  const country = invoice.client_country ? countryCode(invoice.client_country) : '';
  if (EU_COUNTRIES.includes(country)) return { reason: 'vat_id' };
  // A foreign VAT ID outside the EU (CHE…, GB…, XI…) or a country outside the EU
  if (/^[A-Z]{2}/.test(vat) || (country && country !== 'DE')) return { key: 'datev_account_foreign_services' };
  return country === null ? { reason: 'country' } : { key: 'datev_account_reverse_charge' };
}

/** Revenue account (`key`) for a tax rate, or the `reason` why there is none. */
function revenueKey(invoice, rate) {
  if (rate === 19) return { key: 'datev_account_revenue' };
  if (rate === 7) return { key: 'datev_account_revenue_reduced' };
  if (rate !== 0) return { reason: 'tax_rate' };
  if (invoice.tax_mode === 'reverse_charge') return reverseCharge(invoice);
  if (invoice.tax_mode === 'intra_eu') return euVatId(invoice.client_vat_number) ? { key: 'datev_account_intra_eu' } : { reason: 'vat_id' };
  if (invoice.tax_mode === 'export') return { key: 'datev_account_export' };
  if (invoice.tax_mode === 'small_business') return { key: 'datev_account_small_business' };
  return { key: 'datev_account_revenue_zero' };
}

module.exports = { EU_COUNTRIES, euVatId, revenueKey };
