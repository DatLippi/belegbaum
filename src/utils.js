'use strict';

const crypto = require('crypto');
const db = require('./db');

const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Open amount of an invoice row: total less the payments and the cash discount taken with them. */
const openAmount = (invoice) =>
  round((Number(invoice.total) || 0) - (Number(invoice.amount_paid) || 0) - (Number(invoice.cash_discount_taken) || 0)) + 0; // + 0 turns -0 into 0

/** Normalise an email address (trimmed, lower case) – the basis for login, duplicates and matching admins. */
const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

/** Turn empty date/text values into NULL (PostgreSQL does not like '' in DATE). */
function emptyToNull(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  return v;
}

/** true if the item is a deposit deduction line of a final invoice. */
const isDepositDeduction = (it) => !!(it && it.deposit_invoice_id);

/** true if the document discount leaves the item alone: deposit deductions and dunning fees (`discount_exempt`). */
const isDiscountExempt = (it) => isDepositDeduction(it) || !!(it && it.discount_exempt === true);

const DEFAULT_TIMEZONE = 'Europe/Berlin';

/** Valid IANA time zone or `null` (e.g. for a typo in BELEGBAUM_TIMEZONE). */
function validTimeZone(name) {
  const tz = String(name || '').trim();
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch (_) {
    return null;
  }
}

/**
 * Time zone of the business data ("today"): invoice/payment date, due date, period lock, scheduler, number patterns.
 * Server and database often run in UTC – in Germany their date would still be the previous day until 1 or 2 am.
 */
const BUSINESS_TZ = validTimeZone(process.env.BELEGBAUM_TIMEZONE) || DEFAULT_TIMEZONE;

/** Date and time in the business time zone as numeric strings (`year`, `month`, `day`, `hour`, `minute`, `second`). */
function businessClock(now = new Date(), tz = BUSINESS_TZ) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Today's calendar date in the business time zone as 'YYYY-MM-DD' (not the UTC date). */
function businessToday(now = new Date(), tz = BUSINESS_TZ) {
  const c = businessClock(now, tz);
  return `${c.year}-${c.month}-${c.day}`;
}

/** Calendar date ('YYYY-MM-DD') plus `days` days – pure date arithmetic without a time zone. */
function addDays(isoDate, days) {
  const d = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
  return d.toISOString().slice(0, 10);
}

/** The last `count` months up to and including `month` ('YYYY-MM'), ascending. */
function lastMonths(month, count) {
  const [y, m] = String(month).split('-').map(Number);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1)).toISOString().slice(0, 7));
}

/**
 * Net amount and tax per tax rate, in the order of the items: `net` before and `taxable` after the document discount, `allowance` = share
 * of the discount. The discount is spread over the rates in proportion and in whole cents, the lowest rate takes the rest. A rate with a
 * negative sum (return, correction) gets a negative share. The tax is the rounded taxable
 * amount × rate, rounded per rate (EN 16931, BR-CO-17). Totals, PDF, e-invoice and reports all use these amounts.
 * @param {any[]} items with `line_total`
 * @param {number} [discountTotal] document discount in money
 */
function taxGroups(items, discountTotal = 0) {
  const groups = new Map();
  for (const it of items) {
    const rate = Number(it.tax_rate) || 0;
    const g = groups.get(rate) || { rate, net: 0, eligible: 0, allowance: 0, taxable: 0, tax: 0 };
    g.net += Number(it.line_total) || 0;
    if (!isDiscountExempt(it)) g.eligible += Number(it.line_total) || 0;
    groups.set(rate, g);
  }
  const list = [...groups.values()];
  // By rate, not by item: the same document must give the same amounts in whatever order the items are loaded
  const discounted = list.filter((g) => round(g.eligible) !== 0).sort((a, b) => b.rate - a.rate);
  const base = discounted.reduce((s, g) => s + g.eligible, 0);
  let rest = round(discountTotal);
  discounted.forEach((g, i) => {
    g.allowance = i === discounted.length - 1 ? rest : round((round(discountTotal) * g.eligible) / base);
    rest = round(rest - g.allowance);
  });
  for (const g of list) {
    g.net = round(g.net);
    g.taxable = round(g.net - g.allowance);
    g.tax = round((g.taxable * g.rate) / 100);
  }
  return list;
}

