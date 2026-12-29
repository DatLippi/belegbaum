'use strict';

/**
 * Cash discount (Skonto): a client who pays within a few days may deduct a percentage. Off by default
 * (companies.cash_discount_enabled).
 *
 * Preview, not reviewed by a tax adviser. Sources (read 2026-12-28):
 * - § 14 (4) sentence 1 no. 7 UStG: a reduction agreed in advance has to be stated on the invoice
 *   https://www.gesetze-im-internet.de/ustg_1980/__14.html; "2 % Skonto bei Zahlung bis ..." is enough, no amount is needed
 *   (UStAE 14.5 (19))
 * - § 17 (1) UStG: the supplier corrects the VAT in the period in which the consideration changed, not in that of the invoice
 *   https://www.gesetze-im-internet.de/ustg_1980/__17.html, UStAE 17.1 (2); the invoice is not corrected (UStAE 17.1 (3a))
 * - UStAE 10.3 (1): the amount deducted is split into net amount and VAT
 * - UStAE, version of 2026-11-13: https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf
 * - Notation in the e-invoice: XRechnung 3.0.2, BT-20 and rule BR-DE-18
 *   https://xeinkauf.de/app/uploads/2024/07/302-XRechnung-2024-06-20.pdf
 *
 * The discount is a percentage of the invoice total without dunning fees and is taken with a payment (`payments.cash_discount`), which also sets
 * the day of the VAT correction. Whether a late or higher deduction is accepted is up to the user. Not available for deposit
 * invoices: the final invoice deducts the deposit in full.
 */
const { addDays, businessToday, isDepositDeduction, openAmount, round } = require('./utils');

const MAX_PERCENT = 50;
const MAX_DAYS = 365;

const fail = (status, message) => Object.assign(new Error(message), { status });
const blank = (v) => v === undefined || v === null || v === '';
const switchedOff = () => fail(409, 'Cash discount is switched off. You can switch it on in the settings of the company.');

/** Only a regular invoice can carry a discount: no credit note, pro forma or deposit invoice. */
const allowsDiscount = (invoice) => (invoice.invoice_type || 'invoice') === 'invoice' && !invoice.is_deposit;

/** Percentage of an amount in whole cents: 2 % of 51.25 is 1.03 as in PostgreSQL, floats alone give 1.02. */
const percentOf = (amount, percent) => Math.round((Math.round(amount * 100) * Math.round(percent * 100)) / 10000) / 100;

/** Payment terms such as "ohne Abzug" rule out a discount. Same rule in public/js/cashDiscount.js. */
const excludesDiscount = (terms) => /ohne\s+(jeden\s+)?abzug|rein\s+netto|without\s+(any\s+)?deduction|strictly\s+net/i.test(String(terms || ''));

/** Dunning fees are due in full: neither the percentage nor the split into net and VAT includes them. */
const isFee = (item) => item.discount_exempt === true && !isDepositDeduction(item);
const withoutFees = (items) => items.filter((it) => !isFee(it));
const feeTotal = (items) => round(items.filter(isFee).reduce((s, it) => s + Number(it.line_total) * (1 + Number(it.tax_rate) / 100), 0));

/** Checked terms `{ percent, days }`; `null` for none (empty or 0 %). */
function parseTerms(percent, days) {
  if (blank(percent) || Number(percent) === 0) return null;
  const p = Number(percent);
  if (!(p > 0 && p <= MAX_PERCENT) || Math.abs(p * 100 - Math.round(p * 100)) > 1e-6) {
    throw fail(400, `The cash discount must be between 0 and ${MAX_PERCENT} % with at most two decimals.`);
  }
  if (blank(days) || !Number.isInteger(Number(days)) || Number(days) < 1 || Number(days) > MAX_DAYS) {
    throw fail(400, `The period for the cash discount must be between 1 and ${MAX_DAYS} days.`);
  }
  return { percent: round(p), days: Number(days) };
}

/** Terms stored in a company or invoice row. */
const storedTerms = (row) => (row && !blank(row.cash_discount_percent) && !blank(row.cash_discount_days) ? parseTerms(row.cash_discount_percent, row.cash_discount_days) : null);

