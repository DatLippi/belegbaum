'use strict';

/**
 * After an update: which figures of the past look different today, or are still wrong, because an earlier version had an error?
 *
 * Read-only. Every check describes one error that was fixed, finds the documents it touched and names the reports whose figures changed.
 * Nothing is recalculated; what to do is up to the user (texts: `public/js/i18n/locales/updateReview.js`, list with the errors that leave no
 * trace: `docs/nach-dem-update.md`).
 *
 * `fixed` is the version with the correction. The first migration that came with it (LIMITS) says when this installation got it, and only
 * documents from before that moment are looked at. An installation that started with a newer version therefore sees nothing.
 *
 * A new correction that changes figures of the past needs a check here, a case in `test/fixtures/old-versions` and a line in the document.
 */
const db = require('./db');
const { round, calculateTotals, lineTotal, isDiscountExempt, BUSINESS_TZ } = require('./utils');
const { ISSUED, NOT_LEGACY, NOT_PROFORMA } = require('./invoiceAmounts');
const { INVOICE_NO_RATE, EXPENSE_NO_RATE } = require('./companyCurrency');
const { misbooked } = require('./cashBook');
const { revenueKey } = require('./revenueKey');
const { creditsDeductedEarly } = require('./vatReturn');

/** First migration that only the version with the correction (or a later one) has. */
const LIMITS = {
  '0.10.0': '0050_small_business',
  '0.11.0': '0052_expense_payment_date',
  '0.12.0': '0062_credit_note_index',
  '0.13.0': '0063_legacy_invoices',
  '0.13.1': '0064_recurring_anchor_day',
  '0.14.0': '0066_update_review',
  '0.15.0': '0067_mail_failures',
  '0.16.0': '0068_stock_bookings',
  '0.18.0': '0070_turnover_watch',
  '0.19.0': '0071_unit_price_decimals',
};

/** Documents named per check; `count` is the full number. */
const MAX_DOCS = 500;

/** A dunning fee; until version 0.10.0 the document discount applied to it, so the line is not marked as exempt. */
const FEE_TEXT = "'^(Mahngebühr|Dunning fee) \\('";
const FEE = `(ii.deposit_invoice_id IS NULL AND ii.tax_rate=0 AND ii.line_total > 0 AND (ii.discount_exempt OR ii.description ~ ${FEE_TEXT}))`;
const HAS_FEE = `EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id=i.id AND ${FEE})`;
const PAID = 'EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.company_id=i.company_id AND p.created_at < ?::timestamp)';
/** Issued credit note `cn` for the invoice `i`. */
const CREDIT_OF = "cn.company_id=i.company_id AND cn.credit_for_invoice_id=i.id AND cn.invoice_type='credit' AND cn.status NOT IN ('draft','cancelled')";

/** @typedef {{ company: any, before: string }} Context `before`: when the installation got the correction */
/** @typedef {{ type: string, id: number, number: string, date: string | null, name?: string }} Doc */

const INVOICE = "'invoice' AS type, i.id, i.number, i.invoice_date AS date";
const PAYMENT = "'payment' AS type, p.id, p.number, p.payment_date AS date, i.id AS invoice_id, i.number AS invoice_number";
const BANK = "'bank' AS type, b.id, COALESCE(NULLIF(b.counterparty,''), NULLIF(b.reference,''), b.id::text) AS number, b.booking_date AS date, b.amount";

/** Invoices `i` of the company from before the correction that meet the condition. */
const invoices = (where, from = '') => ({ company, before }) =>
  db.all(`SELECT ${INVOICE} FROM invoices i ${from} WHERE i.company_id=? AND i.created_at < ?::timestamp AND ${where} ORDER BY i.invoice_date, i.id`, company.id, before);

/** Payments `p` of the company from before the correction that meet the condition, with their invoice `i`. */
const payments = (where) => ({ company, before }) =>
  db.all(
    `SELECT ${PAYMENT} FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
     WHERE p.company_id=? AND p.created_at < ?::timestamp AND ${where} ORDER BY p.payment_date, p.id`,
    company.id, before
  );

/** Position of the first row from `time` on, or after it with `past`; the rows are sorted by `created_at`, a text like `2026-12-30 12:00:00.123`. */
function firstAfter(rows, time, past = false) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].created_at < time || (past && rows[mid].created_at === time)) low = mid + 1;
    else high = mid;
  }
  return low;
}

const ids = (rows) => new Set(rows.map((r) => r.id));

/* --- 0.12.0: bank statements --- */

/** What the CSV import up to version 0.11.0 made of an amount: `1,234.56` became 1.23. */
function oldAmount(text) {
  let s = text;
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  return round(parseFloat(s) || 0);
}

/** The amount `1,234.56` in the row of the file, if it was stored as 1.23; otherwise null. */
function misreadAmount(row) {
  for (const [text] of String(row.raw || '').matchAll(/\d{1,3}(?:,\d{3})+\.\d{1,2}(?!\d)/g)) {
    const right = Number(text.replace(/,/g, ''));
    if (round(Math.abs(row.amount)) === oldAmount(text) && right !== oldAmount(text)) return right;
  }
  return null;
}

/** The row of the file does not contain the stored date: the import put the date of its own day there. */
function inventedDate(row) {
  const [y, m, d] = String(row.booking_date).slice(0, 10).split('-');
  const short = (n) => `0?${Number(n)}`;
  const written = new RegExp(`${y}-${m}-${d}|(?<!\\d)${short(d)}[./]${short(m)}[./](?:${y}|${y.slice(2)})(?!\\d)`);
  return !!row.raw && !written.test(row.raw);
}

/** Transactions from a CSV file (only a CAMT file has an account), with the row as it was in the file. */
const csvTransactions = ({ company, before }) =>
  db.all(`SELECT ${BANK}, b.booking_date, b.raw FROM bank_transactions b
          WHERE b.company_id=? AND b.created_at < ?::timestamp AND b.status <> 'ignored' AND COALESCE(b.account,'')='' ORDER BY b.booking_date, b.id`, company.id, before);

