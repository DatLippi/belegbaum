'use strict';

/**
 * Cash book (Kassenbuch): preview, not reviewed by a tax adviser, off by default.
 *
 * Sources (read 2026-12-29):
 * - § 146 (1) and (4) AO: record every cash movement, daily, and keep the original content of a change recognisable
 *   https://www.gesetze-im-internet.de/ao_1977/__146.html
 * - AEAO on § 146 (cash book, open cash box, counting) and on § 146a no. 1.2 (which systems need a TSE)
 *   https://ao.bundesfinanzministerium.de/ao/2026/Abgabenordnung/Vierter-Teil/Zweiter-Abschnitt/Erster-Unterabschnitt/inhalt.html
 *
 * How it works:
 * - `cash_entries` is append-only (trigger). A correction is a counter-entry plus, if needed, a new entry.
 * - Cash payments on invoices and expenses paid in cash are booked by themselves: `syncPayment()` and `syncExpense()`
 *   compare the source with its last valid entry and book the difference. Call them in the transaction of the change.
 * - A cash payment on a credit note is money paid out (`refund`). Version 0.12.0 booked it as money received (`payment`, positive).
 *   Such entries stay; `misbooked()` finds them, `correct()` or the next change of the payment corrects them with counter-entries.
 * - The balance never falls below zero, on no day: a box cannot hold less than nothing.
 * - Lock order: company row, archive, log. Whoever also archives calls `lockCompany()` before.
 */
const db = require('./db');
const { httpError } = require('./errorHandler');
const { toCsv } = require('./exports');
const { paidOn } = require('./expensePayment');
const { round, log, assertPeriodOpen, periodLocked, businessToday, isIsoDate } = require('./utils');

/** Entries made by hand: 1 = money into the box, -1 = out of it. Income and purchases come from invoices and expenses. */
const MANUAL = { private_in: 1, private_out: -1, bank_in: 1, bank_out: -1 };
const MAX_AMOUNT = 1e9;
const MAX_NOTE = 500;
const FIRST_DAY = '2000-01-01';

/** Names in the hash chain; the interface has its own in both languages. */
const LOG_NAME = {
  opening: 'Anfangsbestand',
  payment: 'Zahlung',
  refund: 'Rückzahlung',
  expense: 'Ausgabe',
  private_in: 'Privateinlage',
  private_out: 'Privatentnahme',
  bank_in: 'Abhebung von der Bank',
  bank_out: 'Einzahlung auf die Bank',
  count: 'Kassensturz',
};

const isStarted = (company) => !!(company && company.cash_book_start);
const day = (value) => String(value).slice(0, 10);

/** Holds the company row, so that the cash book cannot start while a payment or expense is being written. */
const lockCompany = (t, companyId) => t.get('SELECT * FROM companies WHERE id=? FOR SHARE', companyId);

/** Writers wait for each other. The key is that of the hash chain, because every entry is logged anyway. */
const lockEntries = (t, companyId) => t.query('SELECT pg_advisory_xact_lock(?, ?)', [companyId, 1]);

/** Company with a started cash book, locked for writing. */
async function openBook(t, companyId) {
  const company = await lockCompany(t, companyId);
  if (!company || !company.cash_book) throw httpError(409, 'The cash book is switched off. You can switch it on in the settings of the company.');
  if (!isStarted(company)) throw httpError(409, 'The cash book has not been started yet.');
  await lockEntries(t, companyId);
  return company;
}

/** Day of an entry: a real date, not in the future, not before the start, not in the locked period. */
function assertDay(company, date) {
  if (!isIsoDate(date)) throw httpError(400, 'Invalid date.');
  if (date > businessToday()) throw httpError(400, 'Cash entries cannot lie in the future.');
  if (date < day(company.cash_book_start)) throw httpError(400, `The cash book starts on ${day(company.cash_book_start)}. Earlier days are not possible.`);
  assertPeriodOpen(company, date);
}

function readAmount(value, { zero = false } = {}) {
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (value === null || value === undefined || !Number.isFinite(n) || n < 0 || n >= MAX_AMOUNT || Math.abs(round(n) - n) > 1e-6) {
    throw httpError(400, 'Please enter an amount of at least 0 with at most two decimals.');
  }
  if (!zero && round(n) === 0) throw httpError(400, 'Amount must be greater than 0');
  return round(n);
}

