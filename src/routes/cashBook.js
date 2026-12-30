'use strict';

const express = require('express');
const cashBook = require('../cashBook');
const { toCsv } = require('../exports');
const { contentDisposition } = require('../http');
const { assertCan } = require('../permissions');
const { businessToday } = require('../utils');
const router = express.Router();

const uiLocale = (req) => (req.user && req.user.locale === 'en' ? 'en' : 'de');

/** Kinds of entries in the CSV file, German and English. */
const KIND_NAMES = {
  opening: ['Anfangsbestand', 'Opening balance'],
  payment: ['Zahlung', 'Payment'],
  refund: ['Rückzahlung', 'Refund'],
  expense: ['Ausgabe', 'Expense'],
  private_in: ['Privateinlage', 'Private deposit'],
  private_out: ['Privatentnahme', 'Private withdrawal'],
  bank_in: ['Abhebung von der Bank', 'Cash from the bank'],
  bank_out: ['Einzahlung auf die Bank', 'Cash to the bank'],
  count: ['Kassensturz', 'Cash count'],
};
const fixed = (n) => (n === null ? '' : n.toFixed(2));
const COLUMNS = [
  { de: 'Nr.', en: 'No.', value: (r) => r.seq },
  { de: 'Datum', en: 'Date', value: (r) => r.entry_date },
  { de: 'Art', en: 'Type', value: (r, en) => KIND_NAMES[r.kind][en ? 1 : 0] },
  { de: 'Beleg', en: 'Document', value: (r) => r.reference },
  { de: 'Text', en: 'Text', value: (r) => r.note },
  { de: 'Einnahme', en: 'Received', value: (r) => (r.amount > 0 ? fixed(r.amount) : '') },
  { de: 'Ausgabe', en: 'Paid out', value: (r) => (r.amount < 0 ? fixed(-r.amount) : '') },
  { de: 'Bestand', en: 'Balance', value: (r) => fixed(r.balance) },
  { de: 'Gezählt', en: 'Counted', value: (r) => fixed(r.counted) },
  { de: 'Gegenbuchung zu Nr.', en: 'Reverses no.', value: (r) => r.reverses_seq ?? '' },
  { de: 'Erfasst am', en: 'Recorded on', value: (r) => r.recorded_on },
  { de: 'Erfasst von', en: 'Recorded by', value: (r) => r.user_name || '' },
];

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
    const columns = COLUMNS.map((c) => ({ label: en ? c.en : c.de, value: (r) => c.value(r, en) }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `${en ? 'cash-book' : 'kassenbuch'}-${report.period}.csv`));
    return res.send(toCsv(columns, report.entries));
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