const bankDoc = ({ type, id, number, date, amount }) => ({ type, id, number, date, amount });

/* --- 0.14.0: rounding --- */

/** VAT per rate as up to version 0.13.1: the discount spread over the lines, rounded only at the end. */
function oldTaxes(items, discountTotal) {
  const base = round(items.reduce((s, it) => s + (isDiscountExempt(it) ? 0 : Number(it.line_total)), 0));
  const factor = base > 0 ? (base - Math.min(discountTotal, base)) / base : 1;
  const taxes = new Map();
  for (const it of items) {
    const tax = Number(it.line_total) * (isDiscountExempt(it) ? 1 : factor) * (Number(it.tax_rate) / 100);
    taxes.set(Number(it.tax_rate), (taxes.get(Number(it.tax_rate)) || 0) + tax);
  }
  return taxes;
}

/** Documents with several tax rates whose total or VAT per rate is a cent off the amounts that apply today. */
async function roundedOnce({ company, before }) {
  const rows = await db.all(
    `SELECT ${INVOICE}, i.total, i.discount_total,
            (SELECT json_agg(json_build_object('line_total', ii.line_total, 'tax_rate', ii.tax_rate, 'deposit_invoice_id', ii.deposit_invoice_id,
                      'discount_exempt', ii.discount_exempt) ORDER BY ii.sort_order, ii.id) FROM invoice_items ii WHERE ii.invoice_id=i.id) AS items
     FROM invoices i WHERE i.company_id=? AND i.created_at < ?::timestamp AND ${ISSUED} AND ${NOT_LEGACY}
       AND (SELECT COUNT(DISTINCT ii.tax_rate) FROM invoice_items ii WHERE ii.invoice_id=i.id) > 1
     ORDER BY i.invoice_date, i.id`,
    company.id, before
  );
  return rows.filter((r) => {
    const now = calculateTotals(r.items.map((it) => ({ ...it, quantity: 1, unit_price: it.line_total })), r.discount_total, true);
    const old = oldTaxes(r.items, Number(r.discount_total));
    // More than a few cents is no rounding: another check names the reason
    const total = Math.abs(now.total - Number(r.total));
    return (total > 0.005 && total < 0.05) || now.tax_breakdown.some((g) => Math.abs(g.tax - round(old.get(g.rate))) > 0.005);
  }).map(({ type, id, number, date }) => ({ type, id, number, date }));
}

/* --- 0.19.0: unit prices with more than two decimals --- */

/** The item `s` was copied to `ii` and calculated again with the rounded price, so the same item has another amount there. */
const RECALCULATED = `ii.description=s.description AND ii.quantity=s.quantity AND ii.unit_price=s.unit_price AND ii.discount=s.discount
  AND ii.deposit_invoice_id IS NULL AND ii.line_total <> s.line_total`;

/**
 * Issued invoices whose unit price does not give the amount of the line, and credit notes and invoices, drafts too, that differ for this
 * reason from the invoice or quote they were made from.
 */
async function roundedPrice({ company, before }) {
  const rows = await db.all(
    `SELECT ${INVOICE}, x.copied, x.items FROM invoices i
     CROSS JOIN LATERAL (SELECT
       EXISTS (SELECT 1 FROM invoice_items ii JOIN invoice_items s ON ${RECALCULATED}
         JOIN invoices o ON o.id=s.invoice_id AND o.company_id=i.company_id WHERE ii.invoice_id=i.id AND o.id=i.credit_for_invoice_id)
       OR EXISTS (SELECT 1 FROM invoice_items ii JOIN quote_items s ON ${RECALCULATED}
         JOIN quotes q ON q.id=s.quote_id AND q.company_id=i.company_id WHERE ii.invoice_id=i.id AND q.converted_invoice_id=i.id) AS copied,
       (SELECT json_agg(json_build_object('quantity', ii.quantity, 'unit_price', ii.unit_price, 'discount', ii.discount, 'line_total', ii.line_total))
         FROM invoice_items ii WHERE ii.invoice_id=i.id AND ${ISSUED}
           AND ii.line_total <> ROUND(ii.quantity * ii.unit_price * (1 - ii.discount / 100), 2)) AS items) x
     WHERE i.company_id=? AND i.created_at < ?::timestamp AND i.status <> 'cancelled' AND ${NOT_LEGACY} AND (x.copied OR x.items IS NOT NULL)
     ORDER BY i.invoice_date, i.id`,
    company.id, before
  );
  // Half a cent is rounded differently in the database: only what the program itself calculates differently counts
  return rows.filter((r) => r.copied || r.items.some((it) => lineTotal(it) !== Number(it.line_total))).map(({ type, id, number, date }) => ({ type, id, number, date }));
}

/* --- The checks --- */

/**
 * - `modules`: read rights that are needed in addition to "reports"
 * - `reports`: whose figures changed or are wrong. `tax`: figures that may have gone to the tax office or a tax adviser
 * - `setting`: only for companies that have switched the function on
 * - `find`: the documents. `general`: the program cannot tell whether the user is affected, so the point has no documents
 * @type {{ id: string, fixed: keyof typeof LIMITS, modules: string[], reports: string[], tax?: boolean, setting?: string, general?: boolean, find: (c: Context) => Promise<any[]> }[]}
 */
