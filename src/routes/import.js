'use strict';

/**
 * CSV import (clients, products, expenses, payments, projects, tasks, vendors, time entries, quotes, invoices,
 * invoices from another program).
 * The actual logic is in `src/importer.js`, driven by configuration.
 *
 *   POST /api/import/<kind>/columns      Body: { csv, header_row? } → columns, fields and suggested assignment
 *   POST /api/import/<kind>[?dry_run=1]  Body: { csv, dry_run?, mapping?, header_row? }
 *   GET  /api/import/templates/<kind>    CSV template
 */

const express = require('express');
const { contentDisposition, exclusive, truthy } = require('../http');
const { runImport, describeImport, templateCsv, isKind } = require('../importer');
const { requireModule } = require('../permissions');
const router = express.Router();

/** Import kind → module whose write right is needed in addition to "exports". */
const KIND_MODULE = { tasks: 'projects', time_entries: 'projects', vendors: 'expenses', legacy_invoices: 'invoices' };
const moduleFor = (kind) => KIND_MODULE[kind] || kind;

/** Template for download. */
router.get('/templates/:kind', (req, res) => {
  const csv = templateCsv(req.params.kind);
  if (!csv) return res.status(404).json({ error: 'Unknown template' });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${req.params.kind}-vorlage.csv`));
  res.send(csv);
});

/** Write right for the target module of the import kind (the handler answers unknown kinds with 404). */
const requireTarget = (req, res, next) =>
  isKind(req.params.kind) ? requireModule(moduleFor(req.params.kind), 'write')(req, res, next) : next();

// An import holds a transaction (up to 5000 rows): one per company, a few at a time across the instance
const oneImport = exclusive({ max: Number(process.env.BELEGBAUM_IMPORT_CONCURRENCY) || 2, message: 'An import is already running – please wait a moment and try again.' });

/** Columns of the file with a suggestion which field each one belongs to; stores nothing. */
router.post('/:kind/columns', requireTarget, (req, res) => {
  if (!isKind(req.params.kind)) return res.status(404).json({ error: 'Unknown import type' });
  const body = req.body || {};
  res.json({ data: describeImport(req.params.kind, body.csv, body.header_row) });
});

router.post('/:kind', requireTarget, oneImport, async (req, res) => {
  const kind = req.params.kind;
  if (!isKind(kind)) return res.status(404).json({ error: 'Unknown import type' });
  const body = req.body || {};
  const data = await runImport(kind, {
    csv: body.csv,
    dryRun: truthy(req.query.dry_run) || truthy(body.dry_run),
    company: req.company,
    user: req.user,
    mapping: body.mapping,
    headerRow: body.header_row,
  });
  res.json({ data });
});

module.exports = router;
