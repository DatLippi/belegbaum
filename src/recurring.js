'use strict';

const db = require('./db');
const docs = require('./documents');
const { clientWithoutSecrets } = require('./redact');
const archive = require('./archive');
const { readServicePeriod, recurringServiceDates } = require('./serviceDate');
const { log, businessToday, addDays, assertPeriodOpen } = require('./utils');

const FREQUENCIES = { daily: 'Täglich', weekly: 'Wöchentlich', monthly: 'Monatlich', quarterly: 'Vierteljährlich', yearly: 'Jährlich' };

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

async function getRecurring(companyId, id, q = db) {
  const rec = await q.get('SELECT * FROM recurring_invoices WHERE id=? AND company_id=?', id, companyId);
  if (!rec) return null;
  rec.items = await q.all('SELECT * FROM recurring_invoice_items WHERE recurring_invoice_id=? ORDER BY sort_order', id);
  rec.client = clientWithoutSecrets(await q.get('SELECT * FROM clients WHERE id=? AND company_id=?', rec.client_id, companyId));
  return rec;
}

async function createRecurring(company, data) {
  const start = data.start_date || businessToday();
  return db.tx(async (t) => {
    const info = await t.run(
      `INSERT INTO recurring_invoices (company_id, client_id, number, frequency, interval_count, start_date, next_run_date,
        end_date, remaining_cycles, auto_send, status, notes, terms, footer, discount, is_amount_discount, currency, due_days,
        service_period)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      company.id,
      data.client_id,
      data.number || '',
      data.frequency || 'monthly',
      Number(data.interval_count) || 1,
      start,
      start,
      data.end_date || null,
      Number(data.remaining_cycles) || 0,
      !!data.auto_send,
      data.status || 'active',
      data.notes || '',
      data.terms || company.invoice_terms || '',
      data.footer || company.invoice_footer || '',
      Number(data.discount) || 0,
      !!data.is_amount_discount,
      data.currency || company.currency || 'EUR',
      Number(data.due_days) || company.payment_terms_days || 14,
      readServicePeriod(data.service_period)
    );
    const id = info.lastInsertRowid;
    let order = 0;
    for (const it of data.items || []) {
      await t.run(
        `INSERT INTO recurring_invoice_items (recurring_invoice_id, product_id, description, quantity, unit_price, tax_rate, discount, sort_order)
         VALUES (?,?,?,?,?,?,?,?)`,
        id,
        it.product_id || null,
        it.description || '',
        Number(it.quantity) || 1,
        Number(it.unit_price) || 0,
        Number(it.tax_rate) || 0,
        Number(it.discount) || 0,
        order++
      );
    }
    return getRecurring(company.id, id, t);
  });
}

async function updateRecurring(company, id, data) {
  const existing = await db.get('SELECT * FROM recurring_invoices WHERE id=? AND company_id=?', id, company.id);
  if (!existing) return null;
  return db.tx(async (t) => {
    await t.run(
      `UPDATE recurring_invoices SET client_id=?, number=?, frequency=?, interval_count=?, next_run_date=?,
        end_date=?, remaining_cycles=?, auto_send=?, status=?, notes=?, terms=?, footer=?, discount=?,
        is_amount_discount=?, currency=?, due_days=?, service_period=? WHERE id=?`,
      data.client_id ?? existing.client_id,
      data.number ?? existing.number,
      data.frequency || existing.frequency,
      Number(data.interval_count) || existing.interval_count,
      data.next_run_date || existing.next_run_date,
      data.end_date ?? existing.end_date,
      data.remaining_cycles != null ? Number(data.remaining_cycles) : existing.remaining_cycles,
      data.auto_send != null ? !!data.auto_send : existing.auto_send,
      data.status || existing.status,
      data.notes ?? existing.notes,
      data.terms ?? existing.terms,
      data.footer ?? existing.footer,
      // Partial updates without discount details keep the previous discount
      data.discount !== undefined ? Number(data.discount) || 0 : existing.discount,
      data.is_amount_discount !== undefined ? !!data.is_amount_discount : existing.is_amount_discount,
      data.currency || existing.currency,
      Number(data.due_days) || existing.due_days,
      readServicePeriod(data.service_period, existing.service_period),
      id
    );
    if (data.items) {
      await t.run('DELETE FROM recurring_invoice_items WHERE recurring_invoice_id=?', id);
      let order = 0;
      for (const it of data.items) {
        await t.run(
          `INSERT INTO recurring_invoice_items (recurring_invoice_id, product_id, description, quantity, unit_price, tax_rate, discount, sort_order)
           VALUES (?,?,?,?,?,?,?,?)`,
          id,
          it.product_id || null,
          it.description || '',
          Number(it.quantity) || 1,
          Number(it.unit_price) || 0,
          Number(it.tax_rate) || 0,
          Number(it.discount) || 0,
          order++
        );
      }
    }
    return getRecurring(company.id, id, t);
  });
}

/**
 * Creates invoices for all due templates. Atomic per template: move the date on (only if it is still the same –
 * parallel runs do not create duplicate invoices) and create the invoice in one transaction; then log entry
 * and GoBD archive. A faulty template (e.g. locked period) does not block the others (`errors`).
 */
async function runDue(company) {
  const today = businessToday();
  const due = await db.all(
    `SELECT * FROM recurring_invoices WHERE company_id=? AND status='active' AND next_run_date <= ? ORDER BY next_run_date`,
    company.id,
    today
  );
  const created = [];
  const errors = [];
  for (const rec of due) {
    try {
      const inv = await db.tx(async (t) => {
        const remaining = rec.remaining_cycles > 0 ? rec.remaining_cycles - 1 : 0;
        const nextRun = computeNextRun(rec.next_run_date, rec.frequency, rec.interval_count);
        const exhausted = (rec.remaining_cycles > 0 && remaining === 0) || (rec.end_date && nextRun > rec.end_date);
        const claimed = await t.run(
          `UPDATE recurring_invoices SET next_run_date=?, last_run_date=next_run_date, remaining_cycles=?, generated_count=generated_count+1, status=?
           WHERE id=? AND company_id=? AND status='active' AND next_run_date=?`,
          nextRun,
          remaining,
          exhausted ? 'completed' : 'active',
          rec.id,
          company.id,
          rec.next_run_date
        );
        if (!claimed.changes) return null; // already created by another run
        assertPeriodOpen(company, rec.next_run_date);
        const items = await t.all('SELECT * FROM recurring_invoice_items WHERE recurring_invoice_id=? ORDER BY sort_order', rec.id);
        // Without gaps also after a run on the 31st, whose next run overflows into the following month
        const follows = rec.last_run_date && computeNextRun(rec.last_run_date, rec.frequency, rec.interval_count) === rec.next_run_date;
        const service = recurringServiceDates(rec.service_period, {
          date: rec.next_run_date, next: nextRun, last: follows ? rec.last_run_date : null, frequency: rec.frequency, count: rec.interval_count,
        });
        // An intra-Community invoice without a date of supply has no valid e-invoice: leave it as a draft to complete
        const incomplete = !service.service_from && (await docs.resolveTaxMode(t, company, { client_id: rec.client_id, invoice_date: rec.next_run_date, ...service })) === 'intra_eu';
        return docs.createInvoiceTx(t, company, {
          client_id: rec.client_id,
          invoice_date: rec.next_run_date,
          due_date: addDays(rec.next_run_date, rec.due_days || 14),
          ...service,
          status: rec.auto_send && !incomplete ? 'sent' : 'draft',
          notes: rec.notes,
          terms: rec.terms,
          footer: rec.footer,
          discount: rec.discount,
          is_amount_discount: rec.is_amount_discount,
          currency: rec.currency,
          items: items.map((it) => ({
            product_id: it.product_id,
            description: it.description,
            quantity: it.quantity,
            unit_price: it.unit_price,
            tax_rate: it.tax_rate,
            discount: it.discount,
          })),
        });
      });
      if (!inv) continue;
      await log(company.id, null, 'recurring', rec.id, 'generated', `Rechnung ${inv.number} aus Vorlage erzeugt`);
      await archive.archiveDocument(company, 'invoice', inv, null).catch((e) => console.error('GoBD archiving:', e.message));
      created.push({ recurring_id: rec.id, invoice_id: inv.id, number: inv.number });
    } catch (e) {
      errors.push({ recurring_id: rec.id, error: e.message });
    }
  }
  return { created_count: created.length, created, errors };
}

module.exports = { FREQUENCIES, computeNextRun, getRecurring, createRecurring, updateRecurring, runDue };
