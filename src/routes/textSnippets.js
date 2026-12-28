'use strict';

const express = require('express');
const db = require('../db');
const { assertCan } = require('../permissions');
const { log } = require('../utils');
const router = express.Router();

/** Where a snippet is offered: notes, payment terms or footer of a document, a mail, or everywhere (empty). */
const FIELDS = ['', 'notes', 'terms', 'footer', 'mail'];
const MAX_NAME = 100;
const MAX_BODY = 5000;

const bad = (message) => Object.assign(new Error(message), { status: 400 });

/** Checked values of a snippet; on a change, missing ones come from `existing`. */
function snippetValues(b, existing = { name: '', body: '', field: '' }) {
  const [name, body, field] = ['name', 'body', 'field'].map((k) => {
    const v = b[k] ?? existing[k];
    if (typeof v !== 'string') throw bad('Name, text and place of use must be text.');
    return v.trim();
  });
  if (!name) throw bad('Name is required');
  if (!body) throw bad('Text is required');
  if (name.length > MAX_NAME) throw bad('The name is too long (max. 100 characters).');
  if (body.length > MAX_BODY) throw bad('The text is too long (max. 5000 characters).');
  if (!FIELDS.includes(field)) throw bad('Unknown place of use for the text snippet.');
  return [name, body, field];
}

// Writing needs the module "admin" (see server.js); reading is for those who see invoices or quotes
router.get('/', async (req, res) => {
  if (!req.can('quotes', 'read')) assertCan(req, 'invoices', 'read');
  res.json({ data: await db.all('SELECT * FROM text_snippets WHERE company_id=? ORDER BY lower(name), id', req.company.id) });
});

router.post('/', async (req, res) => {
  const values = snippetValues(req.body || {});
  const info = await db.run('INSERT INTO text_snippets (company_id, name, body, field) VALUES (?,?,?,?)', req.company.id, ...values);
  await log(req.company.id, req.user.id, 'text_snippet', info.lastInsertRowid, 'created', `Textbaustein „${values[0]}“ angelegt`);
  res.status(201).json({ data: await db.get('SELECT * FROM text_snippets WHERE id=? AND company_id=?', info.lastInsertRowid, req.company.id) });
});

router.put('/:id', async (req, res) => {
  const existing = await db.get('SELECT * FROM text_snippets WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!existing) return res.status(404).json({ error: 'Text snippet not found' });
  const values = snippetValues(req.body || {}, existing);
  await db.run('UPDATE text_snippets SET name=?, body=?, field=? WHERE id=? AND company_id=?', ...values, existing.id, req.company.id);
  await log(req.company.id, req.user.id, 'text_snippet', existing.id, 'updated', `Textbaustein „${values[0]}“ geändert`);
  res.json({ data: await db.get('SELECT * FROM text_snippets WHERE id=? AND company_id=?', existing.id, req.company.id) });
});

router.delete('/:id', async (req, res) => {
  const existing = await db.get('SELECT id, name FROM text_snippets WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!existing) return res.status(404).json({ error: 'Text snippet not found' });
  await db.run('DELETE FROM text_snippets WHERE id=? AND company_id=?', existing.id, req.company.id);
  await log(req.company.id, req.user.id, 'text_snippet', existing.id, 'deleted', `Textbaustein „${existing.name}“ gelöscht`);
  res.json({ ok: true });
});

module.exports = router;
