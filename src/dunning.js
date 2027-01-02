'use strict';

const db = require('./db');
const { round, openAmount, businessToday, addDays, periodLocked } = require('./utils');
const { feeTotal } = require('./cashDiscount');
const { DUNNING_FEE_ITEM } = require('./taxReport');
const { getTemplate, render, buildContext, sendMail, fmtMoney, fmtDate, mailLocale } = require('./mailer');
const { recalcInvoicePayment, getInvoice } = require('./documents');
const { log } = require('./utils');
const { PAYABLE } = require('./invoiceAmounts');
const { delivered } = require('./mailCauses');
const { mayRetry } = require('./mailFailures');

const DEFAULT_LEVELS = [
  { level: 1, days_after_due: 14, fee: 0 },
  { level: 2, days_after_due: 30, fee: 5 },
  { level: 3, days_after_due: 45, fee: 10 },
];

async function getLevels(companyId) {
  const rows = await db.all('SELECT * FROM reminder_levels WHERE company_id=? ORDER BY level', companyId);
  return rows.length ? rows : DEFAULT_LEVELS.map((l) => ({ ...l, company_id: companyId }));
}

function dayDiff(fromIso, toIso) {
  return Math.round((Date.parse(String(toIso).slice(0, 10)) - Date.parse(String(fromIso).slice(0, 10))) / 86400000);
}

// Prefers the days calculated in SQL (against the same business date), so that filter and display agree.
function daysOverdue(invoice, now = new Date()) {
  if (invoice.days_overdue != null) return Number(invoice.days_overdue);
  if (!invoice.due_date) return 0;
  return dayDiff(invoice.due_date, businessToday(now));
}

/**
 * Default interest: principal × rate (% p.a.) × days / 365. Callers pass `openPrincipal()`, not the open amount: dunning fees bear no
 * interest here.
 */
function computeInterest(principal, ratePercent, days) {
  const rate = Number(ratePercent) || 0;
  const d = Number(days) || 0;
  if (rate <= 0 || d <= 0 || !(Number(principal) > 0)) return 0;
  return round((Number(principal) * rate * d) / 100 / 365);
}

/**
 * What the client still owes for the supply itself, without dunning fees. `invoice.balance` is the open amount less credit notes, as
 * `owedInvoices()` returns it.
 *
 * Part payments and credit notes cover the principal first and a dunning fee last, as in the tax reports (`splitPaid()`). § 367 (1) BGB (read
 * 2027-01-02, https://www.gesetze-im-internet.de/bgb/__367.html) would count a payment towards costs first, then interest, then the
 * principal. Belegbaum deliberately does not, in favour of the client: that order only holds for costs the client really owes, which a
 * flat fee often is not, and not for what was paid before the fee; the program knows neither this nor what the client specified with the
 * payment (§ 367 (2)). The principal is therefore never too high, and the interest is at most too low by that on the fee.
 *
 * A fee that a credit note has taken back is no longer open. Only credit notes that reduce `balance` count (see `PAYABLE`).
 */
async function openPrincipal(invoice) {
  const { fees } = await db.get(
    `SELECT COALESCE(SUM(CASE WHEN d.id=i.id THEN ii.line_total ELSE -ii.line_total END), 0) AS fees
       FROM invoices i
       JOIN invoices d ON d.company_id=i.company_id AND (d.id=i.id OR (d.credit_for_invoice_id=i.id AND d.invoice_type='credit'
         AND d.status NOT IN ('draft','cancelled','paid') AND d.balance > 0 AND d.currency=i.currency))
       JOIN invoice_items ii ON ii.invoice_id=d.id AND ${DUNNING_FEE_ITEM}
      WHERE i.id=? AND i.company_id=?`,
    invoice.id,
    invoice.company_id
  );
  return round(Math.max(0, Number(invoice.balance) - Math.max(0, Number(fees))));
}

/** Interest for a reminder sent now. Preview and mail both take it from here, so they name the same amount. */
const interestFor = async (company, invoice) =>
  Number(company.dunning_interest_rate) > 0 ? computeInterest(await openPrincipal(invoice), company.dunning_interest_rate, daysOverdue(invoice)) : 0;

/** The fee a delivered reminder of this level adds to the invoice: none in a locked period, because it changes the invoice amount (GoBD). */
const feeFor = (company, invoice, level) => (Number(level.fee) > 0 && !periodLocked(company, invoice.invoice_date) ? Number(level.fee) : 0);

/** Days until the due date (positive = in the future). */
function daysUntil(dateStr, now = new Date()) {
  if (!dateStr) return 0;
  return dayDiff(businessToday(now), dateStr);
}

/**
 * Determines the next dunning level due for an invoice (or null). For a legacy invoice the days count from the take-over at the
 * earliest: which reminders the other program sent is unknown, and an import must not send the last level to every old client.
 */
