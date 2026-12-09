'use strict';

const express = require('express');
const db = require('../db');
const router = express.Router();

router.get('/', async (req, res) => {
  const params = [req.company.id];
  let where = 'company_id=?';
  if (req.query.entity) {
    where += ' AND entity=?';
    params.push(req.query.entity);
  }
  res.json({ data: await db.all(`SELECT * FROM custom_fields WHERE ${where} ORDER BY entity, sort_order, id`, params) });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Feldname ist erforderlich' });
  const info = await db.run(
    `INSERT INTO custom_fields (company_id, entity, name, label, field_type, options, sort_order) VALUES (?,?,?,?,?,?,?)`,
    req.company.id,
    b.entity || 'client',
    b.name,
    b.label || b.name,
    b.field_type || 'text',
    b.options || '',
    Number(b.sort_order) || 0
  );
  res.status(201).json({ data: await db.get('SELECT * FROM custom_fields WHERE id=?', info.lastInsertRowid) });
});

router.put('/:id', async (req, res) => {
  const f = await db.get('SELECT * FROM custom_fields WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!f) return res.status(404).json({ error: 'Feld nicht gefunden' });
  const b = req.body || {};
  const cols = ['name', 'label', 'field_type', 'options', 'entity', 'sort_order'].filter((k) => b[k] !== undefined);
  if (cols.length) await db.run(`UPDATE custom_fields SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => b[c]), f.id);
  res.json({ data: await db.get('SELECT * FROM custom_fields WHERE id=?', f.id) });
});

router.delete('/:id', async (req, res) => {
  const f = await db.get('SELECT * FROM custom_fields WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!f) return res.status(404).json({ error: 'Feld nicht gefunden' });
  await db.run('DELETE FROM custom_fields WHERE id=?', f.id);
  res.json({ ok: true });
});

module.exports = router;
