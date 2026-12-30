'use strict';

const express = require('express');
const db = require('../db');
const { round, businessToday, log } = require('../utils');
const recurringExpenses = require('../recurringExpenses');
const { anchorAfterUpdate } = require('../recurrence');
const { readVatCase } = require('../vatCase');
const router = express.Router();

router.get('/', async (req, res) => {
  res.json({ data: await db.all('SELECT * FROM recurring_expenses WHERE company_id=? ORDER BY next_run_date', req.company.id) });
});

/** Amount ≥ 0, ISO date, known frequency. */
function invalidTemplate(b, partial) {
  if ((!partial || b.amount !== undefined) && !(Number(b.amount) >= 0 && Number.isFinite(Number(b.amount)))) return 'Invalid amount';
  if (b.next_run_date !== undefined && b.next_run_date !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.next_run_date))) return 'Invalid date.';
  if (b.frequency !== undefined && !['daily', 'weekly', 'monthly', 'quarterly', 'yearly'].includes(b.frequency)) return 'Invalid frequency';
  return null;
}

router.post('/', async (req, res) => {
  const b = req.body || {};
  const bad = invalidTemplate(b, false);
  if (bad) return res.status(400).json({ error: bad });
  const vat = readVatCase(b);
  const info = await db.run(
    `INSERT INTO recurring_expenses (company_id, vendor, category, amount, tax_amount, currency, notes, frequency, interval_count, next_run_date, end_date, status, vat_case, vat_case_rate)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    req.company.id,
    b.vendor || '',
    b.category || '',
    round(b.amount),
    round(b.tax_amount),
    b.currency || req.company.currency,
    b.notes || '',
    b.frequency || 'monthly',
    Number(b.interval_count) || 1,
    b.next_run_date || businessToday(),
    b.end_date || null,
    b.status || 'active',
    vat.vat_case,
    vat.vat_case_rate
  );
  res.status(201).json({ data: await db.get('SELECT * FROM recurring_expenses WHERE id=?', info.lastInsertRowid) });
});

router.put('/:id', async (req, res) => {
  const r = await db.get('SELECT * FROM recurring_expenses WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  const bad = invalidTemplate(b, true);
  if (bad) return res.status(400).json({ error: bad });
  const vat = readVatCase(b, r);
  await log(req.company.id, req.user.id, 'recurring_expense', r.id, 'updated', `Wiederkehrende Ausgabe ${r.vendor} geändert`);
  const map = {
    vendor: () => b.vendor,
    category: () => b.category,
    amount: () => round(b.amount),
    tax_amount: () => round(b.tax_amount),
    currency: () => b.currency,
    notes: () => b.notes,
    frequency: () => b.frequency,
    interval_count: () => Number(b.interval_count) || 1,
    next_run_date: () => b.next_run_date,
    end_date: () => b.end_date || null,
    status: () => b.status,
    vat_case: () => vat.vat_case,
    vat_case_rate: () => vat.vat_case_rate,
  };
  const cols = Object.keys(map).filter((k) => b[k] !== undefined);
  if (b.vat_case !== undefined && b.vat_case_rate === undefined) cols.push('vat_case_rate');
  if (cols.includes('next_run_date')) {
    cols.push('anchor_day');
    map.anchor_day = () => anchorAfterUpdate(r, b.next_run_date);
  }
  if (cols.length) await db.run(`UPDATE recurring_expenses SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => map[c]()), r.id);
  res.json({ data: await db.get('SELECT * FROM recurring_expenses WHERE id=?', r.id) });
});

router.delete('/:id', async (req, res) => {
  await db.run('DELETE FROM recurring_expenses WHERE id=? AND company_id=?', req.params.id, req.company.id);
  res.json({ ok: true });
});

router.post('/run', async (req, res) => {
  res.json({ data: await recurringExpenses.runDue(req.company) });
});

module.exports = Object.assign(router, { runDue: recurringExpenses.runDue });
