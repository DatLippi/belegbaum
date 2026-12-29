'use strict';

const express = require('express');
const { contentDisposition } = require('./http');
const orders = require('./orderDocuments');
const { assertVersion } = require('./concurrency');
const { parsePagination, fetchPage } = require('./pagination');
const { assertCan } = require('./permissions');
const { generateOrderDocumentPdf } = require('./pdfService');

/**
 * Routes for order confirmations and delivery notes; both kinds behave the same.
 * @param {'order_confirmation' | 'delivery_note'} kind
 */
function orderDocumentRouter(kind) {
  const router = express.Router();
  /** Load a document of the company; without one the answer is 404. */
  const load = async (req, res) => {
    const doc = await orders.getOrderDocument(req.company.id, kind, req.params.id);
    if (!doc) res.status(404).json({ error: 'Document not found' });
    return doc;
  };

  /** Conflict check for a row under lock; the 409 shows no prices of a delivery note either. */
  const versionCheck = (req) => (row) => assertVersion(req, row, () => orders.withoutPrices({ ...row }));

  router.get('/', async (req, res) => {
    const { q = '', status = '', client_id = '', from = '', to = '' } = req.query;
    const params = [req.company.id, kind];
    let where = 'd.company_id = ? AND d.kind = ?';
    const add = (sql, ...values) => { where += ` AND ${sql}`; params.push(...values); };
    if (status) add('d.status = ?', status);
    if (client_id) add('d.client_id = ?', client_id);
    if (from) add('d.document_date >= ?', from);
    if (to) add('d.document_date <= ?', to);
    if (q) add('(d.number ILIKE ? OR d.source_number ILIKE ? OR d.po_number ILIKE ? OR c.name ILIKE ?)', ...Array(4).fill(`%${q}%`));
    const tables = `FROM order_documents d JOIN clients c ON c.id = d.client_id AND c.company_id = d.company_id WHERE ${where}`;
    const { rows, total, limit, offset } = await fetchPage(
      `SELECT d.*, c.name AS client_name ${tables} ORDER BY d.document_date DESC, d.id DESC`,
      `SELECT COUNT(*) AS n ${tables}`,
      params,
      parsePagination(req.query)
    );
    res.json({ data: rows.map(orders.withoutPrices), total, limit, offset });
  });

  router.get('/:id', async (req, res) => {
    const doc = await load(req, res);
    if (doc) res.json({ data: doc });
  });

  router.post('/', async (req, res) => {
    const b = req.body || {};
    // The source belongs to its own module: without its read right nobody copies items out of it
    assertCan(req, b.quote_id ? 'quotes' : 'invoices', 'read');
    res.status(201).json({ data: await orders.createOrderDocument(req.company, kind, b, req.user.id) });
  });

  router.put('/:id', async (req, res) => {
    const doc = await orders.updateOrderDocument(req.company, kind, req.params.id, req.body || {}, req.user.id, versionCheck(req));
    res.json({ data: doc });
  });

  router.post('/:id/status', async (req, res) => {
    res.json({ data: await orders.setOrderDocumentStatus(req.company, kind, req.params.id, (req.body || {}).status, req.user.id, versionCheck(req)) });
  });

  router.delete('/:id', async (req, res) => {
    await orders.deleteOrderDocument(req.company, kind, req.params.id, req.user.id, versionCheck(req));
    res.json({ ok: true });
  });

  router.get('/:id/pdf', async (req, res) => {
    const doc = await load(req, res);
    if (!doc) return;
    const buffer = await generateOrderDocumentPdf(doc, req.company);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `${doc.number}.pdf`));
    res.send(buffer);
  });

  return router;
}

module.exports = { orderDocumentRouter };
