'use strict';

const express = require('express');
const db = require('../db');
const { round, roundPrice, log } = require('../utils');
const { assertOwned } = require('../ownership');
const { requireModule } = require('../permissions');
const { assertPriceChangeAllowed } = require('../pricing');
const router = express.Router();

const percent = (v) => Math.min(100, Math.max(0, round(v)));

router.get('/', async (req, res) => {
  const rows = await db.all(
    `SELECT g.*, (SELECT COUNT(*) FROM clients c WHERE c.group_id=g.id AND c.company_id=g.company_id) AS client_count
     FROM client_groups g WHERE g.company_id=? ORDER BY g.name`,
    req.company.id
  );
  res.json({ data: rows });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name is required' });
  if (await db.get('SELECT id FROM client_groups WHERE company_id=? AND name=?', req.company.id, name)) {
    return res.status(400).json({ error: 'A client group with this name already exists.' });
  }
  const info = await db.run('INSERT INTO client_groups (company_id, name, discount) VALUES (?,?,?)', req.company.id, name, percent(b.discount));
  await log(req.company.id, req.user.id, 'client_group', info.lastInsertRowid, 'created', `Kundengruppe ${name} erstellt`);
  res.status(201).json({ data: await db.get('SELECT * FROM client_groups WHERE id=?', info.lastInsertRowid) });
});

router.put('/:id', async (req, res) => {
  const g = await db.get('SELECT * FROM client_groups WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!g) return res.status(404).json({ error: 'Client group not found' });
  const b = req.body || {};
  assertPriceChangeAllowed(req, b.discount !== undefined && Number(b.discount) !== Number(g.discount));
  const name = b.name !== undefined ? String(b.name).trim() : g.name;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  if (name !== g.name && (await db.get('SELECT id FROM client_groups WHERE company_id=? AND name=? AND id<>?', req.company.id, name, g.id))) {
    return res.status(400).json({ error: 'A client group with this name already exists.' });
  }
  await db.run('UPDATE client_groups SET name=?, discount=? WHERE id=?', name, b.discount !== undefined ? percent(b.discount) : g.discount, g.id);
  await log(req.company.id, req.user.id, 'client_group', g.id, 'updated', `Kundengruppe ${name} aktualisiert`);
  res.json({ data: await db.get('SELECT * FROM client_groups WHERE id=?', g.id) });
});

router.delete('/:id', async (req, res) => {
  const g = await db.get('SELECT * FROM client_groups WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!g) return res.status(404).json({ error: 'Client group not found' });
  await db.run('DELETE FROM client_groups WHERE id=?', g.id); // clients.group_id → NULL (ON DELETE SET NULL)
  await log(req.company.id, req.user.id, 'client_group', g.id, 'deleted', `Kundengruppe ${g.name} gelöscht`);
  res.json({ ok: true });
});

/** Product prices for the whole group. */
router.get('/:id/prices', requireModule('products', 'read'), async (req, res) => {
  const g = await db.get('SELECT id FROM client_groups WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!g) return res.status(404).json({ error: 'Client group not found' });
  const rows = await db.all(
    `SELECT gp.id, gp.product_id, gp.price, p.name, p.price AS standard_price
     FROM client_group_prices gp JOIN products p ON p.id=gp.product_id
     WHERE gp.group_id=? AND gp.company_id=? ORDER BY p.name`,
    g.id,
    req.company.id
  );
  res.json({ data: rows });
});

router.post('/:id/prices', async (req, res) => {
  assertPriceChangeAllowed(req);
  const b = req.body || {};
  if (!b.product_id) return res.status(400).json({ error: 'Product is required' });
  if (!(Number.isFinite(Number(b.price)) && Number(b.price) >= 0)) return res.status(400).json({ error: 'The price must be a number of at least 0.' });
  const g = await db.get('SELECT id FROM client_groups WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!g) return res.status(404).json({ error: 'Client group not found' });
  await assertOwned(req.company.id, { product: b.product_id });
  await db.run(
    `INSERT INTO client_group_prices (company_id, group_id, product_id, price) VALUES (?,?,?,?)
     ON CONFLICT (group_id, product_id) DO UPDATE SET price=EXCLUDED.price`,
    req.company.id,
    g.id,
    b.product_id,
    roundPrice(b.price)
  );
  res.status(201).json({ ok: true });
});

router.delete('/:id/prices/:priceId', async (req, res) => {
  assertPriceChangeAllowed(req);
  await db.run('DELETE FROM client_group_prices WHERE id=? AND group_id=? AND company_id=?', req.params.priceId, req.params.id, req.company.id);
  res.json({ ok: true });
});

module.exports = router;
