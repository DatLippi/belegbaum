'use strict';

/**
 * Turnover of a small business (Kleinunternehmer) against the limits of § 19 (1) UStG, for the warning on the dashboard.
 *
 * Preview, not reviewed by a tax adviser. Sources (read 2027-01-02):
 * - § 19 UStG: https://www.gesetze-im-internet.de/ustg_1980/__19.html. (1): exempt if the turnover was at most 25,000 euros in the
 *   previous calendar year and is at most 100,000 euros in the current one. (2): turnover = supplies taxable in Germany, calculated on the
 *   payments received, without certain exempt supplies and without the sale of assets
 * - Federal Ministry of Finance, letter of 2025-03-18, III C 3 - S 7360/00027/044/105, with these sections of the UStAE:
 *   19.1 (2): above 25,000 in the previous year nothing is exempt in the current one, however low its turnover. The supply that exceeds
 *   100,000 is itself taxable in full. 19.1 (3): in the year in which the business starts, 25,000 is the limit for that year, and the
 *   actual turnover counts, not an annual figure projected from it
 *   19.2 (1): deposits count when they are received. 19.2 (2): supplies for which the recipient owes the VAT count.
 *   19.2 (4): assets do not count. 19.7 (1): once the limit of the current year is exceeded, older supplies paid later are taxable too
 * - § 10 (1) UStG: the consideration is without VAT. UStAE 1.3: dunning fees are damages, not a consideration
 *
 * What follows from that for a payment: its net amount counts on the day of the payment. Left out are VAT, dunning fees, sales in the asset
 * register (if their invoice contains nothing else) and services taxable abroad (reverse charge for a client abroad). A payment without an issued invoice counts in full: its
 * VAT is unknown, and a deposit counts.
 *
 * What Belegbaum cannot know: turnover outside the program, and which supplies are exempt under § 4 no. 8 to 29 UStG. The latter count,
 * so the warning comes rather too early than too late.
 */
const db = require('./db');
const { paymentParts, saysVat, loadPayments } = require('./cashBasis');
const { FEE } = require('./taxReport');
const { isSmallBusiness, decisiveDate, isAbroad } = require('./taxMode');
const { atRate, isForeign, rateMissing } = require('./companyCurrency');
const { round, businessToday } = require('./utils');

/** Limit for the previous year, and for the year in which the business starts. */
const LIMIT_PREVIOUS = 25000;
/** Limit for the current year. */
const LIMIT_CURRENT = 100000;
/** Share of a limit from which the warning appears. */
const NEAR = 0.8;

/**
 * What a payment adds to the turnover, in the company currency.
 * @param {any} company
 * @param {any} payment  from `loadPayments()`
 * @param {{ paid: number, discount: number }} before  paid on the same invoice before it
 * @param {Set<number>} [sales]  invoices for sold assets
 * @returns {{ amount: number, unassigned?: boolean }}
 */
function countedAmount(company, payment, before, sales = new Set()) {
  const { invoice, items } = payment;
  const paid = Number(payment.amount);
  if (!invoice) return { amount: round(paid), unassigned: true };
  // A deposit for the sale and a credit note for either belong to it
  if ([invoice.id, invoice.deposit_applied_to, invoice.credit_for_invoice_id, invoice.credited_deposit_applied_to].some((id) => id && sales.has(id))) return { amount: 0 };
  const after = { paid: round(before.paid + paid), discount: round(before.discount + Number(payment.cash_discount || 0)) };
  if (!saysVat(invoice)) {
    const factor = (invoice.invoice_type === 'credit' ? -1 : 1) * Number(invoice.exchange_rate);
    return { amount: round(atRate(after.paid, factor) - atRate(before.paid, factor)), unassigned: true };
  }
  if (invoice.tax_mode === 'reverse_charge' && isAbroad({ country: invoice.client_country, vat_number: invoice.client_vat_number })) return { amount: 0 };
  // An exempt supply counts with everything the client pays, as in the cash basis report
  const exempt = invoice.tax_mode === 'small_business' || isSmallBusiness(company, decisiveDate(invoice));
  const parts = paymentParts(invoice, items, before, after).filter((p) => p.rate !== FEE);
  return { amount: round(parts.reduce((s, p) => s + p.net + (exempt ? p.tax : 0), 0)) };
}

/**
 * Turnover of one year and the payment that exceeded its limit. The limit stays exceeded even if money is paid back later.
 * @param {any[]} counted  payments with `counted`, in the order of the payment date
 */
