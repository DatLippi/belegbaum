'use strict';

const express = require('express');
const cashBook = require('../cashBook');
const { contentDisposition } = require('../http');
const { assertCan } = require('../permissions');
const { businessToday } = require('../utils');
const router = express.Router();

const uiLocale = (req) => (req.user && req.user.locale === 'en' ? 'en' : 'de');

// The entries name clients and vendors: besides "payments" (mount) the read right for expenses applies
router.use((req, res, next) => {
  assertCan(req, 'expenses', 'read');
  next();
});

/** Month or year with the running balance; `?format=csv` as a file. */
router.get('/', async (req, res) => {
  if (!req.company.cash_book) return res.status(409).json({ error: 'The cash book is switched off. You can switch it on in the settings of the company.' });
  const report = await cashBook.report(req.company, req.query.period || businessToday().slice(0, 7));
  if (req.query.format === 'csv') {
    const en = uiLocale(req) === 'en';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `${en ? 'cash-book' : 'kassenbuch'}-${report.period}.csv`));
    return res.send(cashBook.entriesCsv(report.entries, en));
  }
  res.json({ data: report });
});

/** Opening entry. It cannot be undone, so it belongs to the administration. */
router.post('/start', async (req, res) => {
  assertCan(req, 'admin', 'write');
  res.status(201).json({ data: await cashBook.start(req.company.id, req.user.id, req.body || {}) });
});

router.post('/entries', async (req, res) => {
  res.status(201).json({ data: await cashBook.addManual(req.company.id, req.user.id, req.body || {}) });
});

router.post('/count', async (req, res) => {
  res.status(201).json({ data: await cashBook.addCount(req.company.id, req.user.id, req.body || {}) });
});

router.post('/entries/:id/correct', async (req, res) => {
  res.status(201).json({ data: await cashBook.correct(req.company.id, req.user.id, req.params.id, req.body || {}) });
});

module.exports = router;
