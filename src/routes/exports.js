'use strict';

const express = require('express');
const { contentDisposition, exclusive } = require('../http');
const exports_ = require('../exports');
const datev = require('../datev');
const { requireModule } = require('../permissions');
const router = express.Router();

// Exports load all rows of the period into memory (deliberately not truncated – accounting data). So that parallel
// requests do not overload the server: at most one export per company and a few across the instance (otherwise 429).
router.use(exclusive({ max: Number(process.env.BELEGBAUM_EXPORT_CONCURRENCY) || 2, message: 'An export is already running – please wait a moment and try again.' }));

// In addition to the module "exports" (mount) every file needs a read right for its sources – per route, not via
// req.path (Express routes without regard to upper/lower case and with a trailing slash; it could be bypassed
// otherwise).
const needs = (...mods) => mods.map((m) => requireModule(m, 'read'));
const send = (res, filename, content) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', filename));
  res.send(content);
};

router.get('/invoices.csv', ...needs('invoices'), async (req, res) =>
  send(res, 'rechnungen.csv', await exports_.invoiceList(req.company, { from: req.query.from, to: req.query.to }))
);
router.get('/expenses.csv', ...needs('expenses'), async (req, res) =>
  send(res, 'ausgaben.csv', await exports_.expenseList(req.company, { from: req.query.from, to: req.query.to }))
);
router.get('/payments.csv', ...needs('payments'), async (req, res) =>
  send(res, 'zahlungen.csv', await exports_.paymentList(req.company, { from: req.query.from, to: req.query.to }))
);
router.get('/clients.csv', ...needs('clients'), async (req, res) => send(res, 'kunden.csv', await exports_.clientList(req.company)));
router.get('/products.csv', ...needs('products'), async (req, res) => send(res, 'produkte.csv', await exports_.productList(req.company)));
router.get('/datev.csv', ...needs('invoices', 'expenses'), async (req, res) => {
  const { filename, content } = await datev.bookingBatch(req.company, { from: req.query.from, to: req.query.to });
  send(res, filename, content);
});
/** Before the download: number of bookings and the documents that the batch cannot contain. */
router.get('/datev/check', ...needs('invoices', 'expenses'), async (req, res) =>
  res.json({ data: await datev.checkBatch(req.company, { from: req.query.from, to: req.query.to }) })
);

module.exports = router;