const readNote = (value) => String(value ?? '').trim().slice(0, MAX_NOTE);

/**
 * Append one entry with the next number and write it into the hash chain.
 * @param {any} t
 * @param {any} company
 * @param {number|null|undefined} userId
 * @param {{ date: string, kind: string, amount: number, reference?: string, note?: string, counted?: number|null,
 *   payment_id?: number|null, expense_id?: number|null, reverses?: any }} e
 */
async function append(t, company, userId, e) {
  const last = await t.get('SELECT COALESCE(MAX(seq),0) AS n FROM cash_entries WHERE company_id=?', company.id);
  const seq = last.n + 1;
  const row = await t.get(
    `INSERT INTO cash_entries (company_id, seq, entry_date, recorded_on, kind, amount, counted, reference, note, payment_id, expense_id, reverses_id, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`,
    company.id, seq, e.date, businessToday(), e.kind, round(e.amount), e.counted ?? null, e.reference || '', e.note || '',
    e.payment_id || null, e.expense_id || null, e.reverses ? e.reverses.id : null, userId || null
  );
  const what = [LOG_NAME[e.kind], e.reference, e.note].filter(Boolean).join(', ');
  const counted = e.counted === null || e.counted === undefined ? '' : `, gezählt ${e.counted.toFixed(2)} ${company.currency}`;
  await log(company.id, userId, 'cash_entry', row.id, e.reverses ? 'reversed' : 'created',
    `Kassenbuch Nr. ${seq} vom ${e.date}: ${e.reverses ? `Gegenbuchung zu Nr. ${e.reverses.seq}, ` : ''}${what}, ${round(e.amount).toFixed(2)} ${company.currency}${counted}`, t);
  return row;
}

const reversalOf = (entry, date, note) => ({
  date, kind: entry.kind, amount: -entry.amount, reference: entry.reference, note, payment_id: entry.payment_id, expense_id: entry.expense_id, reverses: entry,
});

/** Throws if the box would be short after any entry from `from` on. */
async function assertCovered(t, company, from) {
  const short = await t.get(
    `SELECT entry_date, balance FROM (
       SELECT entry_date, seq, SUM(amount) OVER (ORDER BY entry_date, seq) AS balance FROM cash_entries WHERE company_id=?) b
     WHERE balance < 0 AND entry_date >= ? ORDER BY entry_date, seq LIMIT 1`,
    company.id, from
  );
  if (short) {
    throw httpError(409, `Not enough cash: on ${day(short.entry_date)} the cash book would show ${short.balance.toFixed(2)} ${company.currency}. Is a deposit missing, or was it not paid in cash?`);
  }
}

/** Append several entries, money in first, so that a correction does not fall below zero in between. */
async function appendAll(t, company, userId, entries) {
  const rows = [];
  for (const e of [...entries].sort((x, y) => y.amount - x.amount)) rows.push(await append(t, company, userId, e));
  if (entries.length) await assertCovered(t, company, entries.map((e) => e.date).sort()[0]);
  return rows;
}

/** Valid entry of a payment or expense: neither a counter-entry nor reversed. `column` is a constant of this file. */
const validEntry = (t, companyId, column, id) =>
  t.get(
    `SELECT e.* FROM cash_entries e WHERE e.company_id=? AND e.${column}=? AND e.reverses_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r.reverses_id=e.id)`,
    companyId, id
  );

const PAYMENTS = `SELECT p.*, i.number AS invoice_number, i.invoice_type, COALESCE(i.currency, '') AS currency, c.name AS client_name
  FROM payments p JOIN clients c ON c.id=p.client_id AND c.company_id=p.company_id
  LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id WHERE p.company_id=?`;

/** What the cash book should show for a payment, null = nothing. The amount of a payment has no sign, its document decides. */
function fromPayment(p) {
  if (!p || p.method !== 'cash' || !p.amount) return null;
  const refund = p.invoice_type === 'credit';
  return { date: day(p.payment_date), kind: refund ? 'refund' : 'payment', amount: refund ? -p.amount : p.amount, reference: p.invoice_number || p.number, note: p.client_name, payment_id: p.id, currency: p.currency };
}

