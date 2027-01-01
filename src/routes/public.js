'use strict';

const express = require('express');
const db = require('../db');
const { generateInvoicePdf, generateQuotePdf, createPdfCache } = require('../pdfService');
const { deriveInvoiceStatus, openAmount } = require('../utils');
const { discountOffer } = require('../cashDiscount');
const { acceptQuote, getInvoiceForEinvoice } = require('../documents');
const { publicCompany, publicClient, customerDocument, customerItem } = require('../redact');
const { rateLimit, limitKeyIp, contentDisposition } = require('../http');
const demoMode = require('../demoMode');
const router = express.Router();

const companyFor = (companyId) => db.get('SELECT * FROM companies WHERE id=?', companyId);

// Serve repeated requests for the same document PDF (also from many IPs) from memory for 60 s.
// The key contains modification state, status and payments – changed documents are generated again at once.
// The key contains modification time/state → safe for 10 min (expensive, unauthenticated path)
const cachedPdf = createPdfCache({ ttlMs: 10 * 60 * 1000 });
const pdfKey = (kind, d) => [kind, d.id, new Date(d.updated_at).getTime(), d.status, d.total, d.amount_paid].join('|');

/*
 * --- Email open tracking (tracking pixel) ---
 * ALWAYS answers with the same 1x1 GIF (also for an unknown token or an exceeded limit),
 * so that valid tokens cannot be guessed. Neither IP nor user agent is stored,
 * and the invoice status is never changed – the opening is only an indication ("probably opened").
 */
const TRACK_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const TRACK_TOKEN = /^[a-f0-9]{32}$/;
const MAX_OPEN_COUNT = 1000;
const trackLimiter = rateLimit({
  windowMs: Number(process.env.BELEGBAUM_RATELIMIT_WINDOW_MS || 60000),
  max: Number(process.env.BELEGBAUM_TRACK_RATELIMIT_MAX || 300),
  prefix: 'track',
}).limiter;

router.get('/track/:token.gif', async (req, res) => {
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' });
  const token = String(req.params.token || '');
  // When the limit is exceeded, still deliver the image but stop counting.
  if (!demoMode.enabled() && TRACK_TOKEN.test(token) && trackLimiter.check(limitKeyIp(req)).allowed) {
    await db.run(
      `UPDATE email_log SET opened_at = COALESCE(opened_at, now()), open_count = LEAST(open_count + 1, ?)
       WHERE tracking_token = ?`,
      MAX_OPEN_COUNT,
      token
    );
  }
  res.end(TRACK_GIF);
});

router.get('/invoice/:token', async (req, res) => {
  const inv = await db.get("SELECT * FROM invoices WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  const company = await companyFor(inv.company_id);
  const client = await db.get('SELECT * FROM clients WHERE id=?', inv.client_id);
  const items = await db.all('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort_order', inv.id);
  if (inv.status === 'sent' && !demoMode.enabled()) {
    // conditional: do not overwrite a parallel cancellation or the like
    await db.run(`UPDATE invoices SET status='viewed' WHERE id=? AND status='sent'`, inv.id);
  }
  inv.balance = openAmount(inv);
  inv.cash_discount = discountOffer(inv);
  inv.effective_status = deriveInvoiceStatus(inv);
  res.json({ data: { invoice: customerDocument(inv), company: publicCompany(company), client: publicClient(client), items: items.map(customerItem) } });
});

router.get('/invoice/:token/pdf', async (req, res) => {
  const inv = await db.get("SELECT * FROM invoices WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  // Load completely (deposits, original invoice) – with ZUGFeRD switched on the e-invoice is embedded
  const full = await getInvoiceForEinvoice(inv.company_id, inv.id);
  const company = await companyFor(inv.company_id);
  // A credit note or new bank details do not change the invoice row, but the old GiroCode must not be served any more
  const key = [pdfKey('invoice', inv), full.credited, company.girocode, company.bank_details].join('|');
  const buffer = await cachedPdf(key, () => generateInvoicePdf(full, company, { einvoice: true }));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `${inv.number}.pdf`));
  res.send(buffer);
});

router.get('/quote/:token', async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!q) return res.status(404).json({ error: 'Quote not found' });
  const company = await companyFor(q.company_id);
  const client = await db.get('SELECT * FROM clients WHERE id=?', q.client_id);
  const items = await db.all('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort_order', q.id);
  if (q.status === 'sent' && !demoMode.enabled()) await db.run(`UPDATE quotes SET status='viewed' WHERE id=? AND status='sent'`, q.id);
  res.json({ data: { quote: customerDocument(q), company: publicCompany(company), client: publicClient(client), items: items.map(customerItem) } });
});

router.get('/quote/:token/pdf', async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!q) return res.status(404).json({ error: 'Quote not found' });
  const buffer = await cachedPdf(pdfKey('quote', q), async () => {
    q.items = await db.all('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort_order', q.id);
    q.client = await db.get('SELECT * FROM clients WHERE id=?', q.client_id);
    return generateQuotePdf(q, await companyFor(q.company_id));
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `${q.number}.pdf`));
  res.send(buffer);
});

router.post('/quote/:token/approve', async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!q) return res.status(404).json({ error: 'Quote not found' });
  const b = req.body || {};
  // Only open quotes that have not expired, exactly once; with log entry and archive snapshot
  await acceptQuote(q, {
    signerName: b.signer_name || '',
    signerEmail: b.signer_email || '',
    signatureData: b.signature_data || '',
    ip: req.ip || '',
    action: 'approved',
    message: `Angebot ${q.number} vom Kunden angenommen${b.signer_name ? ' (' + b.signer_name + ')' : ''}`,
  });
  res.json({ ok: true });
});

module.exports = router;
