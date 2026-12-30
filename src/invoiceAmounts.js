'use strict';

const { INVOICE_NO_RATE } = require('./companyCurrency');

/**
 * How invoices, credit notes and pro forma invoices count in sums, as SQL fragments for `invoices i`.
 *
 * Credit notes are stored with positive amounts and count negative. Drafts, cancelled and pro forma invoices are neither
 * revenue nor open. Sums over several documents are in the company currency (amount × exchange rate of the document). Documents in
 * another currency without a rate count in no sum; whoever sums up names them with `withoutRate()` (`src/companyCurrency.js`).
 */
const INV_SIGN = "(CASE WHEN i.invoice_type='credit' THEN -1 ELSE 1 END)";
/** Amount column in the company currency in whole cents, credit notes negative; NULL without an exchange rate, so that `SUM` leaves it out. */
const invMoney = (col) => `(CASE WHEN ${INVOICE_NO_RATE} THEN NULL ELSE ${INV_SIGN} * ROUND(i.${col} * i.exchange_rate, 2) END)`;
const NOT_PROFORMA = "COALESCE(i.invoice_type,'invoice') <> 'proforma'";
/** Documents that count as revenue. */
const ISSUED = `i.status NOT IN ('draft','cancelled') AND ${NOT_PROFORMA}`;
/**
 * Without invoices taken over from another program (ADR-0018). They are open items like any other, but their revenue and VAT
 * were recorded there: every report on revenue or tax needs this condition next to `ISSUED`.
 */
const NOT_LEGACY = 'NOT i.is_legacy';
/**
 * Columns `total`, `balance` and `paid` over documents that are neither drafts nor cancelled. Money received on a pro forma
 * invoice is received, but its total is not a claim.
 */
const SUMS = `COALESCE(SUM(${invMoney('total')}) FILTER (WHERE ${NOT_PROFORMA}),0) AS total,
  COALESCE(SUM(${invMoney('balance')}) FILTER (WHERE ${NOT_PROFORMA}),0) AS balance,
  COALESCE(SUM(${invMoney('amount_paid')}),0) AS paid`;

/** Money received from a client without an invoice, not part of `SUMS` (parameters: client ID, company ID). */
const UNASSIGNED = 'SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE client_id=? AND company_id=? AND invoice_id IS NULL';

/**
 * What `SUMS` leaves out for one client: the same sums over the documents without an exchange rate, one row per currency in that currency
 * (parameters: client ID, company ID).
 */
const WITHOUT_RATE = `
  SELECT upper(i.currency) AS currency, COALESCE(SUM(${INV_SIGN} * i.total) FILTER (WHERE ${NOT_PROFORMA}),0) AS total,
         COALESCE(SUM(${INV_SIGN} * i.balance) FILTER (WHERE ${NOT_PROFORMA}),0) AS open, COALESCE(SUM(${INV_SIGN} * i.amount_paid),0) AS paid
  FROM invoices i WHERE i.client_id=? AND i.company_id=? AND i.status NOT IN ('draft','cancelled') AND ${INVOICE_NO_RATE} GROUP BY 1 ORDER BY 1`;

/**
 * Money received with the payment `p` in the company currency, negative when a credit note was paid out; NULL without an exchange rate.
 * In another currency it is the difference between everything paid after and before it, as in the cash basis report
 * (`incomeEntries()`): converted one by one, the parts would be a few cents off the converted invoice.
 */
const RECEIPT = `(CASE WHEN COALESCE(i.exchange_rate, 1) = 1 THEN CASE WHEN ${INVOICE_NO_RATE} THEN NULL ELSE ${INV_SIGN} * p.amount END
  ELSE (SELECT ${INV_SIGN} * (ROUND((i.legacy_paid + b.paid + p.amount) * i.exchange_rate, 2) - ROUND((i.legacy_paid + b.paid) * i.exchange_rate, 2))
        FROM (SELECT COALESCE(SUM(x.amount), 0) AS paid FROM payments x
              WHERE x.invoice_id = p.invoice_id AND x.company_id = p.company_id AND (x.payment_date, x.id) < (p.payment_date, p.id)) b) END)`;

/**
 * Money received per month of the payment date (one parameter: company ID; append further conditions with AND). `m` is the
 * month (YYYY-MM), `v` the amount in the company currency at the rate of the invoice, without invoices whose rate is missing. Every part payment counts in its own month;
 * a paid out credit note counts negative. Cash discounts are not money received. Payments on cancelled invoices count, because the
 * money is there (earlier versions could cancel a paid invoice, and an online payment can arrive afterwards). Those without an invoice
 * count as received in the company currency, as in the cash basis report (`src/cashBasis.js`): their sign and rate
 * are unknown, so refunds and foreign amounts stay on their document (`assertMovable()`, `src/routes/payments.js`). What was paid on a
 * legacy invoice before the take-over is no payment and does not count. `invoices.paid_at` is no basis for this: it is the moment when
 * the last payment was recorded.
 */
const receiptsByMonth = (where = '') => `
  SELECT to_char(p.payment_date,'YYYY-MM') AS m, COALESCE(SUM(${RECEIPT}),0) AS v
  FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
  WHERE p.company_id=? AND ${INVOICE_NO_RATE} IS NOT TRUE ${where} GROUP BY 1`;