async function nextLevelFor(invoice, levels) {
  const overdue = daysOverdue(invoice);
  if (overdue <= 0) return null;
  const waiting = invoice.is_legacy ? Math.min(overdue, dayDiff(invoice.legacy_since, businessToday())) : overdue;
  // Reminders that were not delivered do not count – the level is tried again in the next run
  const sent = await db.all("SELECT level FROM invoice_reminders WHERE invoice_id=? AND status<>'failed'", invoice.id);
  const sentLevels = new Set(sent.map((s) => s.level));
  let candidate = null;
  for (const l of levels) {
    if (waiting >= l.days_after_due && !sentLevels.has(l.level)) candidate = l;
  }
  return candidate;
}

/**
 * Invoices with a due date on which the client still owes something. `balance` is what the client owes, i.e. less credit notes
 * (`PAYABLE`): the lists, the mails and the default interest all name this amount.
 * @param {number} companyId
 * @param {string} where further condition on `i` (invoice) and `d.today`
 * @param {...any} params
 */
async function owedInvoices(companyId, where, ...params) {
  const rows = await db.all(
    `SELECT * FROM (
       SELECT i.*, c.name AS client_name, (d.today - i.due_date) AS days_overdue, ${PAYABLE} AS payable
       FROM invoices i JOIN clients c ON c.id=i.client_id CROSS JOIN (SELECT ?::date AS today) d
       WHERE i.company_id=? AND i.balance > 0 AND i.due_date IS NOT NULL AND ${where}
     ) owed WHERE payable > 0 ORDER BY due_date, id`,
    businessToday(),
    companyId,
    ...params
  );
  return rows.map(({ payable, ...inv }) => ({ ...inv, balance: payable }));
}

/** One invoice for a single dunning letter, or `null` if the client owes nothing on it. */
async function owedInvoice(companyId, id) {
  return (await owedInvoices(companyId, 'i.id=?', id))[0] || null;
}

/** Determines all invoices that can be dunned (without sending). */
async function preview(company) {
  const levels = await getLevels(company.id);
  const invoices = await owedInvoices(company.id, 'i.due_date < d.today');
  const result = [];
  for (const inv of invoices) {
    const level = await nextLevelFor(inv, levels);
    if (level) {
      result.push({ invoice: inv, level: { ...level, fee: feeFor(company, inv, level) }, days_overdue: daysOverdue(inv), interest: await interestFor(company, inv) });
    }
  }
  return result;
}

/** Determines invoices that fall due in the next days (reminder before the due date). */
async function previewBeforeDue(company) {
  if (!company || !company.reminder_before_enabled) return [];
  const days = Number(company.reminder_before_days) || 3;
  const invoices = await owedInvoices(company.id, 'i.due_date >= d.today AND i.due_date <= d.today + ?::int', days);
  const result = [];
  for (const inv of invoices) {
    const already = await db.get("SELECT id FROM invoice_reminders WHERE invoice_id=? AND level=0 AND status<>'failed' LIMIT 1", inv.id);
    if (!already) result.push({ invoice: inv, days_until_due: 0 - Number(inv.days_overdue) });
  }
  return result;
}

/**
 * The reminder that would go out for an invoice now, or `null`: the dunning level due, or before the due date the reminder (level 0) if it is
 * switched on and has not gone out.
 * @returns {Promise<{ invoice: any, level: any } | null>}
 */
async function dueReminder(company, invoiceId) {
  const invoice = await owedInvoice(company.id, invoiceId);
  if (!invoice) return null;
  const level = await nextLevelFor(invoice, await getLevels(company.id));
  if (level) return { invoice, level: { ...level, fee: feeFor(company, invoice, level) } };
  return (await previewBeforeDue(company)).some((x) => x.invoice.id === invoice.id) ? { invoice, level: { level: 0, fee: 0 } } : null;
}

/**
 * Claims a level before sending (unique index per invoice and level): parallel runs do not send twice.
 * @returns {Promise<any>} nothing if the level has already been sent or is being sent
 */
const claimLevel = (company, invoice, level, interest, to) =>
  db.get(
    `INSERT INTO invoice_reminders (company_id, invoice_id, level, fee, interest, to_email, status) VALUES (?,?,?,0,?,?,'sending')
     ON CONFLICT (invoice_id, level) WHERE status NOT IN ('failed','duplicate') DO NOTHING RETURNING id`,
    company.id,
    invoice.id,
    level,
    interest,
    to
  );

/** A reminder that nobody received has failed, also without a mail server: its level stays due. */
const reminderStatus = (mail) => (delivered(mail.status) ? 'sent' : 'failed');

