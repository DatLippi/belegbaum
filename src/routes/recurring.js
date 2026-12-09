'use strict';

const express = require('express');
const db = require('../db');
const recurring = require('../recurring');
const { log } = require('../utils');
const { assertOwned, itemProducts } = require('../ownership');
const { enforceLockedPrices } = require('../pricing');
const router = express.Router();

router.get('/meta', (req, res) => res.json({ frequencies: recurring.FREQUENCIES }));

router.get('/', async (req, res) => {
  const rows = await db.all(
    `SELECT r.*, c.name AS client_name FROM recurring_invoices r JOIN clients c ON c.id=r.client_id
     WHERE r.company_id=? ORDER BY r.next_run_date`,
    req.company.id
  );
  res.json({ data: rows });
});

router.get('/:id', async (req, res) => {
  const rec = await recurring.getRecurring(req.company.id, req.params.id);
  if (!rec) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  res.json({ data: rec });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.client_id) return res.status(400).json({ error: 'Kunde ist erforderlich' });
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b });
  const rec = await recurring.createRecurring(req.company, b);
  await log(req.company.id, req.user.id, 'recurring', rec.id, 'created', 'Wiederkehrende Rechnung erstellt');
  res.status(201).json({ data: rec });
});

router.put('/:id', async (req, res) => {
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b, table: 'recurring_invoices', id: req.params.id });
  const rec = await recurring.updateRecurring(req.company, req.params.id, b);
  if (!rec) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  res.json({ data: rec });
});

router.delete('/:id', async (req, res) => {
  const rec = await db.get('SELECT * FROM recurring_invoices WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!rec) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  await db.run('DELETE FROM recurring_invoices WHERE id=?', rec.id);
  res.json({ ok: true });
});

/** Erzeugt alle fälligen Rechnungen. */
router.post('/run', async (req, res) => {
  const result = await recurring.runDue(req.company);
  res.json({ data: result });
});

module.exports = router;
