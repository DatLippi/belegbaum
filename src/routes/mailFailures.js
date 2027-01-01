'use strict';

const express = require('express');
const { log } = require('../utils');
const { openFailures, settle } = require('../mailFailures');
const { dueReminder } = require('../dunning');
const router = express.Router();

/** Invoices and reminders whose last mail did not arrive; `next`: the reminder that is due now, perhaps a higher level than the failed one. Sending again: `POST /invoices/:id/email` or `POST /dunning/invoice/:id`. */
router.get('/', async (req, res) => {
  const { items, total } = await openFailures(req.company.id);
  const data = [];
  for (const item of items) {
    const due = item.kind === 'invoice' ? null : await dueReminder(req.company, item.invoice_id);
    data.push({ ...item, next: due && { level: due.level.level, fee: Number(due.level.fee) || 0, currency: due.invoice.currency || req.company.currency } });
  }
  res.json({ data, total });
});

router.post('/:id/settle', async (req, res) => {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) && (await settle(req.company.id, id, req.user.id));
  if (!row) return res.status(404).json({ error: 'Entry not found' });
  await log(req.company.id, req.user.id, 'invoice', row.invoice_id, 'mail_settled', `Hinweis auf nicht zugestellte Mail zu ${row.number} an ${row.to_email || '–'} als erledigt markiert`);
  res.json({ ok: true });
});

module.exports = router;