/** Sends a payment reminder before the due date (level 0). */
async function sendPreDueReminder(company, invoice) {
  const client = await db.get('SELECT * FROM clients WHERE id=?', invoice.client_id);
  const tpl = await getTemplate(company.id, 'reminder_before', company.locale);
  const cur = invoice.currency || company.currency;
  const loc = company.locale;
  const ctx = buildContext(
    company,
    client,
    { ...invoice, balance: fmtMoney(invoice.balance, cur, loc), total: fmtMoney(invoice.total, cur, loc), due_date: fmtDate(invoice.due_date, loc) },
    { kind: 'invoice' }
  );
  const to = String(client?.email || '').trim();
  const claim = await claimLevel(company, invoice, 0, 0, to);
  if (!claim) return { invoice_id: invoice.id, status: 'skipped' };
  const mail = await sendMail(company, {
    to,
    subject: render(tpl.subject, ctx),
    text: render(tpl.body, ctx),
    entity: 'invoice',
    entityId: invoice.id,
    kind: 'reminder_before',
    level: 0,
  });
  await db.run('UPDATE invoice_reminders SET status=? WHERE id=?', reminderStatus(mail), claim.id);
  await log(company.id, null, 'invoice', invoice.id, 'reminder_before', `Zahlungserinnerung für ${invoice.number} ${delivered(mail.status) ? 'versendet' : 'nicht versendet'} (${mail.status})`);
  return { invoice_id: invoice.id, status: mail.status, error: mail.message };
}

const undelivered = (r) => r?.status === 'failed' || r?.status === 'simulated';

/** Result of a run; `failed` of the `count` reminders did not go out. */
const runResult = (list, results) => ({ count: results.length, failed: results.filter(undelivered).length, items: results, remaining: list.length - results.length });

/** Leaves out what an automatic run should not try again yet. */
async function retryable(company, list, kind, levelOf) {
  const out = [];
  for (const x of list) if (await mayRetry(company.id, x.invoice.id, kind, levelOf(x))) out.push(x);
  return out;
}

/**
 * Runs the reminders before the due date. `automatic`: run of the scheduler, which does not repeat every failure at once.
 * @param {any} company
 * @param {{ automatic?: boolean, maxPerRun?: number, deadlineMs?: number }} [opts]
 */
async function runBeforeDue(company, { automatic = false, ...budget } = {}) {
  let list = await previewBeforeDue(company);
  if (automatic) list = await retryable(company, list, 'reminder_before', () => 0);
  return runResult(list, await sendBudgeted(list, budget, (x) => sendPreDueReminder(company, x.invoice)));
}

/** After this many failed mails in a row a run aborts (mail server apparently out of order). */
const MAX_FAILED_IN_ROW = 3;

/**
 * Sends the list in order within a budget: at most `maxPerRun` mails, until `deadlineMs` has passed, and only until
 * `MAX_FAILED_IN_ROW` mails in a row fail. The rest stays due and comes in the next run.
 * This way a slow or malicious mail server of one company does not hold up the scheduler for the other companies.
 * @template T
 * @param {T[]} list
 * @param {{ maxPerRun?: number, deadlineMs?: number }} budget
 * @param {(x: T) => Promise<any>} send
 */
async function sendBudgeted(list, { maxPerRun = Infinity, deadlineMs = Infinity } = {}, send) {
  const stopAt = Date.now() + deadlineMs;
  const results = [];
  let failedInRow = 0;
  for (const x of list) {
    if (results.length >= maxPerRun || Date.now() > stopAt || failedInRow >= MAX_FAILED_IN_ROW) break;
    const r = await send(x);
    failedInRow = undelivered(r) ? failedInRow + 1 : 0;
    results.push(r);
  }
  return results;
}

/**
 * Adds a dunning fee as an item (in the company language, like the PDF) and to the totals. Everything else stays as it was issued:
 * a legacy invoice or one up to version 0.13.1 may have been rounded differently.
 */
async function addFee(invoiceId, fee, locale = 'de') {
  if (!fee || fee <= 0) return;
  const inv = await db.get('SELECT * FROM invoices WHERE id=?', invoiceId);
  if (!inv) return;
  const items = await db.all('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort_order', invoiceId);
  const label = mailLocale(locale) === 'en' ? 'Dunning fee' : 'Mahngebühr';
  const item = { description: `${label} (${fmtDate(businessToday(), locale)})`, line_total: round(fee), tax_rate: 0, discount_exempt: true };
  const total = round(inv.total + item.line_total);
  await db.run(
    `UPDATE invoices SET subtotal=?, total=?, balance=?, cash_discount_exempt=?, updated_at=now() WHERE id=?`,
    round(inv.subtotal + item.line_total),
    total,
    openAmount({ ...inv, total }),
    feeTotal([...items, item]),
    invoiceId
  );
  await db.run(
    `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, tax_rate, discount, line_total, sort_order, discount_exempt)
     VALUES (?,?,1,?,0,0,?,?,true)`,
    invoiceId,
    item.description,
    item.line_total,
    item.line_total,
    items.reduce((max, it) => Math.max(max, Number(it.sort_order) + 1), 0)
  );
  await recalcInvoicePayment(invoiceId);
}

