'use strict';

/**
 * How invoices, credit notes and pro forma invoices count in sums, as SQL fragments for `invoices i`.
 *
 * Credit notes are stored with positive amounts and count negative. Drafts, cancelled and pro forma invoices are neither
 * revenue nor open. Sums over several documents are in the company currency (amount × exchange rate of the document).
 */
const INV_SIGN = "(CASE WHEN i.invoice_type='credit' THEN -1 ELSE 1 END)";
/** Amount column in the company currency, credit notes negative. */
const invMoney = (col) => `(${INV_SIGN} * i.${col} * i.exchange_rate)`;
const NOT_PROFORMA = "COALESCE(i.invoice_type,'invoice') <> 'proforma'";
/** Documents that count as revenue. */
const ISSUED = `i.status NOT IN ('draft','cancelled') AND ${NOT_PROFORMA}`;

/**
 * Open items of a company as common table expressions (one parameter: company ID).
 *
 * - `open_docs`: one row per document with `amount` (credit notes negative) in the company currency.
 * - `open_items`: the same amounts by due date. A credit note settles its invoice first, on the due date of that invoice,
 *   so that both cancel out in the same age bracket. What is left is owed to the client: it has no due date and is never
 *   overdue, otherwise it would hide what other clients owe.
 */
const OPEN_ITEMS = `
  open_docs AS (
    SELECT i.id, i.credit_for_invoice_id, i.due_date, COALESCE(i.due_date, i.invoice_date) AS age_from,
           ${INV_SIGN} * i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1) AS amount
    FROM invoices i WHERE i.company_id=? AND ${ISSUED} AND i.status <> 'paid' AND i.balance <> 0
  ),
  open_items AS (
    SELECT id, due_date, age_from, amount FROM open_docs WHERE amount > 0
    UNION ALL
    SELECT c.id, o.due_date, o.age_from, -LEAST(-c.amount, o.amount)
    FROM open_docs c JOIN open_docs o ON o.id = c.credit_for_invoice_id AND o.amount > 0
    WHERE c.amount < 0
    UNION ALL
    SELECT c.id, NULL, NULL, c.amount + COALESCE(o.amount, 0)
    FROM open_docs c LEFT JOIN open_docs o ON o.id = c.credit_for_invoice_id AND o.amount > 0
    WHERE c.amount < 0 AND c.amount + COALESCE(o.amount, 0) < 0
  )`;

module.exports = { INV_SIGN, invMoney, NOT_PROFORMA, ISSUED, OPEN_ITEMS };
