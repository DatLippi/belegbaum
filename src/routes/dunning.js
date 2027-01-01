'use strict';

const express = require('express');
const db = require('../db');
const dunning = require('../dunning');
const { assertCan } = require('../permissions');
const { log } = require('../utils');
const { assertOnline } = require('../offline');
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
  assertOnline();
  res.json({ data: await dunning.runBeforeDue(req.company) });
});

router.post('/run', async (req, res) => {
  const dryRun = !!(req.body && req.body.dry_run);
  if (!dryRun) assertOnline();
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
  assertOnline();
  const found = await db.get('SELECT id FROM invoices WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!found) return res.status(404).json({ error: 'Invoice not found' });
  // As in the dunning run: only issued invoices with a due date on which the client owes something (less credit notes)
  const inv = await dunning.owedInvoice(req.company.id, found.id);
  if (!inv) return res.status(400).json({ error: 'This invoice cannot be sent a reminder.' });
  const due = await dunning.dueReminder(req.company, inv.id);
  if (!due) return res.status(400).json({ error: 'No dunning level is currently due for this invoice.' });
  // A higher level can cost a fee: never send another one than the user has seen
  const expected = req.body?.level;
  if (expected !== undefined && Number(expected) !== Number(due.level.level)) {
    return res.status(409).json({ error: 'Another dunning level is due by now. Please reload the page.' });
  }
  const send = due.level.level === 0 ? dunning.sendPreDueReminder : dunning.sendReminder;
  res.json({ data: await send(req.company, due.invoice, due.level) });
});

module.exports = router;
