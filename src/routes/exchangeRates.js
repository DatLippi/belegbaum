'use strict';

const express = require('express');
const db = require('../db');
const { businessToday } = require('../utils');
const router = express.Router();

router.get('/', async (req, res) => {
  res.json({ data: await db.all('SELECT * FROM exchange_rates WHERE company_id=? ORDER BY rate_date DESC, currency', req.company.id) });
});

/** Current rate for a currency (last entry). */
router.get('/:currency', async (req, res) => {
  const row = await db.get(
    'SELECT * FROM exchange_rates WHERE company_id=? AND upper(currency)=upper(?) ORDER BY rate_date DESC LIMIT 1',
    req.company.id,
    req.params.currency
  );
  res.json({ data: row || null });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.currency) return res.status(400).json({ error: 'Currency is required' });
  if (!/^[A-Za-z]{3}$/.test(String(b.currency))) return res.status(400).json({ error: 'Invalid currency' });
  if (!(Number(b.rate) > 0 && Number.isFinite(Number(b.rate)))) return res.status(400).json({ error: 'The exchange rate must be greater than 0.' });
  const info = await db.run(
    'INSERT INTO exchange_rates (company_id, currency, rate, rate_date) VALUES (?,?,?,?)',
    req.company.id,
    String(b.currency).toUpperCase(),
    Number(b.rate) || 1,
    b.rate_date || businessToday()
  );
  res.status(201).json({ data: await db.get('SELECT * FROM exchange_rates WHERE id=?', info.lastInsertRowid) });
});

router.delete('/:id', async (req, res) => {
  await db.run('DELETE FROM exchange_rates WHERE id=? AND company_id=?', req.params.id, req.company.id);
  res.json({ ok: true });
});

module.exports = router;