/** What the cash book should show for an expense, null = nothing (not in cash or not paid yet). */
function fromExpense(e) {
  const date = e && e.payment_method === 'cash' ? paidOn(e) : null;
  if (!date || !e.amount) return null;
  return { date, kind: 'expense', amount: -e.amount, reference: e.document_number, note: e.vendor || e.category, expense_id: e.id, currency: e.currency };
}

const foreign = (company, entry) => !!entry.currency && entry.currency.toUpperCase() !== String(company.currency).toUpperCase();

/** Cannot be booked: `currency`, `future` or null. */
const obstacle = (company, entry) => (foreign(company, entry) ? 'currency' : entry.date > businessToday() ? 'future' : null);

/** Valid entries of version 0.12.0 that show a refund as money received. */
const misbooked = (q, companyId) =>
  q.all(
    `SELECT e.id, e.seq, e.entry_date, e.amount, e.reference, e.note FROM cash_entries e
       JOIN payments p ON p.id=e.payment_id AND p.company_id=e.company_id
       JOIN invoices i ON i.id=p.invoice_id AND i.company_id=e.company_id AND i.invoice_type='credit'
     WHERE e.company_id=? AND e.kind='payment' AND e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r.reverses_id=e.id)
     ORDER BY e.seq`,
    companyId
  );

/**
 * Take back an entry from `misbooked()`; the caller books what is right along with it, on `date` if that is set.
 * A cash count made in between has already booked the error away as a difference: twice what the payment showed as received by then.
 * That part is taken back too, everything today, so that the counted balance stays. In a locked period today applies as well.
 */
async function undoMisbooked(t, company, entry, reason = '') {
  const { s: absorbed } = await t.get(
    `SELECT COALESCE(SUM(2 * amount),0) AS s FROM cash_entries WHERE company_id=? AND payment_id=?
       AND seq < (SELECT MAX(seq) FROM cash_entries WHERE company_id=? AND kind='count' AND counted IS NOT NULL)`,
    company.id, entry.payment_id, company.id
  );
  const date = absorbed || periodLocked(company, day(entry.entry_date)) ? businessToday() : null;
  if (date) assertDay(company, date);
  const note = reason || entry.note;
  /** @type {Parameters<typeof append>[3][]} */
  const entries = [reversalOf(entry, date || day(entry.entry_date), note)];
  if (absorbed) entries.push({ date: businessToday(), kind: 'count', amount: absorbed, reference: entry.reference, note });
  return { date, entries };
}

/** @param {any} before what the cash book should have shown before the change, null = nothing or new */
async function sync(t, companyId, userId, column, id, load, before = null) {
  const company = await lockCompany(t, companyId);
  if (!isStarted(company)) return;
  let wanted = await load();
  if (wanted && wanted.date < day(company.cash_book_start)) wanted = null; // is part of the opening balance
  let current = await validEntry(t, companyId, column, id);
  if (!wanted && !current) return;
  // `start()` left it out for the same reason: other changes (a note, the client) stay possible
  if (wanted && !current && before && obstacle(company, wanted) && ['date', 'amount', 'currency'].every((f) => before[f] === wanted[f])) return;
  const wrongRefund = () => !!before && before.kind === 'refund' && !!current && current.kind === 'payment';
  const unchanged = () => {
    if (!wanted || !current || foreign(company, wanted)) return false;
    // Other changes (a note) stay possible, also if there is not enough cash for the correction
    if (wrongRefund()) return ['kind', 'date', 'amount', 'currency', 'reference'].every((f) => before[f] === wanted[f]);
    // Corrected on a later day than that of the payment (`undoMisbooked()`): it does not go back behind that day
    const booked = day(current.entry_date);
    if (before && before.kind === current.kind && before.date < booked && wanted.date < booked) wanted.date = booked;
    return wanted.date === day(current.entry_date) && wanted.amount === current.amount &&
      (wanted.kind === 'expense' || wanted.reference === current.reference); // a payment moved to another invoice
  };
  if (unchanged()) return;
  if (wanted && foreign(company, wanted)) {
    throw httpError(400, `The cash book is kept in ${company.currency}. Please choose another payment method for amounts in ${wanted.currency}.`);
  }
  await lockEntries(t, companyId);
  current = await validEntry(t, companyId, column, id); // `correct()` may have been faster
  if (unchanged()) return;
  const entries = [];
  if (wrongRefund()) {
    const undo = await undoMisbooked(t, company, current);
    entries.push(...undo.entries);
    if (wanted && undo.date) wanted.date = undo.date;
  } else if (current) {
    assertPeriodOpen(company, day(current.entry_date));
    entries.push(reversalOf(current, day(current.entry_date), current.note));
  }
  if (wanted) {
    assertDay(company, wanted.date);
    entries.push(wanted);
  }
  await appendAll(t, company, userId, entries);
}

