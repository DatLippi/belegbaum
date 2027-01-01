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
  const items = invoice.items || [];
  const untaxed = items.some((it) => !Number(it.tax_rate) && Number(it.line_total) > 0);
  const texts = [invoice.notes, invoice.terms, invoice.footer, ...items.map((it) => it.description)];
  if ((invoice.tax_mode || 'standard') === 'standard' && untaxed && !texts.some((v) => EXEMPTION.test(String(v ?? '')))) missing.push('invoice.exemption_reason');
  const conflict = schemeConflict(invoice, company);
  if (conflict) missing.push(conflict);
  return missing;
}

/** An IBAN with a correct check number, in groups or in one piece. The check number tells it apart from words like "KW12 Lieferung". */
function namesIban(text) {
  const upper = text.toUpperCase();
  return [...upper.matchAll(/(?:^|[^A-Z\d])(?=[A-Z]{2}\d{2})/g)].some((m) => {
    let iban = '';
    for (const [, group] of upper.slice(m.index + m[0].length).matchAll(/([A-Z\d]+)[\s-]{0,2}/gy)) {
      iban += group;
      if (iban.length > 34) return false;
      if (iban.length >= 15 && iban.replace(/\D/g, '').length >= 10 && ibanRemainder(iban) === 1) return true;
    }
    return false;
  });
}

/** ISO 7064 MOD 97-10: 1 for a valid IBAN. */
const ibanRemainder = (/** @type {string} */ iban) => [...iban.slice(4) + iban.slice(0, 4)]
  .reduce((rest, c) => [...String(parseInt(c, 36))].reduce((r, digit) => (r * 10 + Number(digit)) % 97, rest), 0);

const WAY = String.raw`(?:\bIBAN\b|paypal|lastschrift|abgebucht|eingezogen|\bSEPA\b|kreditkarte|kartenzahlung|barzahlung|direct debit|\bcard\b|\bbar\b|\bcash\b)`;
const PAYMENT_WAY = new RegExp(WAY, 'i');
/** "Nicht in bar", "don't accept PayPal", "PayPal ist nicht möglich": only a "not" that belongs to the way to pay, unlike "kein Skonto bei PayPal". */
const LINK = String.raw`(?:(?:mehr|in|per|mit|via|über|auf|by|with|pay|paid|payable|accept|take|any)\s+)*`;
const REFUSED = new RegExp(String.raw`(?:\b(?:nicht|kein(?:e[nmrs]?)?|not?|never|cannot)|n['’]t)\s+${LINK}${WAY}(?:[a-zäöü]*-?\s+(?:oder|noch|or|nor)\s+${LINK}${WAY})*`
  + String.raw`|${WAY}[a-zäöü]*\s+(?:(?:ist|sind|wird|werden|is|are|leider)\s+)*(?:nicht|not)\b`, 'gi');
const DATE = /\b\d{1,2}\.\s?\d{1,2}\.(?:\d{4}|\d{2})?(?!\d)|\b\d{4}-\d{2}-\d{2}\b/g;
/** "6 bar", but not "100 bar erhalten". */
const PRESSURE = /\d\s*bar\b(?!\s+(?:erhalten|bezahlt|gezahlt|beglichen|kassiert))/gi;

/** Does the text offer a way to pay? */
const namesPayment = (/** @type {string} */ text) => namesIban(text) || PAYMENT_WAY.test(text.replace(DATE, ' – ').replace(PRESSURE, ' ').replace(REFUSED, ' '));

/** Can the client pay this invoice online? That happens in the client portal, so the client needs access and a password: an invitation may never have arrived. */
function payableOnline(invoice, company) {
  // Members without the right for clients do not see the portal state (src/redact.js): then it does not decide
  if (invoice.client?.portal_enabled === false || invoice.client?.portal_password_set === false) return false;
  const total = Number(invoice.total);
  const currency = String(invoice.currency || company.currency || 'EUR').toUpperCase();
  return (company.online_payment || []).some((/** @type {any} */ way) => (way.min_amount == null || total >= Number(way.min_amount))
    && (way.max_amount == null || total <= Number(way.max_amount)) && (!way.currencies || way.currencies.includes(currency)));
}

/**
 * Recommended before issuing, not mandatory and not in the API: without bank details the client does not know where to pay.
 * @param {Record<string, any>} invoice  with `client`
 * @param {Record<string, any>} company  `online_payment`: see `onlineWays()` in src/gatewayConfig.js
 * @returns {string[]}
 */
export function missingPaymentDetails(invoice, company) {
  if (!(Number(invoice.total) > 0) || !blank(company.bank_details) || payableOnline(invoice, company)) return [];
  return namesPayment([invoice.notes, invoice.terms, invoice.footer].map((v) => v ?? '').join('\n')) ? [] : ['company.bank'];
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
