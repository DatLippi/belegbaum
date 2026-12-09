'use strict';

const db = require('./db');
const { calculateTotals, round, businessToday, addDays, periodLocked } = require('./utils');
const { getTemplate, render, buildContext, sendMail, fmtMoney, fmtDate, mailLocale } = require('./mailer');
const { recalcInvoicePayment, getInvoice } = require('./documents');
const { log } = require('./utils');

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

// Bevorzugt die per SQL berechneten Tage (gegen dasselbe Geschäftsdatum), damit Filter und Anzeige übereinstimmen.
function daysOverdue(invoice, now = new Date()) {
  if (invoice.days_overdue != null) return Number(invoice.days_overdue);
  if (!invoice.due_date) return 0;
  return dayDiff(invoice.due_date, businessToday(now));
}

/**
 * Verzugszinsen auf die offene Hauptforderung: Saldo × Satz (% p. a.) × Tage / 365.
 * Mahngebühren sind nicht Teil der Zinsbasis.
 */
function computeInterest(balance, ratePercent, days) {
  const rate = Number(ratePercent) || 0;
  const d = Number(days) || 0;
  if (rate <= 0 || d <= 0 || !(Number(balance) > 0)) return 0;
  return round((Number(balance) * rate * d) / 100 / 365);
}

/** Tage bis zur Fälligkeit (positiv = in der Zukunft). */
function daysUntil(dateStr, now = new Date()) {
  if (!dateStr) return 0;
  return dayDiff(businessToday(now), dateStr);
}

/** Ermittelt für eine Rechnung die nächste fällige Mahnstufe (oder null). */
async function nextLevelFor(invoice, levels) {
  const overdue = daysOverdue(invoice);
  if (overdue <= 0) return null;
  // Nicht zugestellte Mahnungen zählen nicht – die Stufe wird beim nächsten Lauf erneut versucht
  const sent = await db.all("SELECT level FROM invoice_reminders WHERE invoice_id=? AND status<>'failed'", invoice.id);
  const sentLevels = new Set(sent.map((s) => s.level));
  let candidate = null;
  for (const l of levels) {
    if (overdue >= l.days_after_due && !sentLevels.has(l.level)) candidate = l;
  }
  return candidate;
}