const paymentState = async (t, companyId, id) => fromPayment(await t.get(`${PAYMENTS} AND p.id=?`, companyId, id));

/**
 * Bring the cash book in line with a payment after it was created, changed or deleted.
 * `before` is its `paymentState()` before a change or deletion.
 */
const syncPayment = (t, companyId, userId, id, before = null) =>
  sync(t, companyId, userId, 'payment_id', id, () => paymentState(t, companyId, id), before);

/** The same for all payments on an invoice whose currency has changed. */
async function syncInvoice(t, companyId, userId, invoiceId) {
  for (const p of await t.all('SELECT id FROM payments WHERE invoice_id=? AND company_id=? ORDER BY id', invoiceId, companyId)) {
    await syncPayment(t, companyId, userId, p.id);
  }
}

/** The same for an expense; `before` is its row before a change. */
const syncExpense = (t, companyId, userId, id, before = null) =>
  sync(t, companyId, userId, 'expense_id', id, async () => fromExpense(await t.get('SELECT * FROM expenses WHERE id=? AND company_id=?', id, companyId)), fromExpense(before));

/**
 * Start the cash book: opening balance, then the cash payments and expenses already recorded from that day on.
 * `skipped` names those that cannot be taken over (foreign currency, date in the future).
 */
function start(companyId, userId, b) {
  return db.tx(async (t) => {
    // Waits for payments and expenses that are being written, and makes later ones see the start
    const before = await t.get('SELECT * FROM companies WHERE id=? FOR UPDATE', companyId);
    if (!before.cash_book) throw httpError(409, 'The cash book is switched off. You can switch it on in the settings of the company.');
    if (isStarted(before)) throw httpError(409, 'The cash book has already been started.');
    const date = b.date || businessToday();
    const amount = readAmount(b.amount, { zero: true });
    const company = { ...before, cash_book_start: date };
    // A mistyped year (0026) could never be undone, and `periodOf()` starts in 2000
    if (String(date) < FIRST_DAY) throw httpError(400, 'Invalid date.');
    assertDay(company, date);
    await t.run('UPDATE companies SET cash_book_start=? WHERE id=?', date, companyId);
    await lockEntries(t, companyId);
    await append(t, company, userId, { date, kind: 'opening', amount, note: readNote(b.note) });

    const payments = await t.all(`${PAYMENTS} AND p.method='cash' AND p.payment_date >= ?`, companyId, date);
    const expenses = await t.all("SELECT * FROM expenses WHERE company_id=? AND payment_method='cash'", companyId);
    const found = [...payments.map(fromPayment), ...expenses.map(fromExpense)].flatMap((e) => (e && e.date >= date ? [e] : []));
    const skipped = [];
    const entries = [];
    for (const e of found) {
      const reason = obstacle(company, e);
      if (reason) skipped.push({ type: e.kind, reference: e.reference || e.note, reason });
      else entries.push(e);
    }
    // In the order of the days, within a day money in first
    entries.sort((x, y) => x.date.localeCompare(y.date) || y.amount - x.amount);
    for (const e of entries) await append(t, company, userId, e);
    await assertCovered(t, company, date);
    return { start: date, taken_over: entries.length, skipped };
  });
}

/** Entry by hand: private money or money from and to the bank. */
function addManual(companyId, userId, b) {
  return db.tx(async (t) => {
    if (!Object.hasOwn(MANUAL, String(b.kind))) throw httpError(400, 'Unknown kind of cash entry.');
    const company = await openBook(t, companyId);
    const amount = readAmount(b.amount) * MANUAL[b.kind];
    const date = b.date || businessToday();
    assertDay(company, date);
    return (await appendAll(t, company, userId, [{ date, kind: b.kind, amount, note: readNote(b.note) }]))[0];
  });
}

