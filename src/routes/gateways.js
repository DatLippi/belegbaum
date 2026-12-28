'use strict';

/**
 * Configuration of the payment providers per company (protected, for the settings).
 *
 * - `GET /api/gateways` – all providers with fields, hints about secrets (never the values)
 *   and the webhook URL (including the secret key in the path).
 * - `PUT /api/gateways/:gateway` – save the configuration. Empty secret fields leave stored
 *   values unchanged; old columns (`companies.stripe_*`) move, encrypted, to
 *   `company_gateways` and are emptied.
 * - `POST /api/gateways/:gateway/test` – check the credentials at the provider.
 */
const express = require('express');
const gatewayConfig = require('../gatewayConfig');
const gateways = require('../integrations');
const onlinePayments = require('../onlinePayments');
const { denyApiToken } = require('../auth');
const { log } = require('../utils');
const router = express.Router();

const { httpError } = require('../errorHandler');
const { translateError, errorLocale } = require('../errorMessages');
// The webhook URL contains a secret key; it does not belong in responses to viewers/API tokens.
const canSeeWebhook = (req) => !req.viaApiToken && req.can('admin', 'read');

router.get('/', async (req, res) => {
  const entries = await gatewayConfig.load(req.company);
  res.json({ data: entries.map((e) => gatewayConfig.view(e, onlinePayments.baseUrl(req), canSeeWebhook(req))) });
});

router.put('/:gateway', async (req, res) => {
  const entry = await gatewayConfig.save(req.company, req.params.gateway, req.body || {});
  res.json({ data: gatewayConfig.view(entry, onlinePayments.baseUrl(req), canSeeWebhook(req)) });
});

/** Renew the webhook key: the old webhook URL is invalid at once (enter the new URL at the provider). */
router.post('/:gateway/rotate-webhook-key', denyApiToken, async (req, res) => {
  const entry = await gatewayConfig.rotateWebhookKey(req.company, req.params.gateway);
  if (!entry) throw httpError(404, 'Payment provider is not set up');
  await log(req.company.id, req.user.id, 'company', req.company.id, 'gateway_webhook_key', `Webhook-Schlüssel für ${req.params.gateway} erneuert`);
  res.json({ data: gatewayConfig.view(entry, onlinePayments.baseUrl(req), canSeeWebhook(req)) });
});

router.post('/:gateway/test', async (req, res) => {
  const driver = gateways.get(req.params.gateway);
  if (!driver || !gateways.allowed(driver.id)) throw httpError(404, 'Unknown payment provider');
  if (typeof driver.testConnection !== 'function') throw httpError(400, 'There is no connection test for this provider.');
  const entry = await gatewayConfig.get(req.company, req.params.gateway);
  if (require('../gatewayConfig').sandboxOnly() && ['stripe', 'paypal'].includes(entry.gateway) &&
      (!entry.test_mode || (entry.gateway === 'stripe' && !String(entry.config.secret_key || '').startsWith('sk_test_')))) {
    throw httpError(400, 'In sandbox mode (BELEGBAUM_SANDBOX_ONLY), only test sandbox payment providers.');
  }
  if (entry.config_error) throw httpError(400, entry.config_error);
  const result = await driver.testConnection({ cfg: entry.config, testMode: entry.test_mode });
  res.json({ data: { ...result, message: translateError(result.message, errorLocale(req)) } });
});

module.exports = router;
