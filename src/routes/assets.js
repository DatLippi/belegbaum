'use strict';

const express = require('express');
const assets = require('../assets');
const { schedule } = require('../depreciation');
const { toCsv } = require('../exports');
const { contentDisposition } = require('../http');
const { assertVersion } = require('../concurrency');
const { assertCan } = require('../permissions');
const { businessToday } = require('../utils');
const router = express.Router();

const uiLocale = (req) => (req.user && req.user.locale === 'en' ? 'en' : 'de');

/** Values in the CSV file, German and English. */
const KIND_NAMES = {
  vehicle: ['Kfz', 'Vehicle'],
  office: ['Büroausstattung', 'Office equipment'],
  other: ['Andere bewegliche Wirtschaftsgüter', 'Other movable asset'],
  intangible: ['Immaterielles Wirtschaftsgut', 'Intangible asset'],
};
const METHOD_NAMES = {
  linear: ['linear', 'equal amounts'],
  declining: ['degressiv', 'declining amounts'],
  electric: ['Elektrofahrzeug (§ 7 Abs. 2a EStG)', 'electric vehicle (§ 7 (2a) EStG)'],
  immediate: ['sofort (§ 6 Abs. 2 EStG)', 'at once (§ 6 (2) EStG)'],
  pool: ['Sammelposten (§ 6 Abs. 2a EStG)', 'collective item (§ 6 (2a) EStG)'],
  digital: ['Computer/Software, voll im Jahr der Anschaffung', 'computer/software, in full in the year of purchase'],
};
const fixed = (n) => Number(n || 0).toFixed(2);
const COLUMNS = [
  { de: 'Bezeichnung', en: 'Name', value: (r) => r.name },
  { de: 'Art', en: 'Kind', value: (r, en) => KIND_NAMES[r.kind][en ? 1 : 0] },
  { de: 'Angeschafft am', en: 'Bought on', value: (r) => r.acquired_on },
  { de: 'Anschaffungskosten', en: 'Cost', value: (r) => fixed(r.acquisition_cost) },
  { de: 'Methode', en: 'Method', value: (r, en) => METHOD_NAMES[r.method][en ? 1 : 0] },
  { de: 'Nutzungsdauer (Jahre)', en: 'Useful life (years)', value: (r) => r.useful_life || '' },
  { de: 'Buchwert Jahresbeginn', en: 'Book value at start of year', value: (r) => fixed(r.book_start) },
  { de: 'Zugang', en: 'Addition', value: (r) => fixed(r.additions) },
  { de: 'Sonderabschreibung', en: 'Special depreciation', value: (r) => fixed(r.special) },
  { de: 'Abschreibung', en: 'Depreciation', value: (r) => fixed(r.depreciation) },
  { de: 'Abgang (Restbuchwert)', en: 'Disposal (remaining book value)', value: (r) => fixed(r.disposal) },
  { de: 'Buchwert Jahresende', en: 'Book value at end of year', value: (r) => fixed(r.book_end) },
  { de: 'Ausgeschieden am', en: 'Left on', value: (r) => r.disposed_on || '' },
  { de: 'Beleg', en: 'Document', value: (r) => [r.expense_vendor, r.expense_number].filter(Boolean).join(' ') },
  { de: 'Notiz', en: 'Note', value: (r) => r.notes },
];

router.use((req, res, next) => {
  if (!req.company.asset_register) return res.status(409).json({ error: 'The asset register is switched off. You can switch it on in the settings of the company.' });
  next();
});

/** Linking an invoice reads the invoices: that needs the right for them, unless the asset already has this one. */
function assertMayLink(req, current = null) {
  const id = req.body && req.body.disposal_invoice_id;
  if (id && !(current && Number(id) === current.disposal_invoice_id)) assertCan(req, 'invoices', 'read');
}
const visible = (req, asset) => (req.can('invoices', 'read') ? asset : { ...asset, disposal_invoice_number: null });

/** Register of one year; `?format=csv` as a file. */
router.get('/', async (req, res) => {
  const year = String(req.query.year || businessToday().slice(0, 4));
  if (!/^20\d\d$/.test(year)) return res.status(400).json({ error: 'Invalid year' });
  const report = await assets.register(req.company, Number(year));
  if (req.query.format === 'csv') {
    const en = uiLocale(req) === 'en';
    const columns = COLUMNS.map((c) => ({ label: en ? c.en : c.de, value: (r) => c.value(r, en) }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `${en ? 'asset-register' : 'anlagenverzeichnis'}-${year}.csv`));
    return res.send(toCsv(columns, report.assets));
  }
  res.json({ data: { ...report, assets: report.assets.map((a) => visible(req, a)) } });
});

/** Expenses that an asset can be linked to. */
router.get('/candidates', async (req, res) => {
  res.json({ data: await assets.candidates(req.company, Number.parseInt(String(req.query.include), 10) || null) });
});

/** Calculates the years without saving anything. */
router.post('/preview', (req, res) => {
  res.json({ data: schedule(assets.readAsset(req.body || {})) });
});

router.get('/:id', async (req, res) => {
  res.json({ data: visible(req, await assets.find(req.company.id, req.params.id)) });
});

router.post('/', async (req, res) => {
  assertMayLink(req);
  const { id } = await assets.create(req.company.id, req.user.id, req.body || {});
  res.status(201).json({ data: await assets.find(req.company.id, id) });
});

router.put('/:id', async (req, res) => {
  await assets.update(req.company.id, req.user.id, req.params.id, req.body || {}, (row) => {
    assertVersion(req, row);
    assertMayLink(req, row);
  });
  res.json({ data: visible(req, await assets.find(req.company.id, req.params.id)) });
});

router.delete('/:id', async (req, res) => {
  await assets.remove(req.company.id, req.user.id, req.params.id);
  res.json({ ok: true });
});

module.exports = router;
