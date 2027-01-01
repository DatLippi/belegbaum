'use strict';

const express = require('express');
const { contentDisposition, exclusive } = require('../http');
const exports_ = require('../exports');
const datev = require('../datev');
const crypto = require('crypto');
const { requireModule, assertCan, MODULE_IDS } = require('../permissions');
const { writeCompanyExport } = require('../companyExport');
const { log, businessToday } = require('../utils');
const monitoring = require('../monitoring');
const router = express.Router();

/* ---------- Everything of the company in one ZIP file ---------- */

// Limit of its own: the download lasts as long as the receiver needs and must not keep others from their CSV and DATEV files
const oneDownload = exclusive({ max: Number(process.env.BELEGBAUM_EXPORT_CONCURRENCY) || 2, message: 'An export is already running – please wait a moment and try again.' });

/** The file holds every module including the team, so every right is needed; only owners and administrators have them all. */
function assertEverything(req) {
  for (const mod of MODULE_IDS) assertCan(req, mod, mod === 'admin' ? 'write' : 'read');
}

/**
 * Downloads that were asked for and not fetched yet: key → who may fetch it. The POST writes the log entry, the GET only reads, so that
 * the browser can save the file while it arrives instead of holding it in memory.
 * @type {Map<string, { companyId: number, userId: number, expires: number }>}
 */
const tickets = new Map();
const TICKET_MS = 2 * 60 * 1000;

router.post('/company', oneDownload, async (req, res) => {
  assertEverything(req);
  for (const [key, t] of tickets) if (t.expires < Date.now() || (t.companyId === req.company.id && t.userId === req.user.id)) tickets.delete(key);
  await log(req.company.id, req.user.id, 'company', req.company.id, 'data_export', 'Alle Daten der Firma als ZIP-Datei angefordert');
  const key = crypto.randomBytes(24).toString('base64url');
  tickets.set(key, { companyId: req.company.id, userId: req.user.id, expires: Date.now() + TICKET_MS });
  res.status(201).json({ data: { url: `/api/exports/company/${key}`, expires_in: TICKET_MS / 1000 } });
});

router.get('/company/:key', oneDownload, async (req, res) => {
  assertEverything(req);
  const ticket = tickets.get(req.params.key);
  if (!ticket || ticket.expires < Date.now() || ticket.companyId !== req.company.id || ticket.userId !== req.user.id) {
    return res.status(404).json({ error: 'This download has expired. Please start it again.' });
  }
  if (req.method === 'HEAD') return res.end();
  tickets.delete(req.params.key);
  const name = String(req.company.name || '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `belegbaum-${name ? `${name}-` : ''}${businessToday()}.zip`));
  try {
    await writeCompanyExport(res, req.company, { locale: req.user.locale === 'en' ? 'en' : 'de' });
    res.end();
  } catch (e) {
    if (!res.headersSent && !res.destroyed) {
      res.removeHeader('Content-Disposition');
      throw e;
    }
    // Part of the file is already on its way: break off, so that the browser reports a failed download instead of saving half a file
    if (!res.destroyed && !e.status) monitoring.captureError(e, { source: 'export', req });
    res.destroy();
  }
});

/* ---------- Single files ---------- */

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