/** Count the box: the counted amount becomes the balance of today, the difference is booked with it (also 0). */
function addCount(companyId, userId, b) {
  return db.tx(async (t) => {
    const company = await openBook(t, companyId);
    const counted = readAmount(b.counted, { zero: true });
    const date = businessToday();
    assertDay(company, date);
    const balance = await currentBalance(t, companyId);
    // Two tabs or somebody else's payment in between: the difference on the screen would no longer be the one booked
    if (b.expected !== undefined && round(b.expected) !== balance) throw httpError(409, 'The cash book has changed in the meantime. Please check the balance and count again.');
    return append(t, company, userId, { date, kind: 'count', amount: round(counted - balance), counted, note: readNote(b.note) });
  });
}

/**
 * Correct an entry made by hand or the opening balance: counter-entry and, with `amount`, a new entry with the right amount.
 * Both carry the day of the original, in a locked period today. Of the entries that follow a payment only those from
 * `misbooked()` can be corrected here; their amount is known.
 */
function correct(companyId, userId, id, b) {
  return db.tx(async (t) => {
    const company = await openBook(t, companyId);
    const entry = await t.get('SELECT * FROM cash_entries WHERE id=? AND company_id=?', id, companyId);
    if (!entry) throw httpError(404, 'Cash entry not found');
    const wrongRefund = (await misbooked(t, companyId)).some((e) => e.id === entry.id);
    if ((entry.payment_id || entry.expense_id) && !wrongRefund) throw httpError(409, 'This entry comes from a payment or an expense. Please change it there, the cash book follows.');
    if (entry.kind === 'count') throw httpError(409, 'A cash count is not corrected. Please count again.');
    if (entry.reverses_id || (await t.get('SELECT 1 AS x FROM cash_entries WHERE reverses_id=?', entry.id))) {
      throw httpError(409, 'This entry has already been corrected.');
    }
    const reason = readNote(b.reason);
    if (!reason) throw httpError(400, 'Please give a reason for the correction.');
    if (wrongRefund) {
      const undo = await undoMisbooked(t, company, entry, reason);
      const refund = { date: undo.date || day(entry.entry_date), kind: 'refund', amount: -entry.amount, reference: entry.reference, note: entry.note, payment_id: entry.payment_id };
      return appendAll(t, company, userId, [...undo.entries, refund]);
    }
    const opening = entry.kind === 'opening';
    const amount = !opening && (b.amount === undefined || b.amount === null || b.amount === '') ? 0 : readAmount(b.amount, { zero: true });
    if (amount === Math.abs(entry.amount)) throw httpError(400, 'The amount has not changed.');
    const date = periodLocked(company, day(entry.entry_date)) ? businessToday() : day(entry.entry_date);
    assertDay(company, date);
    /** @type {Parameters<typeof append>[3][]} */
    const entries = [reversalOf(entry, date, reason)];
    if (amount || opening) entries.push({ date, kind: entry.kind, amount: opening ? amount : amount * MANUAL[entry.kind], reference: entry.reference, note: entry.note });
    return appendAll(t, company, userId, entries);
  });
}

async function currentBalance(q, companyId) {
  return round((await q.get('SELECT COALESCE(SUM(amount),0) AS s FROM cash_entries WHERE company_id=?', companyId)).s);
}

/** Month (YYYY-MM) or year (YYYY) as the first and last day. */
function periodOf(value) {
  const m = /^(20\d\d)(?:-(0[1-9]|1[0-2]))?$/.exec(String(value));
  if (!m) throw httpError(400, 'Invalid period (YYYY-MM or YYYY).');
  if (!m[2]) return { from: `${m[1]}-01-01`, to: `${m[1]}-12-31` };
  return { from: `${m[0]}-01`, to: new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).toISOString().slice(0, 10) };
}