/** Decimals of an item as the columns store them. Calculating with more would give amounts that the stored item does not. */
const ITEM_DECIMALS = { quantity: 4, unit_price: 6, tax_rate: 3, discount: 3 };
const roundTo = (n, decimals) => Math.round((Number(n) || 0) * 10 ** decimals) / 10 ** decimals + 0; // + 0 turns -0 into 0
const roundPrice = (n) => roundTo(n, ITEM_DECIMALS.unit_price);

/** Net amount of an item after its own discount. */
function lineTotal({ quantity, unit_price, discount }) {
  const gross = quantity * unit_price;
  return round(gross - gross * ((Number(discount) || 0) / 100));
}

/**
 * Unit price of a stored item that gives its billed amount. Up to version 0.18.0 a price was stored with two decimals, but the amount
 * was calculated with all of them: 1,000 × 0.125 was stored as 0.13 with the amount 125.00. Whoever calculates with a stored item again
 * (credit note, invoice from a quote) uses this price, otherwise it becomes 130.00.
 */
function billedPrice(item) {
  const price = Number(item.unit_price) || 0;
  const billed = Number(item.line_total) || 0;
  const factor = (Number(item.quantity) || 0) * (1 - (Number(item.discount) || 0) / 100);
  if (!factor || item.line_total == null || lineTotal(item) === billed) return price;
  for (let decimals = 2; decimals < ITEM_DECIMALS.unit_price; decimals++) {
    const candidate = roundTo(billed / factor, decimals);
    if (lineTotal({ ...item, unit_price: candidate }) === billed) return candidate;
  }
  return roundPrice(billed / factor);
}
/**
 * Amount of a stored item that `calculateTotals()` takes over. From large quantities on, no price with six decimals may give the amount:
 * 30,000 × 1/3 is 10,000.00, 30,000 × 0.333333 is 9,999.99. A symbol, so that no request can set it.
 */
const BILLED_TOTAL = Symbol('billed total');
const asBilled = (item, stored = item) => ({ ...item, unit_price: billedPrice(stored), ...(stored.line_total == null ? {} : { [BILLED_TOTAL]: Number(stored.line_total) }) });
/** Stored items for another calculation, each with the price and the amount that were billed. */
const withBilledPrices = (items) => (items || []).map((it) => asBilled(it));

/**
 * Calculates the totals of an invoice/quote item list. Mirrored in `public/js/documentTotals.js`.
 *
 * The document discount (percentage or amount) refers only to the regular items.
 * Deposit deduction lines (`deposit_invoice_id` set, negative quantity) are net amounts
 * already invoiced and are neither discounted nor included in the discount base –
 * otherwise a 10 % discount, for example, would also apply to the deduction, and the
 * final invoice would not come to "quote − deposits". The same applies to lines with
 * `discount_exempt` (dunning fees). Without such lines the discount base is the subtotal.
 *
 * `tax_breakdown` returns the (discounted) taxable amount and the tax per tax rate; `tax_total` is the sum of these rounded taxes
 * (EN 16931, BR-CO-14). Invoices up to version 0.13.1 rounded once over all rates, so their stored total can differ by a cent.
 */
