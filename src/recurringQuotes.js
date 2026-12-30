'use strict';

const db = require('./db');
const docs = require('./documents');
const { clientWithoutSecrets } = require('./redact');
const archive = require('./archive');
const { log, businessToday } = require('./utils');
const { computeNextRun, anchorDay, anchorAfterUpdate } = require('./recurrence');

const ITEM_SQL = `INSERT INTO recurring_quote_items (recurring_quote_id, product_id, description, quantity, unit_price, tax_rate, discount, sort_order)
  VALUES (?,?,?,?,?,?,?,?)`;

async function saveItems(t, id, items) {
  let order = 0;
  for (const it of items || []) {
    await t.run(
      ITEM_SQL,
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

async function getRecurringQuote(companyId, id, q = db) {
  const rec = await q.get('SELECT * FROM recurring_quotes WHERE id=? AND company_id=?', id, companyId);
  if (!rec) return null;
  rec.items = await q.all('SELECT * FROM recurring_quote_items WHERE recurring_quote_id=? ORDER BY sort_order', id);
  rec.client = clientWithoutSecrets(await q.get('SELECT * FROM clients WHERE id=? AND company_id=?', rec.client_id, companyId));
  return rec;
}

async function createRecurringQuote(company, data) {
  const start = data.start_date || businessToday();
  return db.tx(async (t) => {
    const info = await t.run(
      `INSERT INTO recurring_quotes (company_id, client_id, frequency, interval_count, start_date, next_run_date,
        end_date, remaining_cycles, mark_sent, status, notes, terms, footer, discount, is_amount_discount, valid_days, currency)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      company.id,
      data.client_id,
      data.frequency || 'monthly',
      Number(data.interval_count) || 1,
      start,
      start,
      data.end_date || null,
      Number(data.remaining_cycles) || 0,
      !!data.mark_sent,
      data.status || 'active',
      data.notes || '',
      data.terms || company.invoice_terms || '',
      data.footer || company.invoice_footer || '',
      Number(data.discount) || 0,
      !!data.is_amount_discount,
      Number(data.valid_days) || 30,
      data.currency || company.currency || 'EUR'
    );
    await saveItems(t, info.lastInsertRowid, data.items);
    return getRecurringQuote(company.id, info.lastInsertRowid, t);
  });
}

async function updateRecurringQuote(company, id, data) {
  const existing = await db.get('SELECT * FROM recurring_quotes WHERE id=? AND company_id=?', id, company.id);
  if (!existing) return null;
  return db.tx(async (t) => {
    await t.run(
      `UPDATE recurring_quotes SET client_id=?, frequency=?, interval_count=?, next_run_date=?, end_date=?, remaining_cycles=?,
        mark_sent=?, status=?, notes=?, terms=?, footer=?, discount=?, is_amount_discount=?, valid_days=?, currency=?, anchor_day=? WHERE id=? AND company_id=?`,
      data.client_id ?? existing.client_id,
      data.frequency || existing.frequency,
      Number(data.interval_count) || existing.interval_count,
      data.next_run_date || existing.next_run_date,
      data.end_date !== undefined ? data.end_date || null : existing.end_date,
      data.remaining_cycles != null ? Number(data.remaining_cycles) : existing.remaining_cycles,
      data.mark_sent != null ? !!data.mark_sent : existing.mark_sent,
      data.status || existing.status,
      data.notes ?? existing.notes,
      data.terms ?? existing.terms,
      data.footer ?? existing.footer,
      data.discount != null ? Number(data.discount) || 0 : existing.discount,
      data.is_amount_discount != null ? !!data.is_amount_discount : existing.is_amount_discount,
      Number(data.valid_days) || existing.valid_days,
      data.currency || existing.currency || company.currency || 'EUR',
      anchorAfterUpdate(existing, data.next_run_date),
      id,
      company.id
    );
    if (data.items) {
      await t.run('DELETE FROM recurring_quote_items WHERE recurring_quote_id=?', id);
      await saveItems(t, id, data.items);
    }
    return getRecurringQuote(company.id, id, t);
  });
}

/**
 * Creates quotes for all due templates.
 *
 * - The template is first moved on by compare-and-set (`next_run_date` unchanged),
 *   so that a simultaneous scheduler/manual run does not create a quote twice.
 * - If a template fails (e.g. period lock, HTTP 423), it is reset, the error is
 *   noted in `last_error` and the next template follows.
 */
async function runDue(company) {
  const today = businessToday();
  const due = await db.all(
    `SELECT * FROM recurring_quotes WHERE company_id=? AND status='active' AND next_run_date <= ? ORDER BY next_run_date, id`,
    company.id,
    today
  );
  const created = [];
  const errors = [];
  for (const rec of due) {
    const remaining = rec.remaining_cycles > 0 ? rec.remaining_cycles - 1 : 0;
    const anchor = anchorDay(rec);
    const nextRun = computeNextRun(rec.next_run_date, rec.frequency, rec.interval_count, anchor);
    const exhausted = (rec.remaining_cycles > 0 && remaining === 0) || (rec.end_date && nextRun > rec.end_date);
    const claim = await db.run(
      `UPDATE recurring_quotes SET next_run_date=?, anchor_day=?, remaining_cycles=?, generated_count=generated_count+1, status=?, last_error=''
       WHERE id=? AND company_id=? AND status='active' AND next_run_date=?`,
      nextRun,
      anchor,
      remaining,
      exhausted ? 'completed' : 'active',
      rec.id,
      company.id,
      rec.next_run_date
    );
    if (!claim.changes) continue; // another run was faster

    try {
      const items = await db.all('SELECT * FROM recurring_quote_items WHERE recurring_quote_id=? ORDER BY sort_order', rec.id);
      const validUntil = computeNextRun(rec.next_run_date, 'daily', rec.valid_days || 30);
      const quote = await docs.createQuote(company, {
        client_id: rec.client_id,
        quote_date: rec.next_run_date,
        valid_until: validUntil,
        status: rec.mark_sent ? 'sent' : 'draft',
        notes: rec.notes,
        terms: rec.terms,
        footer: rec.footer,
        discount: rec.discount,
        is_amount_discount: rec.is_amount_discount,
        currency: rec.currency || company.currency,
        items: items.map((it) => ({
          product_id: it.product_id,
          description: it.description,
          quantity: it.quantity,
          unit_price: it.unit_price,
          tax_rate: it.tax_rate,
          discount: it.discount,
        })),
      });
      await archive.archiveDocument(company, 'quote', quote, null).catch((e) => console.error('GoBD archiving:', e.message));
      await log(company.id, null, 'recurring_quote', rec.id, 'generated', `Angebot ${quote.number} aus Vorlage erzeugt`);
      created.push({ recurring_id: rec.id, quote_id: quote.id, number: quote.number });
    } catch (e) {
      await db.run(
        `UPDATE recurring_quotes SET next_run_date=?, remaining_cycles=?, generated_count=generated_count-1, status='active', last_error=?
         WHERE id=? AND company_id=?`,
        rec.next_run_date,
        rec.remaining_cycles,
        String(e.message || e).slice(0, 500),
        rec.id,
        company.id
      );
      errors.push({ recurring_id: rec.id, error: e.message });
    }
  }
  return { created_count: created.length, created, errors };
}

module.exports = { getRecurringQuote, createRecurringQuote, updateRecurringQuote, runDue };