const CHECKS = [
  {
    id: 'vat_discount', fixed: '0.10.0', modules: ['invoices'], reports: ['vat'], tax: true,
    find: invoices(`${ISSUED} AND i.discount_total <> 0`),
  },
  {
    id: 'datev_old', fixed: '0.10.0', modules: ['invoices', 'expenses'], reports: ['datev'], tax: true, general: true,
    find: ({ company, before }) => db.all(
      // Drafts too: the old file contained them
      `SELECT 1 AS found WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.company_id=? AND i.created_at < ?::timestamp)
         OR EXISTS (SELECT 1 FROM expenses e WHERE e.company_id=? AND e.created_at < ?::timestamp)`,
      company.id, before, company.id, before
    ),
  },
  {
    id: 'fee_discounted', fixed: '0.10.0', modules: ['invoices'], reports: ['invoice'],
    find: invoices(`i.discount_total <> 0 AND EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id=i.id AND NOT ii.discount_exempt
      AND ii.deposit_invoice_id IS NULL AND ii.tax_rate=0 AND ii.description ~ ${FEE_TEXT})`),
  },
  {
    id: 'deposit_tax_mode', fixed: '0.10.0', modules: ['invoices'], reports: ['invoice', 'vat'], tax: true,
    find: invoices(`${ISSUED} AND EXISTS (SELECT 1 FROM invoices d WHERE d.company_id=i.company_id AND d.deposit_applied_to=i.id
      AND COALESCE(d.tax_mode,'standard') <> COALESCE(i.tax_mode,'standard'))`),
  },
  {
    id: 'credit_tax_mode', fixed: '0.10.0', modules: ['invoices'], reports: ['invoice', 'vat'], tax: true,
    find: invoices(`${ISSUED} AND i.invoice_type='credit' AND EXISTS (SELECT 1 FROM invoices o WHERE o.company_id=i.company_id AND o.id=i.credit_for_invoice_id
      AND COALESCE(o.tax_mode,'standard') <> COALESCE(i.tax_mode,'standard'))`),
  },
  {
    id: 'payment_on_credit', fixed: '0.11.0', modules: ['invoices', 'payments'], reports: ['dashboard', 'profit_loss', 'cash_basis', 'open_items'], tax: true,
    find: payments("i.invoice_type='credit'"),
  },
  {
    id: 'credit_notes', fixed: '0.12.0', modules: ['invoices'], reports: ['dashboard', 'profit_loss', 'open_items', 'sales', 'client'],
    find: invoices(`${ISSUED} AND i.invoice_type='credit'`),
  },
  {
    id: 'dunned_despite_credit', fixed: '0.12.0', modules: ['invoices'], reports: ['dunning'],
    find: ({ company, before }) => db.all(
      `SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND EXISTS (SELECT 1 FROM invoice_reminders r JOIN invoices cn ON ${CREDIT_OF}
         WHERE r.invoice_id=i.id AND r.level > 0 AND r.status NOT IN ('failed','duplicate') AND r.sent_at < ?::timestamp AND cn.created_at < r.sent_at)
       ORDER BY i.invoice_date, i.id`,
      company.id, before
    ),
  },
  {
    id: 'not_sales', fixed: '0.12.0', modules: ['invoices'], reports: ['dashboard', 'open_items', 'sales', 'client'],
    find: invoices(`i.status <> 'cancelled' AND NOT (${ISSUED}) AND i.total <> 0`),
  },
  {
    id: 'foreign_client_sums', fixed: '0.12.0', modules: ['invoices'], reports: ['client'],
    find: invoices(`${ISSUED} AND i.exchange_rate <> 1`),
  },
  {
    id: 'currency_changed', fixed: '0.12.0', modules: ['invoices'], reports: ['dashboard', 'profit_loss', 'vat', 'vat_return', 'cash_basis', 'open_items', 'sales', 'datev'], tax: true,
    find: invoices(`i.status <> 'cancelled' AND i.exchange_rate <> 1 AND EXISTS (
      SELECT 1 FROM (SELECT v.content->>'currency' AS currency, (v.content->>'exchange_rate')::numeric AS rate,
                            LAG(v.content->>'currency') OVER w AS old_currency, LAG((v.content->>'exchange_rate')::numeric) OVER w AS old_rate
                     FROM archive_documents v WHERE v.company_id=i.company_id AND v.entity='invoice' AND v.entity_id=i.id WINDOW w AS (ORDER BY v.version)) x
      WHERE x.currency <> x.old_currency AND x.rate=x.old_rate AND x.rate=i.exchange_rate AND x.currency=i.currency)`),
  },
  {
    id: 'deposit_fee', fixed: '0.12.0', modules: ['invoices'], reports: ['invoice', 'vat'], tax: true,
    find: invoices(`${ISSUED} AND EXISTS (
      SELECT 1 FROM invoices d
      JOIN LATERAL (SELECT SUM(ii.line_total) AS sum FROM invoice_items ii WHERE ii.invoice_id=d.id AND ${FEE}) fee ON fee.sum > 0
      JOIN LATERAL (SELECT -SUM(ii.line_total) AS sum FROM invoice_items ii WHERE ii.invoice_id=i.id AND ii.deposit_invoice_id=d.id) deducted ON true
      WHERE d.company_id=i.company_id AND d.deposit_applied_to=i.id AND deducted.sum > d.subtotal - d.discount_total - fee.sum + 0.005)`),
  },
  {
    id: 'datev_fee_account', fixed: '0.12.0', modules: ['invoices'], reports: ['datev'], tax: true,
    find: ({ company, before }) => db.all(
      `SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND ${ISSUED} AND COALESCE(i.tax_mode,'standard') <> 'standard' AND ${HAS_FEE}
         AND EXISTS (SELECT 1 FROM invoice_reminders r WHERE r.invoice_id=i.id AND r.fee > 0 AND r.sent_at < ?::timestamp) ORDER BY i.invoice_date, i.id`,
      company.id, before
    ),
  },
  {
    // Two imports, not the same booking twice in one file: the log entry of the first import lies between the two rows
    id: 'bank_twice', fixed: '0.12.0', modules: ['payments'], reports: ['bank', 'dashboard', 'profit_loss', 'cash_basis'], tax: true,
    find: ({ company, before }) => db.all(
      `SELECT ${BANK} FROM (
         SELECT t.*, FIRST_VALUE(t.id) OVER w AS first_id, FIRST_VALUE(t.created_at) OVER w AS first_at FROM bank_transactions t
         WHERE t.company_id=? AND t.created_at < ?::timestamp AND t.status <> 'ignored'
         WINDOW w AS (PARTITION BY t.booking_date, t.amount, t.counterparty, t.reference ORDER BY t.id)) b
       WHERE b.id <> b.first_id AND EXISTS (SELECT 1 FROM activity_log l WHERE l.company_id=b.company_id AND l.entity='bank' AND l.action='imported'
         AND l.created_at BETWEEN b.first_at AND b.created_at)
       ORDER BY b.booking_date, b.id`,
      company.id, before
    ),
  },
  {
    id: 'bank_payment_deleted', fixed: '0.12.0', modules: ['payments'], reports: ['bank'],
    find: ({ company, before }) => db.all(
      `SELECT ${BANK} FROM bank_transactions b WHERE b.company_id=? AND b.created_at < ?::timestamp AND b.status='matched'
         AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id=b.matched_payment_id AND p.company_id=b.company_id) ORDER BY b.booking_date, b.id`,
      company.id, before
    ),
  },
  {
    // RE-1 found in RE-10, or only the name and the amount fitted and the client had another invoice with the same amount
    id: 'bank_wrong_invoice', fixed: '0.12.0', modules: ['invoices', 'payments'], reports: ['bank', 'open_items'],
    find: ({ company, before }) => db.all(
      `SELECT ${PAYMENT} FROM bank_transactions b JOIN payments p ON p.id=b.matched_payment_id AND p.company_id=b.company_id
       JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
       CROSS JOIN LATERAL (SELECT position(lower(i.number) IN lower(b.reference)) > 0 AS named,
         lower(b.reference) ~ (regexp_replace(lower(i.number), '([^[:alnum:]])', '\\\\\\1', 'g') || '([^0-9]|$)') AS exact) n
       WHERE b.company_id=? AND p.created_at < ?::timestamp AND p.notes='Automatischer Bankabgleich'
         AND ((n.named AND NOT n.exact) OR (NOT n.named AND EXISTS (SELECT 1 FROM invoices o WHERE o.company_id=i.company_id AND o.client_id=i.client_id
           AND o.id <> i.id AND o.total=i.total AND COALESCE(o.invoice_type,'invoice')='invoice' AND o.status NOT IN ('draft','cancelled') AND o.created_at < p.created_at)))
       ORDER BY p.payment_date, p.id`,
      company.id, before
    ),
  },
  {
    id: 'bank_amount', fixed: '0.12.0', modules: ['payments'], reports: ['bank'],
    find: async (c) => (await csvTransactions(c)).filter((r) => misreadAmount(r) !== null).map((r) => ({ ...bankDoc(r), right_amount: Math.sign(r.amount) * misreadAmount(r) })),
  },
  {
    id: 'bank_date', fixed: '0.12.0', modules: ['payments'], reports: ['bank', 'dashboard', 'profit_loss', 'cash_basis'], tax: true,
    find: async (c) => (await csvTransactions(c)).filter(inventedDate).map(bankDoc),
  },
  {
    id: 'csv_amounts', fixed: '0.12.0', modules: ['expenses'], reports: ['import'], tax: true, general: true,
    find: ({ company, before }) => db.all(
      `SELECT 1 AS found FROM activity_log l WHERE l.company_id=? AND l.created_at < ?::timestamp AND l.action='imported' AND l.entity <> 'bank' LIMIT 1`,
      company.id, before
    ),
  },
  {
    id: 'cash_refunds', fixed: '0.13.0', modules: ['payments', 'expenses'], reports: ['cash_book'], tax: true, setting: 'cash_book',
    find: async ({ company }) => (await misbooked(db, company.id)).map((e) => ({ type: 'cash', id: e.id, number: String(e.seq), date: e.entry_date, name: e.reference, amount: e.amount })),
  },
  {
    // Profit and loss used the month of the invoice, the dashboard the month in which an invoice was settled
    id: 'receipt_month', fixed: '0.13.0', modules: ['invoices', 'payments'], reports: ['dashboard', 'profit_loss'],
    find: payments(`i.status <> 'cancelled' AND ${NOT_LEGACY} AND (to_char(p.payment_date,'YYYY-MM') <> to_char(i.invoice_date,'YYYY-MM')
      OR i.paid_at IS NULL OR to_char(p.payment_date,'YYYY-MM') <> to_char(i.paid_at,'YYYY-MM'))`),
  },
  {
    // The archive shows that the document lost a payment, the log that this payment was changed and not deleted
    id: 'detached_payment', fixed: '0.13.0', modules: ['invoices', 'payments'], reports: ['dashboard', 'profit_loss', 'cash_basis'], tax: true,
    find: ({ company, before }) => db.all(
      `SELECT DISTINCT ${PAYMENT}, o.id AS from_id, o.number AS from_number FROM invoices o
       JOIN LATERAL (SELECT v.created_at, (v.content->>'amount_paid')::numeric AS paid, LAG((v.content->>'amount_paid')::numeric) OVER (ORDER BY v.version) AS paid_before
                     FROM archive_documents v WHERE v.company_id=o.company_id AND v.entity='invoice' AND v.entity_id=o.id) v ON v.paid < v.paid_before
       JOIN activity_log l ON l.company_id=o.company_id AND l.entity='payment' AND l.action='updated' AND l.created_at BETWEEN v.created_at - interval '30 seconds' AND v.created_at
       JOIN payments p ON p.id=l.entity_id AND p.company_id=o.company_id AND p.invoice_id IS DISTINCT FROM o.id
       LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
       WHERE o.company_id=? AND l.created_at < ?::timestamp AND (o.invoice_type='credit' OR o.exchange_rate <> 1)
         AND (i.id IS NULL OR (o.invoice_type='credit') <> (COALESCE(i.invoice_type,'invoice')='credit') OR upper(i.currency) <> upper(o.currency))
       ORDER BY p.payment_date, p.id`,
      company.id, before
    ),
  },
  {
    id: 'payment_without_invoice', fixed: '0.13.0', modules: ['invoices', 'payments'], reports: ['dashboard', 'profit_loss'],
    find: async (c) => {
      const detached = ids(await check('detached_payment').find(c));
      return (await payments('p.invoice_id IS NULL')(c)).filter((p) => !detached.has(p.id));
    },
  },
  {
    id: 'recurring_day', fixed: '0.13.1', modules: ['invoices', 'quotes', 'expenses'], reports: ['recurring'],
    find: ({ company, before }) => {
      const moved = (type, table) =>
        `SELECT '${type}' AS type, r.id, COALESCE((SELECT c.name FROM clients c WHERE c.id=r.client_id AND c.company_id=r.company_id), r.id::text) AS number, r.next_run_date AS date
         FROM ${table} r WHERE r.company_id=? AND r.created_at < ?::timestamp AND r.status='active' AND r.frequency IN ('monthly','quarterly','yearly')
           AND r.generated_count > 0 AND EXTRACT(DAY FROM r.start_date) > 28 AND EXTRACT(DAY FROM r.next_run_date) < 4`;
      return db.all(
        `${moved('recurring', 'recurring_invoices')} UNION ALL ${moved('recurring_quote', 'recurring_quotes')}
         UNION ALL SELECT 'recurring_expense', r.id, COALESCE(NULLIF(r.vendor,''), r.category, r.id::text), r.next_run_date
         FROM recurring_expenses r WHERE r.company_id=? AND r.created_at < ?::timestamp AND r.status='active' AND r.frequency IN ('monthly','quarterly','yearly')
           AND EXTRACT(DAY FROM r.next_run_date) < 4 AND EXISTS (SELECT 1 FROM expenses e WHERE e.company_id=r.company_id AND e.vendor=r.vendor AND e.amount=r.amount
             AND e.created_at >= r.created_at AND e.created_at < ?::timestamp AND EXTRACT(DAY FROM e.expense_date) > 28)
         ORDER BY 1, 2`,
        company.id, before, company.id, before, company.id, before, before
      );
    },
  },
  {
    // `created_at` is the moment the timer was stopped. Its start is on another day in the business time zone than in that of the database
    id: 'timer_day', fixed: '0.13.1', modules: ['projects'], reports: ['time'],
    find: ({ company, before }) => db.all(
      `SELECT 'time' AS type, t.id, COALESCE(NULLIF(t.description,''), pr.name, t.id::text) AS number, t.entry_date AS date, s.day AS right_date
       FROM time_entries t LEFT JOIN projects pr ON pr.id=t.project_id AND pr.company_id=t.company_id
       CROSS JOIN LATERAL (SELECT t.created_at - make_interval(mins => t.minutes) AS at) b
       CROSS JOIN LATERAL (SELECT (b.at AT TIME ZONE current_setting('TimeZone') AT TIME ZONE ?)::date AS day) s
       WHERE t.company_id=? AND t.created_at < ?::timestamp AND t.entry_date=b.at::date AND s.day > t.entry_date ORDER BY t.entry_date, t.id`,
      BUSINESS_TZ, company.id, before
    ),
  },
  {
    id: 'rate_missing', fixed: '0.14.0', modules: ['invoices', 'expenses'], reports: ['dashboard', 'profit_loss', 'open_items', 'sales', 'expenses', 'vat', 'report_builder'], tax: true,
    find: ({ company, before }) => db.all(
      `SELECT ${INVOICE}, NULL AS vendor FROM invoices i WHERE i.company_id=? AND i.created_at < ?::timestamp AND ${INVOICE_NO_RATE}
         AND ((i.status NOT IN ('draft','cancelled') AND (${NOT_PROFORMA} OR i.amount_paid <> 0)) OR (i.status='cancelled' AND i.amount_paid <> i.legacy_paid))
       UNION ALL SELECT 'expense', e.id, COALESCE(NULLIF(e.document_number,''), NULLIF(e.vendor,''), e.id::text), e.expense_date, e.vendor
       FROM expenses e WHERE e.company_id=? AND e.created_at < ?::timestamp AND ${EXPENSE_NO_RATE} ORDER BY date, id`,
      company.id, before, company.id, before
    ),
  },
  {
    id: 'cancelled_paid', fixed: '0.14.0', modules: ['invoices', 'payments'], reports: ['dashboard', 'profit_loss', 'cash_basis'], tax: true,
    find: invoicesPaid("i.status='cancelled'"),
  },
  {
    id: 'proforma_paid', fixed: '0.14.0', modules: ['invoices', 'payments'], reports: ['cash_basis'], tax: true, setting: 'cash_basis_report',
    find: invoicesPaid("i.status <> 'cancelled' AND i.invoice_type='proforma'"),
  },
  {
    id: 'overpaid', fixed: '0.14.0', modules: ['invoices', 'payments'], reports: ['dashboard', 'open_items'],
    find: invoices(`${ISSUED} AND i.amount_paid > 0 AND i.total - i.amount_paid - i.cash_discount_taken < -0.005`),
  },
  {
    // The log names the whole amount. Right after it the archive got a version of every invoice that received a part of it, which also shows
    // payments that were changed or deleted later
    id: 'lost_rest', fixed: '0.14.0', modules: ['payments'], reports: ['dashboard', 'profit_loss', 'cash_basis', 'client'], tax: true,
    find: async ({ company, before }) => {
      // All three in the order of their time and joined here: joined by time in SQL, this takes minutes for a large archive
      const logged = await db.all(
        `SELECT * FROM (SELECT l.id, l.entity_id, l.created_at, l.message,
             GREATEST(LAG(l.created_at) OVER w, l.created_at - interval '30 seconds') AS since, LEAST(LEAD(l.created_at) OVER w, l.created_at + interval '30 seconds') AS until
           FROM activity_log l WHERE l.company_id=? AND l.entity='payment' WINDOW w AS (ORDER BY l.id)) l
         WHERE l.entity_id IS NULL AND l.message LIKE 'Zahlung über %' AND l.created_at < ?::timestamp ORDER BY l.id`,
        company.id, before
      );
      if (!logged.length) return [];
      const versions = await db.all(
        `SELECT v.created_at, v.received FROM (
           SELECT v.created_at, (v.content->>'amount_paid')::numeric - LAG((v.content->>'amount_paid')::numeric, 1, 0) OVER (PARTITION BY v.entity_id ORDER BY v.version) AS received
           FROM archive_documents v WHERE v.company_id=? AND v.entity='invoice') v
         WHERE v.received > 0 ORDER BY v.created_at`,
        company.id
      );
      const recorded = await db.all(
        `SELECT p.created_at, SUM(p.amount) AS sum, MIN(p.number) AS number, MIN(c.name) AS client, MIN(p.payment_date) AS date
         FROM payments p LEFT JOIN clients c ON c.id=p.client_id AND c.company_id=p.company_id WHERE p.company_id=? GROUP BY p.created_at ORDER BY p.created_at`,
        company.id
      );
      const rows = logged.map((l) => {
        // The payments of one request share their moment: the last one before the log entry
        const p = recorded[firstAfter(recorded, l.created_at, true) - 1];
        const own = p && p.created_at > l.since ? p : null;
        let received = 0;
        for (let i = firstAfter(versions, l.created_at); i < versions.length && versions[i].created_at < l.until; i++) received += Number(versions[i].received);
        return { ...own, id: l.id, created_at: l.created_at, message: l.message, recorded: Math.max(own ? Number(own.sum) : 0, received) };
      });
      return rows.flatMap((r) => {
        const amount = Number((/^Zahlung über (\d+(?:\.\d+)?) /.exec(r.message) || [])[1]);
        const missing = round(amount - r.recorded);
        return missing > 0.005 ? [{ type: 'log', id: r.id, number: r.number || '', date: String(r.date || r.created_at).slice(0, 10), name: r.client || '', amount, missing }] : [];
      });
    },
  },
  {
    id: 'rounding', fixed: '0.14.0', modules: ['invoices'], reports: ['invoice', 'vat', 'vat_return', 'datev'], tax: true,
    find: roundedOnce,
  },
  {
    id: 'foreign_cents', fixed: '0.14.0', modules: ['invoices'], reports: ['dashboard', 'profit_loss', 'vat', 'vat_return', 'cash_basis', 'open_items', 'sales', 'datev'], tax: true,
    find: invoices(`${ISSUED} AND i.exchange_rate <> 1 AND NOT ${INVOICE_NO_RATE} AND (
      (SELECT COUNT(*) FROM payments p WHERE p.invoice_id=i.id AND p.company_id=i.company_id) > 1
      OR (SELECT COUNT(DISTINCT ii.tax_rate) FROM invoice_items ii WHERE ii.invoice_id=i.id) > 1
      OR ROUND((i.total - i.tax_total) * i.exchange_rate, 2) + ROUND(i.tax_total * i.exchange_rate, 2) <> ROUND(i.total * i.exchange_rate, 2)
      OR ROUND(i.total * i.exchange_rate, 2) <> i.total * i.exchange_rate)`),
  },
  {
    // A single payment over the whole amount is split as before
    id: 'fee_split', fixed: '0.14.0', modules: ['invoices', 'payments'], reports: ['cash_basis'], tax: true, setting: 'cash_basis_report',
    find: ({ company, before }) => db.all(
      `SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND ${ISSUED} AND ${HAS_FEE} AND EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id=i.id
         AND p.company_id=i.company_id AND p.created_at < ?::timestamp AND p.cash_discount=0 AND p.amount <> i.total) ORDER BY i.invoice_date, i.id`,
      company.id, before
    ),
  },
  {
    id: 'fee_cash_discount', fixed: '0.14.0', modules: ['invoices', 'payments'], reports: ['cash_basis', 'vat_return'], tax: true,
    find: async (c) => (c.company.cash_basis_report || c.company.vat_return_report ? db.all(
      `SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND ${ISSUED} AND ${HAS_FEE} AND EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id=i.id
         AND p.company_id=i.company_id AND p.created_at < ?::timestamp AND p.cash_discount > 0) ORDER BY i.invoice_date, i.id`,
      c.company.id, c.before
    ) : []),
  },
  {
    // The version of the archive with the fee is not just higher by the fee than the one before
    id: 'fee_lines', fixed: '0.14.0', modules: ['invoices'], reports: ['invoice'],
    find: invoices(`i.status <> 'draft' AND ${HAS_FEE} AND EXISTS (
      SELECT 1 FROM (SELECT v.content->'items'->-1 AS line, jsonb_array_length(v.content->'items') AS lines, (v.content->>'total')::numeric AS total,
                            LAG(jsonb_array_length(v.content->'items')) OVER w AS old_lines, LAG((v.content->>'total')::numeric) OVER w AS old_total
                     FROM archive_documents v WHERE v.company_id=i.company_id AND v.entity='invoice' AND v.entity_id=i.id WINDOW w AS (ORDER BY v.version)) x
      WHERE x.lines=x.old_lines + 1 AND x.line->>'description' ~ ${FEE_TEXT} AND (x.line->>'discount_exempt')::boolean
        AND ABS(x.total - x.old_total - (x.line->>'line_total')::numeric) > 0.005)`),
  },
  {
    id: 'einvoice_return', fixed: '0.14.0', modules: ['invoices'], reports: ['invoice'],
    find: invoices(`${ISSUED} AND i.discount_total > 0 AND EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id=i.id AND NOT ii.discount_exempt
      AND ii.deposit_invoice_id IS NULL GROUP BY ii.tax_rate HAVING SUM(ii.line_total) < 0)`),
  },
  {
    id: 'deposit_refund', fixed: '0.14.0', modules: ['invoices', 'payments'], reports: ['vat_return'], tax: true, setting: 'vat_return_report',
    find: async (c) => {
      const rows = await db.all(
        `SELECT ${INVOICE}, i.tax_mode, cl.vat_number AS client_vat_number, cl.country AS client_country FROM invoices i
         LEFT JOIN clients cl ON cl.id=i.client_id AND cl.company_id=i.company_id
         WHERE i.company_id=? AND ${ISSUED} AND i.invoice_type='credit' AND ${PAID}
           AND EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id=i.id AND ii.tax_rate=0) AND EXISTS (
             SELECT 1 FROM invoices d LEFT JOIN invoices f ON f.id=d.deposit_applied_to AND f.company_id=d.company_id AND f.status NOT IN ('draft','cancelled')
             WHERE d.company_id=i.company_id AND d.id=i.credit_for_invoice_id AND d.is_deposit AND f.id IS NULL)
         ORDER BY i.invoice_date, i.id`,
        c.company.id, c.before
      );
      // For domestic reverse charge a deposit is declared when it is paid, so money back for it was deducted rightly
      return rows.filter((r) => {
        const { key } = revenueKey(r, 0);
        return key === 'datev_account_revenue_zero' ? c.company.small_business : key && key !== 'datev_account_reverse_charge';
      }).map(({ type, id, number, date }) => ({ type, id, number, date }));
    },
  },
  {
    id: 'builder_refunds', fixed: '0.14.0', modules: ['invoices', 'payments'], reports: ['report_builder'],
    find: async (c) => {
      const saved = await db.get("SELECT 1 AS found FROM saved_reports WHERE company_id=? AND created_at < ?::timestamp AND definition->>'entity'='payments' LIMIT 1", c.company.id, c.before);
      return saved ? payments("i.invoice_type='credit'")(c) : [];
    },
  },
  {
    // Without a mail server the reminder was only "simulated", but its fee was added to the invoice
    id: 'fee_not_received', fixed: '0.15.0', modules: ['invoices'], reports: ['invoice', 'dunning'],
    find: ({ company, before }) => db.all(
      `SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND i.status <> 'cancelled'
         AND EXISTS (SELECT 1 FROM invoice_reminders r WHERE r.invoice_id=i.id AND r.status='simulated' AND r.fee > 0 AND r.sent_at < ?::timestamp)
       ORDER BY i.invoice_date, i.id`,
      company.id, before
    ),
  },
  {
    // What migration 0068 found and nobody has settled since (src/stock.js). An invoice with a credit note got its goods back that way
    id: 'stock_not_returned', fixed: '0.16.0', modules: ['invoices', 'products'], reports: ['stock'],
    find: ({ company }) => db.all(
      `SELECT 'product' AS type, p.id, p.name AS number, NULL AS date, -SUM(b.quantity) AS missing FROM stock_bookings b
         JOIN products p ON p.id=b.product_id AND p.company_id=b.company_id AND p.track_stock
         LEFT JOIN invoices i ON i.id=b.invoice_id AND i.company_id=b.company_id
       WHERE b.company_id=? AND (b.invoice_id IS NULL OR (i.status='cancelled' AND NOT EXISTS (
         SELECT 1 FROM invoices cn WHERE cn.company_id=i.company_id AND cn.credit_for_invoice_id=i.id AND cn.status <> 'cancelled')))
       GROUP BY p.id, p.name HAVING SUM(b.quantity) <> 0 ORDER BY p.name, p.id`,
      company.id
    ),
  },
  {
    // Until then the whole deposit was deducted, whatever its credit note had given back. Drafts too: sent as they are, they ask for too little
    id: 'deposit_credited', fixed: '0.18.0', modules: ['invoices'], reports: ['invoice', 'vat', 'vat_return'], tax: true,
    find: invoices(`i.status <> 'cancelled' AND EXISTS (
      SELECT 1 FROM invoices d JOIN invoices cn ON cn.company_id=d.company_id AND cn.credit_for_invoice_id=d.id
        AND cn.invoice_type='credit' AND cn.status NOT IN ('draft','cancelled')
      JOIN LATERAL (SELECT -SUM(ii.line_total) AS sum FROM invoice_items ii WHERE ii.invoice_id=i.id AND ii.deposit_invoice_id=d.id) deducted ON true
      JOIN LATERAL (SELECT COALESCE(SUM(CASE WHEN ii.invoice_id=d.id THEN ii.line_total ELSE -ii.line_total END),0) AS sum
        FROM invoice_items ii WHERE ii.invoice_id IN (d.id, cn.id) AND ${FEE}) fee ON true
      WHERE d.company_id=i.company_id AND d.deposit_applied_to=i.id
        AND deducted.sum > d.subtotal - d.discount_total - (cn.subtotal - cn.discount_total) - fee.sum + 0.005)`),
  },
  {
    // The fee of an earlier reminder was part of the amount on which the next one charged interest
    id: 'interest_on_fee', fixed: '0.18.0', modules: ['invoices'], reports: ['dunning'],
    find: ({ company, before }) => db.all(
      `SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND EXISTS (SELECT 1 FROM invoice_reminders r JOIN invoice_reminders f ON f.invoice_id=r.invoice_id AND f.id < r.id AND f.fee > 0
         WHERE r.invoice_id=i.id AND r.level > 0 AND r.interest > 0 AND r.status NOT IN ('failed','duplicate') AND r.sent_at < ?::timestamp)
       ORDER BY i.invoice_date, i.id`,
      company.id, before
    ),
  },
  {
    // Without the asset register the report knows no sales of assets. The chain says whether the sale was linked before the correction;
    // a sale linked later was never in the wrong line
    id: 'asset_deposit_refund', fixed: '0.18.0', modules: ['invoices', 'payments'], reports: ['cash_basis'], tax: true, setting: 'cash_basis_report',
    find: async ({ company, before }) => (company.asset_register ? db.all(
      `SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND ${ISSUED} AND i.invoice_type='credit' AND ${PAID} AND EXISTS (
         SELECT 1 FROM invoices d JOIN assets a ON a.company_id=d.company_id AND a.disposal_invoice_id=d.deposit_applied_to
         JOIN audit_chain l ON l.company_id=a.company_id AND l.entity='asset' AND l.entity_id=a.id AND l.created_at < ?::timestamp
           AND l.message ~ ('disposal_invoice_id(=|: [^ ]+ → )' || a.disposal_invoice_id || '(,|$)')
         WHERE d.company_id=i.company_id AND d.id=i.credit_for_invoice_id)
       ORDER BY i.invoice_date, i.id`,
      company.id, before, before
    ) : []),
  },
  {
    id: 'unit_price', fixed: '0.19.0', modules: ['invoices'], reports: ['invoice', 'vat', 'vat_return'], tax: true,
    find: roundedPrice,
  },
  {
    // Deducted with the credit note, although the client had paid and the money was paid back later or not at all
    id: 'credit_refund', fixed: '0.19.0', modules: ['invoices', 'payments'], reports: ['vat_return'], tax: true, setting: 'vat_return_report',
    find: ({ company, before }) => creditsDeductedEarly(company, before),
  },
];

