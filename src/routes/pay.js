'use strict';

/**
 * Öffentliche Zahlungsabläufe (Rückkehr vom Anbieter, Abbruch, Webhooks).
 *
 * - `GET /api/pay/return/:token` – Rückkehr des Kunden nach der Zahlung. Der Status wird
 *   beim Anbieter abgefragt (nie der URL vertrauen) und übernommen; danach Weiterleitung
 *   ins Kundenportal (`#/portal?pay=<status>`).
 * - `GET /api/pay/cancel/:token` – Abbruch beim Anbieter, offener Vorgang wird beendet.
 * - `POST /api/pay/webhook/:id/:key` – Webhook des Zahlungsanbieters. Der Rohkörper wird
 *   für die Signaturprüfung benötigt: `express.json` in `server.js` legt ihn in `req.rawBody`
 *   ab; für Nicht-JSON-Kodierungen fängt `express.raw` hier den Körper ein.
 *
 * Token bzw. Webhook-Schlüssel sind zufällig und lang (`payment_attempts.token`,
 * `company_gateways.webhook_key`) – nicht erratbar.
 */
const express = require('express');
const onlinePayments = require('../onlinePayments');
const router = express.Router();

/** Portal-Ziel je Vorgangsstatus (Query-Parameter `pay` für das Portal-Frontend). */
const PORTAL_PAY = {
  succeeded: 'success',
  pending: 'pending',
  failed: 'failed',
  cancelled: 'cancel',
};

function portalRedirect(res, status, invoiceId) {
  const pay = PORTAL_PAY[status] || 'failed';
  const invoice = invoiceId ? `&invoice=${invoiceId}` : '';
  res.redirect(303, `/#/portal?pay=${pay}${invoice}`);
}

router.get('/return/:token', async (req, res) => {
  const r = await onlinePayments.handleReturn(req.params.token);
  portalRedirect(res, r.status, r.invoice_id);
});

router.get('/cancel/:token', async (req, res) => {
  const r = await onlinePayments.handleCancel(req.params.token);
  portalRedirect(res, r.status, r.invoice_id);
});

router.post('/webhook/:id/:key', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  // JSON-Körper hat express.json bereits konsumiert (Rohdaten in req.rawBody);
  // andernfalls hat express.raw hier einen Buffer gelegt.
  const rawBody = req.rawBody && req.rawBody.length ? req.rawBody : req.body;
  const r = await onlinePayments.handleWebhook(req.params.id, req.params.key, { headers: req.headers, rawBody });
  res.json({ received: r.received, handled: r.handled });
});

module.exports = router;
