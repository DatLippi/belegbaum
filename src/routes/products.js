'use strict';

const express = require('express');
const db = require('../db');
const { parsePagination, fetchPage } = require('../pagination');
const { priceContext, effectivePrice, assertPriceChangeAllowed } = require('../pricing');
const { log } = require('../utils');
const stock = require('../stock');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { versionClause, resolveStaleUpdate, assertVersion } = require('../concurrency');

const FIELDS = ['name', 'description', 'price', 'unit', 'tax_rate', 'track_stock', 'stock_quantity'];

/** Price ≥ 0, tax rate 0–100 (negative list prices would falsify every document with this product). */
function assertProductValues(b) {
  const bad = (v, min, max) => v !== undefined && v !== null && v !== '' && !(Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max);
  if (bad(b.price, 0, 1e12)) throw Object.assign(new Error('The price must be a number of at least 0.'), { status: 400 });
  if (bad(b.tax_rate, 0, 100)) throw Object.assign(new Error('Invalid tax rate'), { status: 400 });
}

router.get('/', async (req, res) => {
  const { q = '', client_id } = req.query;
  const params = [req.company.id];
  let where = 'company_id = ?';
  if (q) {
    where += ' AND (name ILIKE ? OR description ILIKE ?)';
    params.push(`%${q}%`, `%${q}%`);
  }
  const since = await updatedSince(req, 'updated_at');
  where += since.sql;
  params.push(...since.params);
  const pagination = parsePagination(req.query);
  const { rows, total, limit, offset } = await fetchPage(
    `SELECT * FROM products WHERE ${where} ORDER BY name`,
    `SELECT COUNT(*) AS n FROM products WHERE ${where}`,
    params,
    pagination
  );
  if (client_id) {
    const ctx = await priceContext(db, req.company.id, client_id);
    for (const r of rows) {
      const { price, source } = effectivePrice(ctx, r);
      r.list_price = price;
      r.price_source = source;
      r.client_price = source === 'client';
    }
  }
  res.json({ data: rows, total, limit, offset, ...serverTimeField(since) });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Label is required' });
  assertProductValues(b);
  const cols = FIELDS.filter((f) => b[f] !== undefined);
  if (!cols.length) cols.push('name');
  const info = await db.run(
    `INSERT INTO products (company_id, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})`,
    req.company.id,
    ...cols.map((f) => (f === 'name' ? b.name : b[f]))
  );
  res.status(201).json({ data: await db.get('SELECT * FROM products WHERE id=?', info.lastInsertRowid) });
});

router.put('/:id', async (req, res) => {
  const existing = await db.get('SELECT * FROM products WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!existing) return res.status(404).json({ error: 'Product not found' });
  const b = req.body || {};
  assertProductValues(b);
  assertPriceChangeAllowed(req, ['price', 'tax_rate'].some((f) => b[f] !== undefined && Number(b[f]) !== Number(existing[f])));
  const cols = FIELDS.filter((f) => b[f] !== undefined);
  if (cols.length) {
    // Conflict check (If-Match / expected_updated_at): update only if the state still matches (ADR-0011)
    const ver = versionClause(req);
    const result = await db.tx(async (t) => {
      const r = await t.run(
        `UPDATE products SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND company_id=?${ver.sql}`,
        ...cols.map((f) => b[f]),
        existing.id,
        req.company.id,
        ...ver.params
      );
      // The form always sends the stock, only a new figure is a correction
      if (r.changes && b.stock_quantity !== undefined && Number(b.stock_quantity) !== Number(existing.stock_quantity)) await stock.settleOld(t, req.company.id, existing.id);
      return r;
    });
    if (!result.changes) {
      await resolveStaleUpdate(() => db.get('SELECT * FROM products WHERE id=? AND company_id=?', existing.id, req.company.id), 'Product not found');
    }
    await log(req.company.id, req.user.id, 'product', existing.id, 'updated', `Produkt ${existing.name} geändert (${cols.join(', ')})`);
  } else {
    assertVersion(req, existing);
  }
  res.json({ data: await db.get('SELECT * FROM products WHERE id=?', existing.id) });
});

router.delete('/:id', async (req, res) => {
  const existing = await db.get('SELECT * FROM products WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!existing) return res.status(404).json({ error: 'Product not found' });
  await db.run('DELETE FROM products WHERE id=? AND company_id=?', existing.id, req.company.id);
  await log(req.company.id, req.user.id, 'product', existing.id, 'deleted', `Produkt ${existing.name} gelöscht`);
  res.json({ ok: true });
});

/** Adjust the stock (additions/removals). */
router.post('/:id/stock', async (req, res) => {
  const p = await db.get('SELECT * FROM products WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  const delta = Number((req.body || {}).delta) || 0;
  await db.tx(async (t) => {
    await t.run('UPDATE products SET stock_quantity = stock_quantity + ?, track_stock=true WHERE id=? AND company_id=?', delta, p.id, req.company.id);
    if (delta) await stock.settleOld(t, req.company.id, p.id);
  });
  res.json({ data: await db.get('SELECT * FROM products WHERE id=?', p.id) });
});

module.exports = router;
