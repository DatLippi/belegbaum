'use strict';

const express = require('express');
const { contentDisposition, exclusive } = require('../http');
const exports_ = require('../exports');
const { requireModule } = require('../permissions');
const router = express.Router();

// Exporte laden alle Zeilen des Zeitraums in den Speicher (bewusst ungekürzt – Buchhaltungsdaten). Damit parallele
// Anfragen den Server nicht auslasten: höchstens ein Export je Firma und wenige instanzweit (sonst 429).
router.use(exclusive({ max: Number(process.env.BELEGBAUM_EXPORT_CONCURRENCY) || 2, message: 'Es läuft bereits ein Export – bitte kurz warten und erneut versuchen.' }));

// Zusätzlich zum Modul „exports“ (Mount) braucht jede Datei Leserecht auf ihre Quellen – je Route, nicht über
// req.path (Express routet ohne Groß-/Kleinschreibung und mit Schrägstrich am Ende; sonst umgehbar).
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
router.get('/datev.csv', ...needs('invoices', 'expenses'), async (req, res) =>
  send(res, 'datev-buchungsstapel.csv', await exports_.datevExtf(req.company, { from: req.query.from, to: req.query.to }))
);

module.exports = router;
