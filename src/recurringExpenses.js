'use strict';

const db = require('./db');
const { log, businessToday, assertPeriodOpen } = require('./utils');

function computeNextRun(dateStr, frequency, rawCount = 1) {
  // Interval 1–120: 0/negative values would not move the date forward (a new document on every run)
  const count = Math.min(Math.max(Math.trunc(Number(rawCount)) || 1, 1), 120);
  // Calculate in UTC so that daylight saving changes do not shift the date by a day.
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  switch (frequency) {
    case 'daily':
      d.setUTCDate(d.getUTCDate() + count);
      break;
    case 'weekly':
      d.setUTCDate(d.getUTCDate() + 7 * count);
      break;
    case 'monthly':
      d.setUTCMonth(d.getUTCMonth() + count);
      break;
    case 'quarterly':
      d.setUTCMonth(d.getUTCMonth() + 3 * count);
      break;
    case 'yearly':
      d.setUTCFullYear(d.getUTCFullYear() + count);
      break;
    default:
      d.setUTCMonth(d.getUTCMonth() + count);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Creates due recurring expenses of a company. Atomic per template (move the date on only if it is still the same –
 * no double booking with parallel runs), with period lock (GoBD) and log entry in the same
 * transaction; faulty templates end up in `errors`, the others carry on.
 */
async function runDue(company) {
  const today = businessToday();
  const due = await db.all(
    `SELECT * FROM recurring_expenses WHERE company_id=? AND status='active' AND next_run_date <= ?`,
    company.id,
    today
  );
  const created = [];
  const errors = [];
  for (const r of due) {
    try {
      const expenseId = await db.tx(async (t) => {
        const next = computeNextRun(r.next_run_date, r.frequency, r.interval_count);
        const done = r.end_date && next > r.end_date;
        const claimed = await t.run(
          `UPDATE recurring_expenses SET next_run_date=?, status=? WHERE id=? AND company_id=? AND status='active' AND next_run_date=?`,
          next,
          done ? 'completed' : 'active',
          r.id,
          company.id,
          r.next_run_date
        );
        if (!claimed.changes) return null;
        assertPeriodOpen(company, r.next_run_date);
        const info = await t.run(
          `INSERT INTO expenses (company_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable, vat_case, vat_case_rate)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          company.id,
          r.vendor,
          r.category,
          r.amount,
          r.tax_amount,
          r.next_run_date,
          r.currency,
          r.notes,
          false,
          r.vat_case,
          r.vat_case_rate
        );
        await log(company.id, null, 'expense', info.lastInsertRowid, 'created', `Wiederkehrende Ausgabe ${r.vendor} erzeugt`, t);
        return info.lastInsertRowid;
      });
      if (expenseId) created.push({ recurring_id: r.id, expense_id: expenseId });
    } catch (e) {
      errors.push({ recurring_id: r.id, error: e.message });
    }
  }
  return { created_count: created.length, created, errors };
}

module.exports = { computeNextRun, runDue };