function calculateTotals(items, discount = 0, isAmountDiscount = false) {
  const normItems = (items || []).map((it) => {
    const item = { ...it };
    for (const [field, decimals] of Object.entries(ITEM_DECIMALS)) item[field] = roundTo(it[field], decimals);
    item.line_total = it[BILLED_TOTAL] ?? lineTotal(item);
    return item;
  });

  const subtotal = round(normItems.reduce((s, it) => s + it.line_total, 0));
  // Discount base: only regular items (without deposit deductions and dunning fees)
  const base = round(normItems.reduce((s, it) => s + (isDiscountExempt(it) ? 0 : it.line_total), 0));

  let discountTotal = 0;
  if (base > 0) {
    discountTotal = isAmountDiscount
      ? round(Math.max(0, Math.min(Number(discount) || 0, base)))
      : round(base * (round(discount) / 100)); // stored with two decimals
  }

  const tax_breakdown = taxGroups(normItems, discountTotal)
    .sort((a, b) => b.rate - a.rate)
    .map((g) => ({ rate: g.rate, net: g.taxable, tax: g.tax }));
  const taxTotal = round(tax_breakdown.reduce((s, g) => s + g.tax, 0));

  const total = round(subtotal - discountTotal + taxTotal);

  return { items: normItems, subtotal, discount_total: discountTotal, tax_total: taxTotal, total, tax_breakdown };
}

/** Resolve number patterns: {prefix} {YYYY} {YY} {MM} {0000} {SEQ} */
function formatNumber(pattern, prefix, seq, now = new Date()) {
  const { year, month } = businessClock(now);
  return String(pattern || '{prefix}{YYYY}-{0000}')
    .replace(/\{prefix\}/g, prefix || '')
    .replace(/\{YYYY\}/g, year)
    .replace(/\{YY\}/g, year.slice(-2))
    .replace(/\{MM\}/g, month)
    .replace(/\{SEQ\}/g, String(seq))
    .replace(/\{(0+)\}/g, (_, zeros) => String(seq).padStart(zeros.length, '0'));
}

/** Kinds whose numbers are stored in `invoices`. */
const INVOICE_NUMBERS = ['invoice', 'credit', 'proforma'];

/** Create the next number of a document type. */
async function nextNumber(companyOrId, kind, q = db) {
  const companyId = typeof companyOrId === 'object' ? companyOrId.id : companyOrId;
  const map = {
    invoice: ['invoice_prefix', 'invoice_next_number', 'invoice_number_pattern'],
    quote: ['quote_prefix', 'quote_next_number', 'quote_number_pattern'],
    payment: ['payment_prefix', 'payment_next_number', 'payment_number_pattern'],
    credit: ['credit_prefix', 'credit_next_number', 'credit_number_pattern'],
    proforma: ['proforma_prefix', 'proforma_next_number', 'proforma_number_pattern'],
    order_confirmation: ['order_confirmation_prefix', 'order_confirmation_next_number', 'order_confirmation_number_pattern'],
    delivery_note: ['delivery_note_prefix', 'delivery_note_next_number', 'delivery_note_number_pattern'],
  };
  const [prefixCol, nextCol, patternCol] = map[kind] || map.invoice;
  // Reading and counting up in ONE statement (row lock until the end of the transaction): parallel documents
  // never get the same number
  for (;;) {
    const row = await q.get(
      `UPDATE companies SET ${nextCol} = COALESCE(${nextCol}, 1) + 1 WHERE id = ?
       RETURNING ${nextCol} - 1 AS seq, ${prefixCol} AS prefix, ${patternCol} AS pattern`,
      companyId
    );
    if (!row) throw new Error('Company not found');
    const number = formatNumber(row.pattern, row.prefix || '', row.seq);
    if (!INVOICE_NUMBERS.includes(kind)) return number;
    // An invoice from another program may already have this number: it stays unique, so the next one counts
    const taken = await q.get("SELECT 1 AS found FROM invoices WHERE company_id=? AND number=? AND is_legacy AND status <> 'cancelled'", companyId, number);
    if (!taken || formatNumber(row.pattern, row.prefix || '', row.seq + 1) === number) return number;
  }
}

