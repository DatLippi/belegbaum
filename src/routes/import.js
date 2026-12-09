'use strict';

/**
 * CSV-Import (Kunden, Produkte, Ausgaben, Zahlungen, Projekte, Aufgaben, Lieferanten, Zeiteinträge, Angebote, Rechnungen).
 * Die eigentliche Logik steckt konfigurationsgetrieben in `src/importer.js`.
 *
 *   POST /api/import/<art>[?dry_run=1]   Body: { csv, dry_run? }
 *   GET  /api/import/templates/<art>     CSV-Vorlage
 */

const express = require('express');
const { contentDisposition, exclusive } = require('../http');
const { runImport, templateCsv, isKind } = require('../importer');
const { requireModule } = require('../permissions');
const router = express.Router();

/** Import-Art → Modul, dessen Schreibrecht zusätzlich zu „exports“ nötig ist. */
const KIND_MODULE = { tasks: 'projects', time_entries: 'projects', vendors: 'expenses' };
const moduleFor = (kind) => KIND_MODULE[kind] || kind;

const truthy = (v) => v === true || ['1', 'true', 'ja', 'yes'].includes(String(v || '').toLowerCase());

/** Vorlage zum Herunterladen. */
router.get('/templates/:kind', (req, res) => {
  const csv = templateCsv(req.params.kind);
  if (!csv) return res.status(404).json({ error: 'Unbekannte Vorlage' });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${req.params.kind}-vorlage.csv`));
  res.send(csv);
});

/** Schreibrecht auf das Zielmodul der Import-Art (unbekannte Arten beantwortet der Handler mit 404). */
const requireTarget = (req, res, next) =>
  isKind(req.params.kind) ? requireModule(moduleFor(req.params.kind), 'write')(req, res, next) : next();

// Ein Import hält eine Transaktion (bis 5000 Zeilen): je Firma einer, instanzweit wenige gleichzeitig
const oneImport = exclusive({ max: Number(process.env.BELEGBAUM_IMPORT_CONCURRENCY) || 2, message: 'Es läuft bereits ein Import – bitte kurz warten und erneut versuchen.' });

router.post('/:kind', requireTarget, oneImport, async (req, res) => {
  const kind = req.params.kind;
  if (!isKind(kind)) return res.status(404).json({ error: 'Unbekannte Import-Art' });
  const body = req.body || {};
  const data = await runImport(kind, {
    csv: body.csv,
    dryRun: truthy(req.query.dry_run) || truthy(body.dry_run),
    company: req.company,
    user: req.user,
  });
  res.json({ data });
});

module.exports = router;
