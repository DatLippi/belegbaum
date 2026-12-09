'use strict';

const express = require('express');
const db = require('../db');
const recurringQuotes = require('../recurringQuotes');
const { log } = require('../utils');
const { assertOwned, itemProducts } = require('../ownership');
const { enforceLockedPrices } = require('../pricing');
const router = express.Router();

router.get('/', async (req, res) => {
  const rows = await db.all(
    `SELECT r.*, c.name AS client_name FROM recurring_quotes r JOIN clients c ON c.id=r.client_id
     WHERE r.company_id=? ORDER BY r.next_run_date, r.id`,
    req.company.id
  );
  res.json({ data: rows });
});

/** Erzeugt alle fälligen Angebote (vor `/:id` deklariert). */
router.post('/run', async (req, res) => {
  res.json({ data: await recurringQuotes.runDue(req.company) });
});

router.get('/:id', async (req, res) => {
  const rec = await recurringQuotes.getRecurringQuote(req.company.id, req.params.id);
  if (!rec) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  res.json({ data: rec });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.client_id) return res.status(400).json({ error: 'Kunde ist erforderlich' });
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b });
  const rec = await recurringQuotes.createRecurringQuote(req.company, b);
  await log(req.company.id, req.user.id, 'recurring_quote', rec.id, 'created', 'Wiederkehrendes Angebot erstellt');
  res.status(201).json({ data: rec });
});

router.put('/:id', async (req, res) => {
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b, table: 'recurring_quotes', id: req.params.id });
  const rec = await recurringQuotes.updateRecurringQuote(req.company, req.params.id, b);
  if (!rec) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  res.json({ data: rec });
});

router.delete('/:id', async (req, res) => {
  const rec = await db.get('SELECT * FROM recurring_quotes WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!rec) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  await db.run('DELETE FROM recurring_quotes WHERE id=?', rec.id);
  await log(req.company.id, req.user.id, 'recurring_quote', rec.id, 'deleted', 'Wiederkehrendes Angebot gelöscht');
  res.json({ ok: true });
});

module.exports = router;
