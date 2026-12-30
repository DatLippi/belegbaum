'use strict';

const db = require('./db');
const { calculateTotals, round, openAmount, businessToday, addDays, periodLocked } = require('./utils');
const { feeTotal } = require('./cashDiscount');
const { getTemplate, render, buildContext, sendMail, fmtMoney, fmtDate, mailLocale } = require('./mailer');
const { recalcInvoicePayment, getInvoice } = require('./documents');
const { log } = require('./utils');
const { PAYABLE } = require('./invoiceAmounts');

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
 * Default interest on the open principal: balance × rate (% p.a.) × days / 365.
 * Dunning fees are not part of the interest base.
 */
function computeInterest(balance, ratePercent, days) {
  const rate = Number(ratePercent) || 0;
  const d = Number(days) || 0;
  if (rate <= 0 || d <= 0 || !(Number(balance) > 0)) return 0;
  return round((Number(balance) * rate * d) / 100 / 365);
}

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
      const days = daysOverdue(inv);
      result.push({ invoice: inv, level, days_overdue: days, interest: computeInterest(inv.balance, company.dunning_interest_rate, days) });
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
    const already = await db.get('SELECT id FROM invoice_reminders WHERE invoice_id=? AND level=0 LIMIT 1', inv.id);
    if (!already) result.push({ invoice: inv, days_until_due: 0 - Number(inv.days_overdue) });
  }
  return result;
}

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
  const mail = await sendMail(company, {
    to: client?.email || '',
    subject: render(tpl.subject, ctx),
    text: render(tpl.body, ctx),
    entity: 'invoice',
    entityId: invoice.id,
  });
  await db.run(
    `INSERT INTO invoice_reminders (company_id, invoice_id, level, fee, to_email, status) VALUES (?,?,?,?,?,?)`,
    company.id,
    invoice.id,
    0,
    0,
    client?.email || '',
    mail.status
  );
  await log(company.id, null, 'invoice', invoice.id, 'reminder_before', `Zahlungserinnerung für ${invoice.number} versendet (${mail.status})`);
  return { invoice_id: invoice.id, status: mail.status };
}

/** Runs the reminders before the due date. */
async function runBeforeDue(company, budget = {}) {
  const list = await previewBeforeDue(company);
  const results = await sendBudgeted(list, budget, (x) => sendPreDueReminder(company, x.invoice));
  return { count: results.length, items: results, remaining: list.length - results.length };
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
    failedInRow = r && r.status === 'failed' ? failedInRow + 1 : 0;
    results.push(r);
  }
  return results;
}