function token(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

async function log(companyId, userId, entity, entityId, action, rawMessage = '', q = db) {
  const archive = require('./archive');
  // Texts from imports, files etc. reach log() without a request body too → clean them here as well
  const message = require('./http').wellFormed(rawMessage == null ? '' : rawMessage);
  const insertActivity = (exec) =>
    exec.run(
      `INSERT INTO activity_log (company_id, user_id, entity, entity_id, action, message) VALUES (?,?,?,?,?,?)`,
      companyId,
      userId || null,
      entity,
      entityId || null,
      action,
      message
    );
  const chainEntry = {
    event_type: `${entity}.${action}`,
    entity,
    entity_id: entityId || null,
    user_id: userId || null,
    message,
    payload: { action, entity, entity_id: entityId || null, message },
  };
  // Write the log entry and the hash chain atomically in the same transaction.
  if (q === db) {
    await db.tx(async (t) => {
      await insertActivity(t);
      await archive.appendAuditEntry(companyId, chainEntry, t);
    });
  } else {
    await insertActivity(q);
    await archive.appendAuditEntry(companyId, chainEntry, q);
  }
}

/* ------------------------------------------------------------------ *
 * Period lock (GoBD): records up to and including lock_date are
 * immutable. Violations raise an error with HTTP status 423.
 * ------------------------------------------------------------------ */
class PeriodLockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PeriodLockedError';
    this.status = 423;
  }
}

/**
 * Date for the period lock as YYYY-MM-DD (empty = today). Other spellings that PostgreSQL accepts as well
 * (`20250105`, `Jan 5 2025`) would bypass the text comparison → 400 instead of silently "open" (fail closed).
 */
