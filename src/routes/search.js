'use strict';

const express = require('express');
const db = require('../db');
const { deriveInvoiceStatus } = require('../utils');
const router = express.Router();

/** Groups that belong to the module of another document type. */
const GROUP_MODULE = { order_confirmations: 'quotes', delivery_notes: 'invoices' };

/** Global search across the most important entities (grouped result). */
router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const per = Math.min(Math.max(Number(req.query.limit) || 5, 1), 20);
  if (q.length < 2) return res.json({ data: { q, results: {} } });
  // Search %, _ and \ literally (the default escape character of LIKE is the backslash)
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const cid = req.company.id;

  const orderDocuments = (kind) =>
    db.all(
      `SELECT d.id, d.number, d.status, d.document_date, c.name AS client_name
       FROM order_documents d JOIN clients c ON c.id=d.client_id
       WHERE d.company_id=? AND d.kind=? AND (d.number ILIKE ? OR d.source_number ILIKE ? OR c.name ILIKE ?)
       ORDER BY d.document_date DESC, d.id DESC LIMIT ?`,
      cid, kind, like, like, like, per
    );

  // Search only groups for which there is a read right (group name = module name, apart from GROUP_MODULE).
  const queries = {
    clients: () =>
      db.all(
        `SELECT id, name, email, city FROM clients
         WHERE company_id=? AND (name ILIKE ? OR email ILIKE ? OR contact_name ILIKE ?) ORDER BY name LIMIT ?`,
        cid, like, like, like, per
      ),
    invoices: () =>
      db.all(
        `SELECT i.id, i.number, i.status, i.total, i.currency, i.invoice_date, i.is_legacy, c.name AS client_name
         FROM invoices i JOIN clients c ON c.id=i.client_id
         WHERE i.company_id=? AND (i.number ILIKE ? OR i.po_number ILIKE ? OR c.name ILIKE ?)
         ORDER BY i.invoice_date DESC, i.id DESC LIMIT ?`,
        cid, like, like, like, per
      ),
    quotes: () =>
      db.all(
        `SELECT qt.id, qt.number, qt.status, qt.total, qt.currency, qt.quote_date, c.name AS client_name
         FROM quotes qt JOIN clients c ON c.id=qt.client_id
         WHERE qt.company_id=? AND (qt.number ILIKE ? OR c.name ILIKE ?)
         ORDER BY qt.quote_date DESC, qt.id DESC LIMIT ?`,
        cid, like, like, per
      ),
    order_confirmations: () => orderDocuments('order_confirmation'),
    delivery_notes: () => orderDocuments('delivery_note'),
    payments: () =>
      db.all(
        `SELECT p.id, p.number, p.payment_date, p.amount, COALESCE(i.currency, '') AS currency, c.name AS client_name
         FROM payments p JOIN clients c ON c.id=p.client_id LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
         WHERE p.company_id=? AND (p.number ILIKE ? OR p.transaction_reference ILIKE ? OR c.name ILIKE ?)
         ORDER BY p.payment_date DESC, p.id DESC LIMIT ?`,
        cid, like, like, like, per
      ),
    expenses: () =>
      db.all(
        `SELECT id, vendor, category, amount, currency, expense_date FROM expenses
         WHERE company_id=? AND (vendor ILIKE ? OR category ILIKE ? OR notes ILIKE ?)
         ORDER BY expense_date DESC, id DESC LIMIT ?`,
        cid, like, like, like, per
      ),
    products: () =>
      db.all(
        `SELECT id, name, price, unit FROM products
         WHERE company_id=? AND (name ILIKE ? OR description ILIKE ?) ORDER BY name LIMIT ?`,
        cid, like, like, per
      ),
  };
  const groups = Object.keys(queries).filter((g) => req.can(GROUP_MODULE[g] || g, 'read'));
  const rows = await Promise.all(groups.map((g) => queries[g]()));
  const results = Object.fromEntries(groups.map((g, i) => [g, rows[i]]));
  if (results.invoices) for (const r of results.invoices) r.effective_status = deriveInvoiceStatus(r);
  res.json({ data: { q, results } });
});

module.exports = router;