/** Adds a dunning fee as an item (in the company language, like the PDF) and recalculates the totals. */
async function addFee(invoiceId, fee, locale = 'de') {
  if (!fee || fee <= 0) return;
  const inv = await db.get('SELECT * FROM invoices WHERE id=?', invoiceId);
  if (!inv) return;
  const items = await db.all('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort_order', invoiceId);
  const mapped = items.map((it) => ({
    product_id: it.product_id,
    description: it.description,
    quantity: it.quantity,
    unit_price: it.unit_price,
    tax_rate: it.tax_rate,
    discount: it.discount,
    // Keeps the deduction of a deposit out of the document discount
    deposit_invoice_id: it.deposit_invoice_id,
    discount_exempt: it.discount_exempt,
  }));
  const label = mailLocale(locale) === 'en' ? 'Dunning fee' : 'Mahngebühr';
  mapped.push({ description: `${label} (${fmtDate(businessToday(), locale)})`, quantity: 1, unit_price: fee, tax_rate: 0, discount: 0, discount_exempt: true });
  const calc = calculateTotals(mapped, inv.discount, inv.is_amount_discount);
  // The amounts of a legacy invoice are those of the original, which may have been rounded differently
  if (inv.is_legacy) Object.assign(calc, { subtotal: round(inv.subtotal + fee), tax_total: inv.tax_total, total: round(inv.total + fee) });
  await db.run(
    `UPDATE invoices SET subtotal=?, discount_total=?, tax_total=?, total=?, balance=?, cash_discount_exempt=?, updated_at=now() WHERE id=?`,
    calc.subtotal,
    calc.discount_total,
    calc.tax_total,
    calc.total,
    openAmount({ ...inv, total: calc.total }),
    feeTotal(calc.items),
    invoiceId
  );
  await db.run(`DELETE FROM invoice_items WHERE invoice_id=?`, invoiceId);
  let order = 0;
  for (const it of calc.items) {
    await db.run(
      `INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price, tax_rate, discount, line_total, sort_order, deposit_invoice_id, discount_exempt)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      invoiceId,
      it.product_id || null,
      it.description || '',
      it.quantity,
      it.unit_price,
      it.tax_rate,
      it.discount,
      it.line_total,
      order++,
      it.deposit_invoice_id || null,
      it.discount_exempt === true
    );
  }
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
  const interest = computeInterest(invoice.balance, company.dunning_interest_rate, daysOverdue(invoice));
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
      fee: fmtMoney(level.fee, cur, loc),
      interest: interestMoney,
      interest_rate: rateText,
      interest_text: interest > 0 ? interestText : '',
    },
  });
  const subject = render(tpl.subject, ctx);
  const body = render(tpl.body, ctx);
  const to = String(client?.email || '').trim();
  // Claim the level before sending (unique index per invoice+level): parallel runs do not send twice
  const claim = await db.get(
    `INSERT INTO invoice_reminders (company_id, invoice_id, level, fee, interest, to_email, status) VALUES (?,?,?,0,?,?,'sending')
     ON CONFLICT (invoice_id, level) WHERE status NOT IN ('failed','duplicate') DO NOTHING RETURNING id`,
    company.id,
    invoice.id,
    level.level,
    interest,
    to
  );
  if (!claim) return { invoice_id: invoice.id, level: level.level, status: 'skipped', fee: 0, interest };
  const mail = to
    ? await sendMail(company, { to, subject, text: body, entity: 'invoice', entityId: invoice.id })
    : { status: 'failed', error: 'No email address' };
  // Fee only for a delivered reminder and only in an open period (it changes the invoice amount, GoBD)
  const delivered = mail.status !== 'failed';
  const fee = delivered && Number(level.fee) > 0 && !periodLocked(company, invoice.invoice_date) ? Number(level.fee) : 0;
  if (fee > 0) await addFee(invoice.id, fee, company.locale);
  await db.run('UPDATE invoice_reminders SET status=?, fee=? WHERE id=?', mail.status, fee, claim.id);
  await log(company.id, null, 'invoice', invoice.id, 'reminded', `Mahnstufe ${level.level} für ${invoice.number} versendet (${mail.status})`);
  if (fee > 0) {
    const archive = require('./archive');
    await archive.archiveDocument(company, 'invoice', await getInvoice(company.id, invoice.id), null).catch((e) => console.error('GoBD archiving:', e.message));
  }
  return { invoice_id: invoice.id, level: level.level, status: mail.status, fee, interest };
}

/**
 * Executes the dunning run (or simulates it). `maxPerRun`/`deadlineMs` limit the run (see `sendBudgeted`);
 * `remaining` names the reminders that wait for the next run.
 * @param {any} company
 * @param {{ dryRun?: boolean, maxPerRun?: number, deadlineMs?: number }} [opts]
 */
async function run(company, { dryRun = false, ...budget } = {}) {
  const list = await preview(company);
  if (dryRun) return { dry_run: true, count: list.length, items: list.map((x) => ({ number: x.invoice.number, level: x.level.level, days_overdue: x.days_overdue, interest: x.interest })) };
  const results = await sendBudgeted(list, budget, (x) => sendReminder(company, x.invoice, x.level));
  return { dry_run: false, count: results.length, items: results, remaining: list.length - results.length };
}

module.exports = { MAX_FAILED_IN_ROW, sendBudgeted, DEFAULT_LEVELS, getLevels, owedInvoice, preview, previewBeforeDue, run, runBeforeDue, sendReminder, sendPreDueReminder, addFee, computeInterest, daysOverdue, daysUntil, businessToday, nextLevelFor };