/** Ermittelt alle mahnfähigen Rechnungen (ohne zu versenden). */
async function preview(company) {
  const levels = await getLevels(company.id);
  const invoices = await db.all(
    `SELECT i.*, c.name AS client_name, (d.today - i.due_date) AS days_overdue
     FROM invoices i JOIN clients c ON c.id=i.client_id CROSS JOIN (SELECT ?::date AS today) d
     WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled','paid') AND i.balance > 0
     AND COALESCE(i.invoice_type,'invoice') = 'invoice'
     AND i.due_date IS NOT NULL AND i.due_date < d.today ORDER BY i.due_date`,
    businessToday(),
    company.id
  );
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

/** Ermittelt Rechnungen, die in den nächsten Tagen fällig werden (Erinnerung vor Fälligkeit). */
async function previewBeforeDue(company) {
  if (!company || !company.reminder_before_enabled) return [];
  const days = Number(company.reminder_before_days) || 3;
  const invoices = await db.all(
    `SELECT i.*, c.name AS client_name, (i.due_date - d.today) AS days_until_due
     FROM invoices i JOIN clients c ON c.id=i.client_id CROSS JOIN (SELECT ?::date AS today) d
     WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled','paid') AND i.balance > 0
     AND i.due_date IS NOT NULL AND i.due_date >= d.today AND i.due_date <= d.today + ?::int
     ORDER BY i.due_date`,
    businessToday(),
    company.id,
    days
  );
  const result = [];
  for (const inv of invoices) {
    const already = await db.get('SELECT id FROM invoice_reminders WHERE invoice_id=? AND level=0 LIMIT 1', inv.id);
    if (!already) result.push({ invoice: inv, days_until_due: Number(inv.days_until_due) });
  }
  return result;
}

/** Versendet eine Zahlungserinnerung vor Fälligkeit (level 0). */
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

/** Führt die Erinnerungen vor Fälligkeit aus. */
async function runBeforeDue(company, budget = {}) {
  const list = await previewBeforeDue(company);
  const results = await sendBudgeted(list, budget, (x) => sendPreDueReminder(company, x.invoice));
  return { count: results.length, items: results, remaining: list.length - results.length };
}

/** Nach so vielen fehlgeschlagenen Mails in Folge bricht ein Lauf ab (Mailserver offenbar gestört). */
const MAX_FAILED_IN_ROW = 3;

/**
 * Versendet die Liste der Reihe nach innerhalb eines Budgets: höchstens `maxPerRun` Mails, bis `deadlineMs` vergangen
 * ist, und nur bis `MAX_FAILED_IN_ROW` Mails in Folge scheitern. Der Rest bleibt fällig und kommt im nächsten Lauf.
 * So hält ein langsamer oder böswilliger Mailserver einer Firma den Scheduler der übrigen Firmen nicht auf.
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

/** Fügt eine Mahngebühr als Position (in der Firmensprache, wie das PDF) hinzu und berechnet die Summen neu. */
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
  }));
  const label = mailLocale(locale) === 'en' ? 'Dunning fee' : 'Mahngebühr';
  mapped.push({ description: `${label} (${fmtDate(businessToday(), locale)})`, quantity: 1, unit_price: fee, tax_rate: 0, discount: 0 });
  const calc = calculateTotals(mapped, inv.discount, inv.is_amount_discount);
  await db.run(
    `UPDATE invoices SET subtotal=?, discount_total=?, tax_total=?, total=?, balance=?, updated_at=now() WHERE id=?`,
    calc.subtotal,
    calc.discount_total,
    calc.tax_total,
    calc.total,
    round(calc.total - inv.amount_paid),
    invoiceId
  );
  await db.run(`DELETE FROM invoice_items WHERE invoice_id=?`, invoiceId);
  let order = 0;
  for (const it of calc.items) {
    await db.run(
      `INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price, tax_rate, discount, line_total, sort_order)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      invoiceId,
      it.product_id || null,
      it.description || '',
      it.quantity,
      it.unit_price,
      it.tax_rate,
      it.discount,
      it.line_total,
      order++
    );
  }
  await recalcInvoicePayment(invoiceId);
}

/** Versendet eine Mahnung für eine Rechnung. */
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
  // Satz für die Standardvorlagen: leer, solange keine Verzugszinsen anfallen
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
  // Stufe vor dem Versand beanspruchen (eindeutiger Index je Rechnung+Stufe): parallele Läufe senden nicht doppelt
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
    : { status: 'failed', error: 'Keine E-Mail-Adresse' };
  // Gebühr nur für eine zugestellte Mahnung und nur in offener Periode (sie ändert den Rechnungsbetrag, GoBD)
  const delivered = mail.status !== 'failed';
  const fee = delivered && Number(level.fee) > 0 && !periodLocked(company, invoice.invoice_date) ? Number(level.fee) : 0;
  if (fee > 0) await addFee(invoice.id, fee, company.locale);
  await db.run('UPDATE invoice_reminders SET status=?, fee=? WHERE id=?', mail.status, fee, claim.id);
  await log(company.id, null, 'invoice', invoice.id, 'reminded', `Mahnstufe ${level.level} für ${invoice.number} versendet (${mail.status})`);
  if (fee > 0) {
    const archive = require('./archive');
    await archive.archiveDocument(company, 'invoice', await getInvoice(company.id, invoice.id), null).catch((e) => console.error('GoBD-Archivierung:', e.message));
  }
  return { invoice_id: invoice.id, level: level.level, status: mail.status, fee, interest };
}

/**
 * Führt den Mahnlauf aus (oder simuliert ihn). `maxPerRun`/`deadlineMs` begrenzen den Lauf (siehe `sendBudgeted`);
 * `remaining` nennt die Mahnungen, die auf den nächsten Lauf warten.
 * @param {any} company
 * @param {{ dryRun?: boolean, maxPerRun?: number, deadlineMs?: number }} [opts]
 */
async function run(company, { dryRun = false, ...budget } = {}) {
  const list = await preview(company);
  if (dryRun) return { dry_run: true, count: list.length, items: list.map((x) => ({ number: x.invoice.number, level: x.level.level, days_overdue: x.days_overdue, interest: x.interest })) };
  const results = await sendBudgeted(list, budget, (x) => sendReminder(company, x.invoice, x.level));
  return { dry_run: false, count: results.length, items: results, remaining: list.length - results.length };
}

module.exports = { MAX_FAILED_IN_ROW, sendBudgeted, DEFAULT_LEVELS, getLevels, preview, previewBeforeDue, run, runBeforeDue, sendReminder, sendPreDueReminder, addFee, computeInterest, daysOverdue, daysUntil, businessToday, nextLevelFor };
