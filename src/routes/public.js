'use strict';

const express = require('express');
const db = require('../db');
const { generateInvoicePdf, generateQuotePdf, createPdfCache } = require('../pdfService');
const { deriveInvoiceStatus } = require('../utils');
const { acceptQuote, getInvoiceForEinvoice } = require('../documents');
const { publicCompany, publicClient, customerDocument, customerItem } = require('../redact');
const { rateLimit, limitKeyIp, contentDisposition } = require('../http');
const router = express.Router();

const companyFor = (companyId) => db.get('SELECT * FROM companies WHERE id=?', companyId);

// Wiederholte Abrufe desselben Beleg-PDFs (auch von vielen IPs) 60 s lang aus dem Speicher.
// Der Schlüssel enthält Änderungsstand, Status und Zahlungen – geänderte Belege werden sofort neu erzeugt.
// Schlüssel enthält Änderungszeit/Stand → 10 min sicher (teurer, unauthentisierter Pfad)
const cachedPdf = createPdfCache({ ttlMs: 10 * 60 * 1000 });
const pdfKey = (kind, d) => [kind, d.id, new Date(d.updated_at).getTime(), d.status, d.total, d.amount_paid].join('|');

/* --- E-Mail-Öffnungs-Tracking (Zähl-Pixel) ---
 * Antwortet IMMER mit demselben 1x1-GIF (auch bei unbekanntem Token oder überschrittenem Limit),
 * damit sich gültige Token nicht erraten lassen. Es werden weder IP noch User-Agent gespeichert
 * und der Rechnungsstatus wird nie verändert – die Öffnung ist nur ein Hinweis („vermutlich geöffnet“). */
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
  // Bei Überschreitung des Limits weiterhin das Bild liefern, aber nichts mehr zählen.
  if (TRACK_TOKEN.test(token) && trackLimiter.check(limitKeyIp(req)).allowed) {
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
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  const company = await companyFor(inv.company_id);
  const client = await db.get('SELECT * FROM clients WHERE id=?', inv.client_id);
  const items = await db.all('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort_order', inv.id);
  if (inv.status === 'sent') {
    // bedingt: eine parallele Stornierung o. Ä. nicht überschreiben
    await db.run(`UPDATE invoices SET status='viewed' WHERE id=? AND status='sent'`, inv.id);
  }
  inv.balance = Math.round((inv.total - inv.amount_paid) * 100) / 100;
  inv.effective_status = deriveInvoiceStatus(inv);
  res.json({ data: { invoice: customerDocument(inv), company: publicCompany(company), client: publicClient(client), items: items.map(customerItem) } });
});

router.get('/invoice/:token/pdf', async (req, res) => {
  const inv = await db.get("SELECT * FROM invoices WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  const buffer = await cachedPdf(pdfKey('invoice', inv), async () => {
    // Vollständig laden (Anzahlungen, Ursprungsrechnung) – bei eingeschaltetem ZUGFeRD wird die E-Rechnung eingebettet
    const full = await getInvoiceForEinvoice(inv.company_id, inv.id);
    return generateInvoicePdf(full, await companyFor(inv.company_id), { einvoice: true });
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `${inv.number}.pdf`));
  res.send(buffer);
});

router.get('/quote/:token', async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  const company = await companyFor(q.company_id);
  const client = await db.get('SELECT * FROM clients WHERE id=?', q.client_id);
  const items = await db.all('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort_order', q.id);
  if (q.status === 'sent') await db.run(`UPDATE quotes SET status='viewed' WHERE id=? AND status='sent'`, q.id);
  res.json({ data: { quote: customerDocument(q), company: publicCompany(company), client: publicClient(client), items: items.map(customerItem) } });
});

router.get('/quote/:token/pdf', async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE public_token=? AND status <> 'draft'", req.params.token);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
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
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  const b = req.body || {};
  // Nur offene, nicht abgelaufene Angebote, genau einmal; mit Protokoll und Archiv-Snapshot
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