const check = (id) => CHECKS.find((c) => c.id === id);

/** Invoices with a payment from before the correction. */
function invoicesPaid(where) {
  return ({ company, before }) =>
    db.all(`SELECT ${INVOICE} FROM invoices i WHERE i.company_id=? AND ${where} AND ${PAID} ORDER BY i.invoice_date, i.id`, company.id, before);
}

/** All points of a company whatever the rights of the user, those with figures for the tax office first. */
async function findPoints(company) {
  const limits = Object.fromEntries((await db.all('SELECT id, applied_at FROM schema_migrations WHERE id = ANY(?)', [Object.values(LIMITS)])).map((r) => [r.id, r.applied_at]));
  const { created_at: since } = await db.get('SELECT created_at FROM companies WHERE id=?', company.id);
  const points = [];
  for (const c of CHECKS) {
    const before = limits[LIMITS[c.fixed]];
    // A company that is younger than the correction cannot have been affected
    if (!before || String(since) >= String(before) || (c.setting && !company[c.setting])) continue;
    const documents = await c.find({ company, before });
    if (documents.length) points.push({ check: c, documents });
  }
  return points.sort((a, b) => Number(!!b.check.tax) - Number(!!a.check.tax));
}

const doneAt = async (companyId) => new Map((await db.all('SELECT check_id, done_at FROM update_review_done WHERE company_id=?', companyId)).map((r) => [r.check_id, r.done_at]));