function periodDate(dateStr) {
  const s = String(dateStr == null ? '' : dateStr).trim();
  if (!s) return businessToday();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!d || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    throw Object.assign(new Error('Invalid date.'), { status: 400 });
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** true if a date lies within the locked period (throws 400 for an invalid date). */
function periodLocked(company, dateStr) {
  const d = periodDate(dateStr);
  if (!company || !company.lock_date) return false;
  return d <= String(company.lock_date).slice(0, 10);
}

/** Throws if the date lies in the locked period. */
function assertPeriodOpen(company, dateStr) {
  if (periodLocked(company, dateStr)) {
    throw new PeriodLockedError(
      `The period up to and including ${String(company.lock_date).slice(0, 10)} is locked (GoBD). ` +
        'Postings in this period are not allowed.'
    );
  }
}

/** Correction window after setting a period lock (typo). */
const LOCK_CORRECTION_MS = 24 * 60 * 60 * 1000;

const lockError = (status, message) => Object.assign(new Error(message), { status });
const isoDay = (v) => (v ? String(v).slice(0, 10) : null);

/**
 * Checks a change of the period lock (GoBD finalisation) and returns the values to store.
 *
 * - Forward (later, or set for the first time) is always allowed; the lock that was final until then is remembered.
 * - Back (earlier, or lift it) only by the owner – not via an API token –, within 24 hours after the last
 *   forward step, with a reason and never before the lock that was final before it (`lock_date_prev`).
 * - Locks without `lock_date_set_at` (set before this rule) are final at once.
 *
 * @param {any} company company row with lock_date, lock_date_set_at, lock_date_prev
 * @param {any} requested new lock date (YYYY-MM-DD) or empty to lift it
 * @param {{ isOwner?: boolean, viaApiToken?: boolean, reason?: string, now?: Date }} [opts]
 * @returns {{ changed: boolean, correction?: boolean, lock_date?: string|null, lock_date_set_at?: Date|null,
 *   lock_date_prev?: string|null }}
 */
function planLockChange(company, requested, { isOwner = false, viaApiToken = false, reason = '', now = new Date() } = {}) {
  const current = isoDay(company.lock_date);
  const next = isoDay(requested);
  if (next && !(/^\d{4}-\d{2}-\d{2}$/.test(next) && new Date(`${next}T00:00:00Z`).toISOString().slice(0, 10) === next)) {
    throw lockError(400, 'Invalid date.');
  }
  if (next === current) return { changed: false };
  // Only past periods are finalised; a lock in the future would irrevocably block all bookings
  // until then after 24 h.
  if (next && next > businessToday(now)) {
    throw lockError(400, 'The period lock may extend at most to today.');
  }

  const setAt = company.lock_date_set_at ? new Date(company.lock_date_set_at) : null;
  const windowOpen = !!setAt && now.getTime() - setAt.getTime() < LOCK_CORRECTION_MS;
  const prev = isoDay(company.lock_date_prev);

  if (current === null || (next !== null && next > current)) {
    // Forward: within the correction window the older final lock stays decisive – and the window keeps running from the
    // first setting (no sliding window, otherwise daily steps forward would keep the lock correctable forever)
    return {
      changed: true,
      correction: false,
      lock_date: next,
      lock_date_set_at: windowOpen ? setAt : now,
      lock_date_prev: windowOpen ? prev : current,
    };
  }
  if (!isOwner || viaApiToken) {
    throw lockError(403, 'Only the owner may move a period lock back or lift it (not via API token).');
  }
  if (!windowOpen) {
    throw lockError(
      423,
      `The period lock until ${current} is final (GoBD) and can only be moved forward. ` +
        'Corrections are only possible within 24 hours after setting it.'
    );
  }
  if (prev && (next === null || next < prev)) {
    throw lockError(423, `The lock until ${prev} is already final – a correction must not go back beyond it.`);
  }
  if (!String(reason || '').trim()) {
    throw lockError(400, 'Please give a reason for correcting the period lock.');
  }
  return { changed: true, correction: true, lock_date: next, lock_date_set_at: setAt, lock_date_prev: prev };
}

/** Derives the effective invoice status from payments/due date. */
function deriveInvoiceStatus(invoice) {
  if (invoice.status === 'draft') return 'draft';
  if (invoice.status === 'cancelled') return 'cancelled';
  if (openAmount(invoice) <= 0 && invoice.total > 0) return 'paid';
  if (invoice.amount_paid > 0) return 'partial';
  if (invoice.status === 'viewed') return 'viewed';
  if (invoice.due_date && String(invoice.due_date).slice(0, 10) < businessToday()) return 'overdue';
  return invoice.status === 'sent' ? 'sent' : invoice.status;
}

/** Documented example values for BELEGBAUM_SECRET – forbidden in production. */
const DEV_SECRETS = ['belegbaum-dev-secret-change-me', 'bitte-aendern'];

/**
 * Start blocker: in production (`NODE_ENV=production`) do not start at all without a sufficient
 * BELEGBAUM_SECRET – the demo value or a missing secret would make JWTs forgeable.
 * Throws an error; the caller ends the process with a readable message.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 */
function assertProductionSecret(env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  const secret = env.BELEGBAUM_SECRET;
  if (!secret) throw new Error('BELEGBAUM_SECRET is not set – required in production.');
  if (DEV_SECRETS.includes(String(secret))) {
    throw new Error('BELEGBAUM_SECRET is a documented example value – please set a long random value.');
  }
  if (String(secret).length < 32) {
    throw new Error('BELEGBAUM_SECRET is too short – use at least 32 characters (long random value).');
  }
}

/** Is the value an existing calendar date in the form YYYY-MM-DD? */
function isIsoDate(s) {
  const d = typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  return !!d && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

module.exports = {
  isIsoDate,
  round,
  roundTo,
  roundPrice,
  lineTotal,
  billedPrice,
  asBilled,
  withBilledPrices,
  openAmount,
  normalizeEmail,
  emptyToNull,
  calculateTotals,
  taxGroups,
  isDepositDeduction,
  isDiscountExempt,
  BUSINESS_TZ,
  DEFAULT_TIMEZONE,
  validTimeZone,
  businessClock,
  businessToday,
  addDays,
  lastMonths,
  nextNumber,
  formatNumber,
  token,
  log,
  deriveInvoiceStatus,
  periodLocked,
  planLockChange,
  LOCK_CORRECTION_MS,
  assertPeriodOpen,
  PeriodLockedError,
  assertProductionSecret,
  DEV_SECRETS,
};
