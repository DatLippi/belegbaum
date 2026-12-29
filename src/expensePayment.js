'use strict';

/**
 * Categories of an expense and when it was paid (migration 0052): `payment_date` set = paid, `payment_open` = not paid
 * yet, neither = nobody said; the document date then counts as the payment date.
 */
const { isIsoDate } = require('./utils');
const { METHODS } = require('./payments');

/** VAT paid to the tax office (negative: refunded). Not an ordinary expense: it has its own lines in the Anlage EÜR. */
const VAT_PAYMENT = 'Umsatzsteuer ans Finanzamt';

/** Stored values; the interface translates them (public/js/views/expenses.js has the same list). */
const CATEGORIES = [
  'Bürobedarf', 'Reisekosten', 'Bewirtung', 'Fahrzeugkosten', 'Telefon/Internet',
  'Software/Abos', 'Weiterbildung', 'Miete', 'Material', 'Fremdleistungen', 'Werbung',
  'Versicherungen/Beiträge', 'Steuer- und Rechtsberatung', VAT_PAYMENT, 'Sonstiges',
];

/**
 * Columns for `payment_date` from a request: a date = paid, null or '' = not paid yet, undefined = not stated (null).
 * @param {any} value
 */
function paymentColumns(value) {
  if (value === undefined) return null;
  if (value === null || value === '') return { payment_date: null, payment_open: true };
  if (!isIsoDate(value)) throw Object.assign(new Error('Invalid payment date (format: YYYY-MM-DD).'), { status: 400 });
  return { payment_date: value, payment_open: false };
}

/** How the expense was paid, '' = not stated. */
function paymentMethod(value) {
  const method = value || '';
  if (method && !METHODS.includes(method)) throw Object.assign(new Error('Unknown payment method'), { status: 400 });
  return method;
}

/** The day on which the expense counts as paid, null = not paid yet. */
const paidOn = (e) => (e.payment_date ? String(e.payment_date).slice(0, 10) : e.payment_open ? null : String(e.expense_date).slice(0, 10));

module.exports = { CATEGORIES, VAT_PAYMENT, paymentColumns, paymentMethod, paidOn };