/**
 * Open items: what is left to pay. A paid document counts only when more was paid than its total, because an earlier version let the
 * user reduce it afterwards (`assertCoversPayments()`): the client gets the difference back. The page of the client, the account statement and sales by client count that too.
 */
const OPEN = `${ISSUED} AND (i.status <> 'paid' OR i.balance < 0) AND i.balance <> 0`;

/**
 * Open items of a company as common table expressions (one parameter: company ID).
 *
 * - `open_docs`: one row per document (without those whose exchange rate is missing) with `amount` (credit notes negative) in the company currency.
 * - `allocated`: the same rows with `settled`, the part that cancels out with the invoice of the credit note
 *   (`settles_id`). Several credit notes for one invoice share its open amount.
 * - `open_items`: the amounts by due date. The settled part has the due date of the invoice, so that both cancel out in
 *   the same age bracket. A last cent between an invoice and its credit notes is rounding (see PAYABLE; `cent`, converted and rounded again in another currency) and is taken out,
 *   on whichever side it is. What is owed to a client has no due date and is never overdue, otherwise it would hide what
 *   other clients owe.
 */
const OPEN_ITEMS = `
  open_docs AS (
    SELECT i.id, i.credit_for_invoice_id, i.due_date, COALESCE(i.due_date, i.invoice_date) AS age_from,
           ${invMoney('balance')} AS amount,
           CASE WHEN i.exchange_rate = 1 THEN 0.01 ELSE 0.01 * i.exchange_rate + 0.01 END AS cent
    FROM invoices i WHERE i.company_id=? AND ${OPEN} AND NOT ${INVOICE_NO_RATE}
  ),
  allocated AS (
    SELECT d.id, d.amount, d.cent, o.id AS settles_id, o.amount AS settles_amount, o.cent AS settles_cent,
           CASE WHEN d.amount > 0 THEN d.due_date END AS due_date, CASE WHEN d.amount > 0 THEN d.age_from END AS age_from,
           CASE WHEN o.amount > 0 THEN o.due_date END AS settles_due, CASE WHEN o.amount > 0 THEN o.age_from END AS settles_from,
           SIGN(d.amount) * LEAST(ABS(d.amount), GREATEST(0, COALESCE(ABS(o.amount), 0) - COALESCE(SUM(ABS(d.amount)) OVER (
             PARTITION BY o.id ORDER BY d.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))) AS settled
    FROM open_docs d LEFT JOIN open_docs o ON o.id = d.credit_for_invoice_id AND SIGN(o.amount) = -SIGN(d.amount)
  ),
  open_items AS (
    SELECT id, settles_due AS due_date, settles_from AS age_from, settled AS amount FROM allocated WHERE settled <> 0
    UNION ALL
    SELECT id, due_date, age_from, amount - settled FROM allocated WHERE amount <> settled AND (settled = 0 OR ABS(amount - settled) > cent)
    UNION ALL
    SELECT settles_id, settles_due, settles_from, -(settles_amount + SUM(settled)) FROM allocated WHERE settled <> 0
    GROUP BY settles_id, settles_due, settles_from, settles_amount, settles_cent
    HAVING ABS(settles_amount + SUM(settled)) BETWEEN 0.000001 AND settles_cent
  )`;

/**
 * What the client still has to pay for the document `i`, in its own currency: the open amount less the open amount of its
 * issued credit notes. Nothing is payable on credit notes, pro forma invoices, drafts, cancelled and paid invoices. Reminders,
 * dunning letters and online payments ask for this amount; `balance` stays the stored amount. A credit note that was paid out
 * has no open amount and settles nothing. The exchange rates only matter when the two currencies differ.
 * A credit note over the whole invoice also covers dunning fees (`cash_discount_exempt`) added to the invoice after it. The
 * total of a legacy invoice comes from another program, which may have rounded the VAT differently by a few cents. An invoice up to
 * version 0.13.1 with several tax rates can be a cent higher than its credit note.
 */
const PAYABLE = `(CASE WHEN i.status NOT IN ('draft','cancelled','paid') AND COALESCE(i.invoice_type,'invoice') = 'invoice' THEN
  COALESCE((
    SELECT CASE WHEN n.credited >= i.total - i.cash_discount_exempt - (CASE WHEN i.is_legacy THEN 0.1 ELSE 0.01 END) THEN 0 ELSE GREATEST(0, i.balance - n.credited) END
    FROM (
      SELECT ROUND(SUM(cn.balance * CASE WHEN cn.currency = i.currency THEN 1
        ELSE COALESCE(NULLIF(cn.exchange_rate, 0), 1) / COALESCE(NULLIF(i.exchange_rate, 0), 1) END), 2) AS credited
      FROM invoices cn
      WHERE cn.company_id = i.company_id AND cn.credit_for_invoice_id = i.id AND cn.invoice_type = 'credit'
        AND cn.status NOT IN ('draft','cancelled','paid') AND cn.balance > 0
    ) n WHERE n.credited IS NOT NULL), i.balance)
  ELSE 0 END)`;

module.exports = { INV_SIGN, invMoney, NOT_PROFORMA, NOT_LEGACY, ISSUED, OPEN, SUMS, UNASSIGNED, WITHOUT_RATE, RECEIPT, receiptsByMonth, OPEN_ITEMS, PAYABLE };