function yearTurnover(counted, year, limit) {
  const result = { year, limit, total: 0, unassigned: 0, crossed: /** @type {null | { date: string, number: string, invoice_id: number | null }} */ (null) };
  for (const p of counted) {
    if (Number(p.date.slice(0, 4)) !== year) continue;
    result.total = round(result.total + p.counted.amount);
    if (p.counted.unassigned) result.unassigned = round(result.unassigned + p.counted.amount);
    if (!result.crossed && result.total > limit) result.crossed = { date: p.date, number: p.number || '', invoice_id: p.invoice ? p.invoice.id : null };
  }
  return result;
}

/**
 * Both years and what the user should know about them.
 *
 * `notes`, most urgent first:
 * - `previous_crossed`: the limit for the current year was already exceeded in the previous one, nothing has been exempt since
 * - `previous_over`: more than 25,000 in the previous year, the exemption ended with it
 * - `crossed`: the limit for the current year is exceeded, the exemption ended with that payment
 * - `near`: at least 80 % of that limit
 * - `next_year`: more than 25,000, the exemption ends with this year; `next_year_near`: at least 80 % of that
 *
 * @param {any} company
 * @param {string} today
 * @param {any[]} payments  from `loadPayments()`, from the start of the previous year
 * @param {Set<number>} [sales]  invoices for sold assets
 */
function buildTurnover(company, today, payments, sales) {
  const year = Number(today.slice(0, 4));
  const started = company.business_start ? Number(String(company.business_start).slice(0, 4)) : null;
  const paidBefore = new Map();
  const counted = [];
  const skipped = { [year - 1]: 0, [year]: 0 };
  for (const p of payments) {
    const id = p.invoice && p.invoice.id;
    const before = paidBefore.get(id) ?? { paid: round((p.invoice && p.invoice.legacy_paid) || 0), discount: 0 };
    if (id) paidBefore.set(id, { paid: round(before.paid + Number(p.amount)), discount: round(before.discount + Number(p.cash_discount || 0)) });
    if (p.date > today || Number(p.date.slice(0, 4)) < year - 1) continue;
    if (p.invoice && rateMissing(company.currency, p.invoice.currency, p.invoice.exchange_rate)) skipped[p.date.slice(0, 4)]++;
    else counted.push({ ...p, counted: countedAmount(company, p, before, sales) });
  }
  const limitOf = (y) => (started !== null && started >= y ? LIMIT_PREVIOUS : LIMIT_CURRENT);
  const current = { ...yearTurnover(counted, year, limitOf(year)), skipped: skipped[year] };
  const previous = { ...yearTurnover(counted, year - 1, limitOf(year - 1)), skipped: skipped[year - 1] };

  const notes = [];
  // In the year of the start only that year counts
  const hadPrevious = started === null || started < year;
  if (hadPrevious && previous.crossed && isSmallBusiness(company, previous.crossed.date)) notes.push('previous_crossed');
  else if (hadPrevious && previous.total > LIMIT_PREVIOUS) notes.push('previous_over');
  else if (current.crossed) notes.push('crossed');
  else {
    if (current.total >= NEAR * current.limit) notes.push('near');
    // Whoever has already entered the end of the exemption knows about next year
    const ends = company.small_business_until && String(company.small_business_until).slice(0, 10) <= `${year}-12-31`;
    if (current.limit !== LIMIT_PREVIOUS && !ends) {
      if (current.total > LIMIT_PREVIOUS) notes.push('next_year');
      else if (current.total >= NEAR * LIMIT_PREVIOUS) notes.push('next_year_near');
    }
  }
  const switched = String(company.small_business_from || '').slice(0, 4) === String(year);
  return { current, previous, switched_this_year: switched, start_known: started !== null, notes };
}

/** The turnover for the dashboard; null if there is nothing to watch: no exemption today, switched off, or accounts not in euros. */
async function turnoverWatch(company, today = businessToday()) {
  if (!company.small_business_watch || !isSmallBusiness(company, today) || isForeign(company.currency, 'EUR')) return null;
  const payments = await loadPayments(company.id, `${Number(today.slice(0, 4)) - 1}-01-01`, today);
  // Only invoices for nothing but assets: with more items than assets sold, nobody knows the share of the assets, so everything counts
  const sales = company.asset_register
    ? await db.all(
      `SELECT a.disposal_invoice_id AS id FROM assets a WHERE a.company_id=? AND a.disposal_invoice_id IS NOT NULL
       GROUP BY a.disposal_invoice_id
       HAVING COUNT(*) >= (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id=a.disposal_invoice_id AND ii.line_total > 0
         AND ii.deposit_invoice_id IS NULL AND NOT (ii.discount_exempt AND ii.tax_rate = 0))`,
      company.id
    )
    : [];
  return buildTurnover(company, today, payments, new Set(sales.map((s) => s.id)));
}

module.exports = { LIMIT_PREVIOUS, LIMIT_CURRENT, NEAR, buildTurnover, turnoverWatch };