/** Entries of a time span with the running balance since the start. */
async function entriesBetween(q, companyId, from, to) {
  const entries = await q.all(
    `SELECT * FROM (
       SELECT e.id, e.seq, e.entry_date, e.recorded_on, e.kind, e.amount, e.counted, e.reference, e.note, e.payment_id, e.expense_id,
              e.reverses_id, o.seq AS reverses_seq, r.seq AS reversed_by_seq, u.name AS user_name,
              SUM(e.amount) OVER (ORDER BY e.entry_date, e.seq) AS balance
       FROM cash_entries e
       LEFT JOIN cash_entries o ON o.id=e.reverses_id
       LEFT JOIN cash_entries r ON r.reverses_id=e.id
       LEFT JOIN users u ON u.id=e.created_by
       WHERE e.company_id=? AND e.entry_date <= ?) x
     WHERE entry_date >= ? ORDER BY entry_date, seq`,
    companyId, to, from
  );
  return entries.map((e) => ({ ...e, balance: round(e.balance) }));
}

/** Kinds of entries in the CSV file, German and English. */
const KIND_NAMES = {
  opening: ['Anfangsbestand', 'Opening balance'],
  payment: ['Zahlung', 'Payment'],
  refund: ['Rückzahlung', 'Refund'],
  expense: ['Ausgabe', 'Expense'],
  private_in: ['Privateinlage', 'Private deposit'],
  private_out: ['Privatentnahme', 'Private withdrawal'],
  bank_in: ['Abhebung von der Bank', 'Cash from the bank'],
  bank_out: ['Einzahlung auf die Bank', 'Cash to the bank'],
  count: ['Kassensturz', 'Cash count'],
};
const fixed = (n) => (n === null ? '' : n.toFixed(2));
const COLUMNS = [
  { de: 'Nr.', en: 'No.', value: (r) => r.seq },
  { de: 'Datum', en: 'Date', value: (r) => r.entry_date },
  { de: 'Art', en: 'Type', value: (r, en) => KIND_NAMES[r.kind][en ? 1 : 0] },
  { de: 'Beleg', en: 'Document', value: (r) => r.reference },
  { de: 'Text', en: 'Text', value: (r) => r.note },
  { de: 'Einnahme', en: 'Received', value: (r) => (r.amount > 0 ? fixed(r.amount) : '') },
  { de: 'Ausgabe', en: 'Paid out', value: (r) => (r.amount < 0 ? fixed(-r.amount) : '') },
  { de: 'Bestand', en: 'Balance', value: (r) => fixed(r.balance) },
  { de: 'Gezählt', en: 'Counted', value: (r) => fixed(r.counted) },
  { de: 'Gegenbuchung zu Nr.', en: 'Reverses no.', value: (r) => r.reverses_seq ?? '' },
  { de: 'Erfasst am', en: 'Recorded on', value: (r) => r.recorded_on },
  { de: 'Erfasst von', en: 'Recorded by', value: (r) => r.user_name || '' },
];

/** Entries as CSV, headings in German or English. @param {any[]} entries @param {boolean} en */
const entriesCsv = (entries, en) => toCsv(COLUMNS.map((c) => ({ label: en ? c.en : c.de, value: (r) => c.value(r, en) })), entries);

/** Entries of a month or year with running balance, opening and closing balance. */
async function report(company, period) {
  const { from, to } = periodOf(period);
  const entries = await entriesBetween(db, company.id, from, to);
  const before = await db.get('SELECT COALESCE(SUM(amount),0) AS s FROM cash_entries WHERE company_id=? AND entry_date < ?', company.id, from);
  const sum = (sign) => round(entries.reduce((s, e) => s + (Math.sign(e.amount) === sign ? e.amount : 0), 0));
  const opening = round(before.s);
  return {
    period: String(period), from, to,
    start: company.cash_book_start ? day(company.cash_book_start) : null,
    currency: company.currency,
    current_balance: await currentBalance(db, company.id),
    opening, received: sum(1), paid_out: round(-sum(-1)), closing: round(opening + sum(1) + sum(-1)),
    misbooked: await misbooked(db, company.id),
    entries,
  };
}

module.exports = { MANUAL, isStarted, misbooked, lockCompany, paymentState, syncPayment, syncInvoice, syncExpense, start, addManual, addCount, correct, report, entriesBetween, entriesCsv, periodOf, fromPayment, fromExpense };
