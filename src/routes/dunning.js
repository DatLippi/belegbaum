'use strict';

const express = require('express');
const db = require('../db');
const dunning = require('../dunning');
const { assertCan } = require('../permissions');
const { log } = require('../utils');
const router = express.Router();

router.get('/levels', async (req, res) => {
  res.json({ data: await dunning.getLevels(req.company.id) });
});

router.put('/levels', async (req, res) => {
  // Fees and texts of the dunning levels are company settings → administration; values limited
  assertCan(req, 'admin', 'write');
  const levels = Array.isArray(req.body?.levels) ? req.body.levels : [];
  const bad = levels.length > 10 || levels.some((l) => !l || typeof l !== 'object' || !(Number(l.fee) >= 0 && Number(l.fee) <= 1000) ||
    !(Number(l.days_after_due) >= 0 && Number(l.days_after_due) <= 3650) || String(l.subject || '').length > 500 || String(l.body || '').length > 20000);
  if (bad) return res.status(400).json({ error: 'Invalid reminder levels' });
  await db.tx(async (t) => {
    await t.run('DELETE FROM reminder_levels WHERE company_id=?', req.company.id);
    for (const l of levels) {
      await t.run(
        `INSERT INTO reminder_levels (company_id, level, days_after_due, subject, body, fee) VALUES (?,?,?,?,?,?)`,
        req.company.id,
        Number(l.level) || 1,
        Number(l.days_after_due) || 14,
        l.subject || '',
        l.body || '',
        Number(l.fee) || 0
      );
    }
  });
  await log(req.company.id, req.user.id, 'company', req.company.id, 'dunning_levels', `Mahnstufen geändert (${levels.length})`);
  res.json({ data: await dunning.getLevels(req.company.id) });
});

router.get('/preview', async (req, res) => {
  res.json({ data: await dunning.preview(req.company) });
});

/** Reminders before the due date (preview / run). */
router.get('/preview-reminders', async (req, res) => {
  res.json({ data: await dunning.previewBeforeDue(req.company) });
});

router.post('/run-reminders', async (req, res) => {
  res.json({ data: await dunning.runBeforeDue(req.company) });
});

router.post('/run', async (req, res) => {
  const dryRun = !!(req.body && req.body.dry_run);
  res.json({ data: await dunning.run(req.company, { dryRun }) });
});

router.get('/history', async (req, res) => {
  const rows = await db.all(
    `SELECT r.*, i.number, c.name AS client_name FROM invoice_reminders r
     JOIN invoices i ON i.id=r.invoice_id JOIN clients c ON c.id=i.client_id
     WHERE r.company_id=? ORDER BY r.sent_at DESC LIMIT 200`,
    req.company.id
  );
  res.json({ data: rows });
});

router.post('/invoice/:id', async (req, res) => {
  const inv = await db.get(
    'SELECT *, (?::date - due_date) AS days_overdue FROM invoices WHERE id=? AND company_id=?', dunning.businessToday(), req.params.id, req.company.id
  );
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  // As in the dunning run: only issued, open invoices with a due date (no drafts, cancellations, credit notes)
  const canBeReminded =
    !['draft', 'cancelled', 'paid'].includes(inv.status) && Number(inv.balance) > 0 && (inv.invoice_type || 'invoice') === 'invoice' && inv.due_date;
  if (!canBeReminded) return res.status(400).json({ error: 'This invoice cannot be sent a reminder.' });
  const levels = await dunning.getLevels(req.company.id);
  const level = await dunning.nextLevelFor(inv, levels);
  if (!level) return res.status(400).json({ error: 'No dunning level is currently due for this invoice.' });
  res.json({ data: await dunning.sendReminder(req.company, inv, level) });
});

module.exports = router;