/**
 * Terms for saving an invoice. Fields missing in `data` keep the stored value; a new invoice takes the usual terms of the
 * company, unless its payment terms rule out a discount (a recurring invoice would be sent with both).
 * @param {Record<string, any>} company
 * @param {Record<string, any>} data  body with `cash_discount_percent` and `cash_discount_days`
 * @param {{ invoice: Record<string, any>, existing?: boolean }} context  type of the invoice, and its row when it exists
 */
function readTerms(company, data, { invoice, existing = false }) {
  const before = existing ? storedTerms(invoice) : null;
  if (data.cash_discount_percent === undefined && data.cash_discount_days === undefined) {
    if (existing) return before;
    const wanted = company.cash_discount_enabled && allowsDiscount(invoice) && !excludesDiscount(data.terms || company.invoice_terms);
    return wanted ? storedTerms(company) : null;
  }
  const either = (field) => (data[field] === undefined && existing ? invoice[field] : data[field]);
  const terms = parseTerms(either('cash_discount_percent'), either('cash_discount_days'));
  if (!terms || (before && before.percent === terms.percent && before.days === terms.days)) return terms;
  if (!company.cash_discount_enabled) throw switchedOff();
  if (!allowsDiscount(invoice)) throw fail(400, 'Cash discount is only possible on regular invoices, not on deposit invoices, credit notes or pro forma invoices.');
  return terms;
}

/**
 * What the client may deduct: `until` is the last day, `amount` the discount, `payable` the reduced amount. `available` is
 * false once something has been paid. `null` without terms.
 */
function discountOffer(invoice) {
  const terms = storedTerms(invoice);
  if (!terms || !allowsDiscount(invoice)) return null;
  const total = Number(invoice.total) || 0;
  const amount = percentOf(total - (Number(invoice.cash_discount_exempt) || 0), terms.percent);
  if (!(amount > 0)) return null;
  return {
    ...terms,
    until: addDays(invoice.invoice_date || businessToday(), terms.days),
    amount,
    payable: round(total - amount),
    available: !['draft', 'cancelled'].includes(invoice.status) && openAmount(invoice) === round(total),
  };
}

/** Amount of a discount from a request; missing or empty means none. */
function readDiscount(value) {
  if (blank(value)) return 0;
  if (!Number.isFinite(Number(value)) || Number(value) < 0) throw fail(400, 'The cash discount must be a number of at least 0.');
  return round(value);
}

/** May this payment take a discount on the invoice? `before` is the discount the payment already had. */
function assertDiscountAllowed(company, invoice, discount, before = 0) {
  if (!(discount > 0)) return;
  if (!invoice) throw fail(400, 'Please choose the invoice for the cash discount.');
  if (!company.cash_discount_enabled && discount > Number(before)) throw switchedOff();
  if (!allowsDiscount(invoice)) throw fail(400, 'Cash discount is only possible on regular invoices, not on deposit invoices, credit notes or pro forma invoices.');
}

/**
 * Payment terms for the e-invoice (BT-20): the free text, then the discount in the notation of the XRechnung, which has to
 * end with a line break. The free text must not contain `#` then; a line in this notation typed by hand gives way to the
 * terms of the invoice. BASISBETRAG only when the discount does not apply to the whole total.
 */
function einvoiceTerms(invoice) {
  const text = String(invoice.terms ?? '').trim() && String(invoice.terms);
  const offer = discountOffer(invoice);
  if (!offer) return text;
  const free = text.split(/\r?\n/).filter((l) => !/^\s*#SKONTO#/i.test(l)).join('\n').replace(/#/g, '').trim();
  const exempt = Number(invoice.cash_discount_exempt) || 0;
  const base = exempt ? `BASISBETRAG=${round(Number(invoice.total) - exempt).toFixed(2)}#` : '';
  return `${free ? `${free}\n` : ''}#SKONTO#TAGE=${offer.days}#PROZENT=${offer.percent.toFixed(2)}#${base}\n`;
}

module.exports = { MAX_PERCENT, MAX_DAYS, allowsDiscount, excludesDiscount, withoutFees, feeTotal, parseTerms, readTerms, discountOffer, readDiscount, assertDiscountAllowed, einvoiceTerms };
