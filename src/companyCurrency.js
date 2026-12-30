'use strict';

/**
 * Amounts in the company currency, the only ones that can be added up.
 *
 * An invoice has an exchange rate. The API stores 1 when none was given, so 1 on a document in another currency means that the rate
 * is missing. An expense has the amount that the bank charged (`base_amount`), NULL while nobody has entered it. A document without
 * its rate or amount counts in no report, and every report names it in `skipped` (`withoutRate()`): taken 1:1 it would show a wrong
 * profit.
 */
const db = require('./db');
const { round } = require('./utils');
const { httpError } = require('./errorHandler');

const code = (value) => String(value || '').trim().toUpperCase();

/** Another currency than that of the company? Documents without a currency are in the company currency. */
const isForeign = (companyCurrency, currency) => !!code(currency) && code(currency) !== (code(companyCurrency) || 'EUR');

/** Invoice whose exchange rate is missing. */
const rateMissing = (companyCurrency, currency, rate) => isForeign(companyCurrency, currency) && Number(rate) === 1;

/** The expense with `amount` and `tax_amount` in the company currency, null while the converted amount is missing. */
function converted(expense, companyCurrency) {
  if (!isForeign(companyCurrency, expense.currency)) return expense;
  if (expense.base_amount === null || expense.base_amount === undefined) return null;
  const amount = Number(expense.amount);
  const base = Number(expense.base_amount);
  return { ...expense, amount: base, tax_amount: amount ? round((Number(expense.tax_amount || 0) * base) / amount) : 0 };
}

/**
 * An amount at the exchange rate of its document, in whole cents. Halves are rounded away from zero, exactly as `ROUND(amount * rate, 2)`
 * does in PostgreSQL, so that all reports show the same cent and an invoice and its credit note cancel out.
 */
function atRate(amount, rate) {
  const value = Math.round(Number(amount) * 100) * Math.round(Number(rate) * 1e6);
  return (Math.sign(value) * Math.round(Math.abs(value) / 1e6)) / 100 + 0;
}

/* --- The same as SQL, for `invoices i` and `expenses e` --- */

/** The list of companies does not depend on the row, so PostgreSQL reads it once per query. */
const foreignSql = (alias) =>
  `(COALESCE(${alias}.currency,'') <> '' AND (${alias}.company_id, upper(${alias}.currency)) NOT IN (SELECT co.id, upper(COALESCE(NULLIF(co.currency,''),'EUR')) FROM companies co))`;
/** Invoice without its exchange rate; NULL for a payment without an invoice. */
const INVOICE_NO_RATE = `(i.exchange_rate = 1 AND ${foreignSql('i')})`;
const EXPENSE_FOREIGN = foreignSql('e');
const EXPENSE_NO_RATE = `(e.base_amount IS NULL AND ${EXPENSE_FOREIGN})`;
/** Amount and tax of an expense, NULL while the converted amount is missing: `SUM` leaves it out. */
const EXPENSE_AMOUNT = `(CASE WHEN ${EXPENSE_FOREIGN} THEN e.base_amount ELSE e.amount END)`;
const EXPENSE_TAX = `(CASE WHEN ${EXPENSE_FOREIGN} THEN ROUND(e.tax_amount * e.base_amount / NULLIF(e.amount, 0), 2) ELSE e.tax_amount END)`;

/** @typedef {{ where: string, params?: any[] }} Condition */

/**
 * Documents that a report leaves out because their rate or converted amount is missing, in the form of `skipped` in the other reports.
 * Each key is a further condition (`where`, fixed text) with its parameters: `invoices` on `i`, `payments` on `p` (and `i`), `expenses` on `e`.
 * `invoice_id` leads from a payment to the invoice that needs the rate.
 * @param {number} companyId
 * @param {{ invoices?: Condition, payments?: Condition, expenses?: Condition }} which
 */
async function withoutRate(companyId, { invoices, payments, expenses }) {
  const parts = [];
  const params = [];
  const add = (sql, condition) => { parts.push(sql); params.push(companyId, ...(condition.params || [])); };
  if (invoices) {
    add(`SELECT CASE WHEN i.invoice_type='credit' THEN 'credit' ELSE 'invoice' END AS type, i.id, i.number, i.id AS invoice_id, i.invoice_date AS date
         FROM invoices i WHERE i.company_id=? AND ${INVOICE_NO_RATE} AND ${invoices.where}`, invoices);
  }
  if (payments) {
    add(`SELECT 'payment' AS type, p.id, i.number, i.id AS invoice_id, p.payment_date AS date
         FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id WHERE p.company_id=? AND ${INVOICE_NO_RATE} AND ${payments.where}`, payments);
  }
  if (expenses) {
    add(`SELECT 'expense' AS type, e.id, COALESCE(NULLIF(e.document_number,''), NULLIF(e.vendor,''), e.id::text) AS number, NULL::int AS invoice_id, e.expense_date AS date
         FROM expenses e WHERE e.company_id=? AND ${EXPENSE_NO_RATE} AND ${expenses.where}`, expenses);
  }
  if (!parts.length) return [];
  const rows = await db.all(`SELECT type, id, number, invoice_id FROM (${parts.join(' UNION ALL ')}) s ORDER BY date, type, id`, params);
  return rows.map(({ invoice_id, ...r }) => ({ ...r, ...(invoice_id ? { invoice_id } : {}), reason: 'currency' }));
}

/**
 * `base_amount` for an expense from a request: null for the company currency, where `amount` is already right.
 * @param {string} companyCurrency
 * @param {{ amount: any, currency?: string | null }} expense amount and currency as they will be stored
 */
function readBaseAmount(companyCurrency, expense, value) {
  if (value === undefined || value === null || value === '' || !isForeign(companyCurrency, expense.currency)) return null;
  const n = typeof value === 'number' || typeof value === 'string' ? round(Number(value)) : NaN;
  if (!Number.isFinite(Number(value)) || !n || Math.abs(n) >= 1e12) throw httpError(400, 'Please enter the converted amount as a number other than 0.');
  if (Math.sign(n) !== Math.sign(Number(expense.amount))) throw httpError(400, 'The converted amount needs the same sign as the amount.');
  return n;
}

module.exports = {
  isForeign, rateMissing, atRate, converted, withoutRate, readBaseAmount,
  INVOICE_NO_RATE, EXPENSE_NO_RATE, EXPENSE_AMOUNT, EXPENSE_TAX,
};
