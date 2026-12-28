'use strict';

/**
 * Public payment flows (return from the provider, cancellation, webhooks).
 *
 * - `GET /api/pay/return/:token` – the client returns after the payment. The status is queried
 *   at the provider (never trust the URL) and taken over; then a redirect to the customer
 *   portal (`#/portal?pay=<status>`).
 * - `GET /api/pay/cancel/:token` – cancellation at the provider, the open attempt is ended.
 * - `POST /api/pay/webhook/:id/:key` – webhook of the payment provider. The raw body is needed
 *   for checking the signature: `express.json` in `server.js` stores it in `req.rawBody`;
 *   for non-JSON encodings `express.raw` captures the body here.
 *
 * Token and webhook key are random and long (`payment_attempts.token`,
 * `company_gateways.webhook_key`) – not guessable.
 */
const express = require('express');
const onlinePayments = require('../onlinePayments');
const router = express.Router();

/** Portal target per attempt status (query parameter `pay` for the portal frontend). */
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
  // express.json has already consumed a JSON body (raw data in req.rawBody);
  // otherwise express.raw has placed a buffer here.
  const rawBody = req.rawBody && req.rawBody.length ? req.rawBody : req.body;
  const r = await onlinePayments.handleWebhook(req.params.id, req.params.key, { headers: req.headers, rawBody });
  res.json({ received: r.received, handled: r.handled });
});

module.exports = router;
