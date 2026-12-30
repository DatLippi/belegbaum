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
 * Without invoices taken over from another program (ADR-0018). They are open items like any other, but their revenue and VAT
 * were recorded there: every report on revenue or tax needs this condition next to `ISSUED`.
 */
const NOT_LEGACY = 'NOT i.is_legacy';
/** Money received in Belegbaum: without what had been paid on a legacy invoice before. */
const RECEIVED = `(${INV_SIGN} * (i.amount_paid - i.legacy_paid) * i.exchange_rate)`;
/**
 * Columns `total`, `balance` and `paid` over documents that are neither drafts nor cancelled. Money received on a pro forma
 * invoice is received, but its total is not a claim.
 */
const SUMS = `COALESCE(SUM(${invMoney('total')}) FILTER (WHERE ${NOT_PROFORMA}),0) AS total,
  COALESCE(SUM(${invMoney('balance')}) FILTER (WHERE ${NOT_PROFORMA}),0) AS balance,
  COALESCE(SUM(${invMoney('amount_paid')}),0) AS paid`;

/**
 * Open items of a company as common table expressions (one parameter: company ID).
 *
 * - `open_docs`: one row per document with `amount` (credit notes negative) in the company currency.
 * - `allocated`: the same rows with `settled`, the part that cancels out with the invoice of the credit note
 *   (`settles_id`). Several credit notes for one invoice share its open amount.
 * - `open_items`: the amounts by due date. The settled part has the due date of the invoice, so that both cancel out in
 *   the same age bracket. What is owed to a client has no due date and is never overdue, otherwise it would hide what other
 *   clients owe.
 */
const OPEN_ITEMS = `
  open_docs AS (
    SELECT i.id, i.credit_for_invoice_id, i.due_date, COALESCE(i.due_date, i.invoice_date) AS age_from,
           ${INV_SIGN} * i.balance * COALESCE(NULLIF(i.exchange_rate, 0), 1) AS amount
    FROM invoices i WHERE i.company_id=? AND ${ISSUED} AND i.status <> 'paid' AND i.balance <> 0
  ),
  allocated AS (
    SELECT d.id, d.amount, o.id AS settles_id,
           CASE WHEN d.amount > 0 THEN d.due_date END AS due_date, CASE WHEN d.amount > 0 THEN d.age_from END AS age_from,
           CASE WHEN o.amount > 0 THEN o.due_date END AS settles_due, CASE WHEN o.amount > 0 THEN o.age_from END AS settles_from,
           SIGN(d.amount) * LEAST(ABS(d.amount), GREATEST(0, COALESCE(ABS(o.amount), 0) - COALESCE(SUM(ABS(d.amount)) OVER (
             PARTITION BY o.id ORDER BY d.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))) AS settled
    FROM open_docs d LEFT JOIN open_docs o ON o.id = d.credit_for_invoice_id AND SIGN(o.amount) = -SIGN(d.amount)
  ),
  open_items AS (
    SELECT id, settles_due AS due_date, settles_from AS age_from, settled AS amount FROM allocated WHERE settled <> 0
    UNION ALL
    SELECT id, due_date, age_from, amount - settled FROM allocated WHERE amount <> settled
  )`;

/**
 * What the client still has to pay for the document `i`, in its own currency: the open amount less the open amount of its
 * issued credit notes. Nothing is payable on credit notes, pro forma invoices, drafts, cancelled and paid invoices. Reminders,
 * dunning letters and online payments ask for this amount; `balance` stays the stored amount. A credit note that was paid out
 * has no open amount and settles nothing. The exchange rates only matter when the two currencies differ.
 * A credit note over the whole invoice also covers dunning fees (`cash_discount_exempt`) added to the invoice after it. The
 * total of a legacy invoice comes from another program, which may have rounded the VAT differently by a few cents.
 */
const PAYABLE = `(CASE WHEN i.status NOT IN ('draft','cancelled','paid') AND COALESCE(i.invoice_type,'invoice') = 'invoice' THEN
  COALESCE((
    SELECT CASE WHEN n.credited >= i.total - i.cash_discount_exempt - (CASE WHEN i.is_legacy THEN 0.1 ELSE 0 END) THEN 0 ELSE GREATEST(0, i.balance - n.credited) END
    FROM (
      SELECT ROUND(SUM(cn.balance * CASE WHEN cn.currency = i.currency THEN 1
        ELSE COALESCE(NULLIF(cn.exchange_rate, 0), 1) / COALESCE(NULLIF(i.exchange_rate, 0), 1) END), 2) AS credited
      FROM invoices cn
      WHERE cn.company_id = i.company_id AND cn.credit_for_invoice_id = i.id AND cn.invoice_type = 'credit'
        AND cn.status NOT IN ('draft','cancelled','paid') AND cn.balance > 0
    ) n WHERE n.credited IS NOT NULL), i.balance)
  ELSE 0 END)`;

module.exports = { INV_SIGN, invMoney, NOT_PROFORMA, NOT_LEGACY, RECEIVED, ISSUED, SUMS, OPEN_ITEMS, PAYABLE };