/**
 * The points for a user of the company. `hidden`: points about modules without a read right, only counted.
 * @param {any} company
 * @param {(module: string, action: string) => boolean} can
 */
async function updateReview(company, can) {
  const found = await findPoints(company);
  remember(company.id, found);
  const visible = found.filter(({ check: c }) => c.modules.every((m) => can(m, 'read')));
  const done = await doneAt(company.id);
  const points = visible.map(({ check: c, documents }) => ({
    id: c.id, fixed: c.fixed, reports: c.reports, tax: !!c.tax, done_at: done.get(c.id) || null,
    count: c.general ? 0 : documents.length, documents: c.general ? [] : documents.slice(0, MAX_DOCS),
  }));
  return { points, open: points.filter((p) => !p.done_at).length, hidden: found.length - visible.length };
}

/** The dashboard asks on every visit, but what earlier versions left behind hardly changes. */
const KEEP_MS = 10 * 60 * 1000;
const recent = new Map();
/** Calculations that are still running, by company: several visits at once wait for the same one. */
const running = new Map();
function findOnce(company) {
  if (!running.has(company.id)) running.set(company.id, findPoints(company).finally(() => running.delete(company.id)));
  return running.get(company.id);
}
function remember(companyId, found) {
  if (recent.size > 500) recent.clear();
  recent.set(companyId, { at: Date.now(), checks: found.map((f) => f.check) });
  return recent.get(companyId).checks;
}

/** How many points are open and how many there are, for the note on dashboard and reports. */
async function summary(company, can) {
  const kept = recent.get(company.id);
  const checks = kept && Date.now() - kept.at < KEEP_MS ? kept.checks : remember(company.id, await findOnce(company));
  const visible = checks.filter((c) => c.modules.every((m) => can(m, 'read')));
  const done = visible.length ? await doneAt(company.id) : new Map();
  return { total: visible.length, open: visible.filter((c) => !done.has(c.id)).length };
}

/** Tick a point off, or take that back. Only the note disappears, no figure changes. */
async function setDone(company, can, userId, id, done) {
  // Somebody without the read right only sees that there are more points
  if (!check(id)?.modules.every((m) => can(m, 'read'))) return false;
  if (done) {
    await db.run('INSERT INTO update_review_done (company_id, check_id, done_by) VALUES (?,?,?) ON CONFLICT DO NOTHING RETURNING check_id', company.id, id, userId);
  } else {
    await db.run('DELETE FROM update_review_done WHERE company_id=? AND check_id=?', company.id, id);
  }
  return true;
}

module.exports = { CHECKS, LIMITS, updateReview, summary, setDone, misreadAmount, inventedDate, oldTaxes };