/** Sends a dunning letter for an invoice. */
async function sendReminder(company, invoice, level) {
  const client = await db.get('SELECT * FROM clients WHERE id=?', invoice.client_id);
  const kind = `reminder${Math.min(level.level, 3)}`;
  const tpl = await getTemplate(company.id, kind, company.locale);
  const cur = invoice.currency || company.currency;
  const loc = company.locale;
  const en = mailLocale(loc) === 'en';
  const interest = await interestFor(company, invoice);
  const levelFee = feeFor(company, invoice, level);
  const feeMoney = fmtMoney(levelFee, cur, loc);
  // Sentence for the default templates: empty if this reminder adds no fee
  const feeText = en ? ` A dunning fee of ${feeMoney} applies.` : ` Es fällt eine Mahngebühr von ${feeMoney} an.`;
  const rateText = (Number(company.dunning_interest_rate) || 0).toLocaleString(en ? 'en-US' : 'de-DE', { maximumFractionDigits: 2 });
  const interestMoney = fmtMoney(interest, cur, loc);
  // Sentence for the default templates: empty as long as there is no default interest
  const interestText = en
    ? ` In addition, we charge default interest of ${interestMoney} (${rateText} % p.a. to date).`
    : ` Zusätzlich berechnen wir Verzugszinsen von ${interestMoney} (${rateText} % p. a. bis heute).`;
  const ctx = buildContext(company, client, { ...invoice, balance: fmtMoney(invoice.balance, cur, loc), total: fmtMoney(invoice.total, cur, loc) }, {
    kind: 'invoice',
    new_due_date: addDays(businessToday(), 10),
    reminder: {
      fee: feeMoney,
      fee_text: levelFee > 0 ? feeText : '',
      interest: interestMoney,
      interest_rate: rateText,
      interest_text: interest > 0 ? interestText : '',
    },
  });
  const subject = render(tpl.subject, ctx);
  const body = render(tpl.body, ctx);
  const to = String(client?.email || '').trim();
  const claim = await claimLevel(company, invoice, level.level, interest, to);
  if (!claim) return { invoice_id: invoice.id, level: level.level, status: 'skipped', fee: 0, interest };
  const mail = await sendMail(company, { to, subject, text: body, entity: 'invoice', entityId: invoice.id, kind: 'reminder', level: level.level });
  // Fee only for a delivered reminder
  const arrived = delivered(mail.status);
  const fee = arrived ? levelFee : 0;
  if (fee > 0) await addFee(invoice.id, fee, company.locale);
  await db.run('UPDATE invoice_reminders SET status=?, fee=? WHERE id=?', reminderStatus(mail), fee, claim.id);
  await log(company.id, null, 'invoice', invoice.id, 'reminded', `Mahnstufe ${level.level} für ${invoice.number} ${arrived ? 'versendet' : 'nicht versendet'} (${mail.status})`);
  if (fee > 0) {
    const archive = require('./archive');
    await archive.archiveDocument(company, 'invoice', await getInvoice(company.id, invoice.id), null).catch((e) => console.error('GoBD archiving:', e.message));
  }
  return { invoice_id: invoice.id, level: level.level, status: mail.status, error: mail.message, fee, interest };
}

/**
 * Executes the dunning run (or simulates it). `maxPerRun`/`deadlineMs` limit the run (see `sendBudgeted`);
 * `remaining` names the reminders that wait for the next run.
 * @param {any} company
 * @param {{ dryRun?: boolean, automatic?: boolean, maxPerRun?: number, deadlineMs?: number }} [opts] `automatic`: see `runBeforeDue`
 */
async function run(company, { dryRun = false, automatic = false, ...budget } = {}) {
  let list = await preview(company);
  if (automatic) list = await retryable(company, list, 'reminder', (x) => x.level.level);
  if (dryRun) return { dry_run: true, count: list.length, items: list.map((x) => ({ number: x.invoice.number, level: x.level.level, days_overdue: x.days_overdue, interest: x.interest })) };
  const results = await sendBudgeted(list, budget, (x) => sendReminder(company, x.invoice, x.level));
  return { dry_run: false, ...runResult(list, results) };
}

module.exports = { MAX_FAILED_IN_ROW, sendBudgeted, DEFAULT_LEVELS, getLevels, owedInvoice, dueReminder, preview, previewBeforeDue, run, runBeforeDue, sendReminder, sendPreDueReminder, addFee, computeInterest, openPrincipal, daysOverdue, daysUntil, businessToday, nextLevelFor };
