'use strict';

/**
 * Konfiguration der Zahlungsanbieter je Firma (geschützt, für die Einstellungen).
 *
 * - `GET /api/gateways` – alle Anbieter mit Feldern, Secret-Hinweisen (nie die Werte)
 *   und der Webhook-URL (inkl. geheimem Schlüssel im Pfad).
 * - `PUT /api/gateways/:gateway` – Konfiguration speichern. Leere Secret-Felder lassen
 *   gespeicherte Werte unverändert; Alt-Spalten (`companies.stripe_*`) wandern verschlüsselt
 *   in `company_gateways` und werden geleert.
 * - `POST /api/gateways/:gateway/test` – Zugangsdaten beim Anbieter prüfen.
 */
const express = require('express');
const gatewayConfig = require('../gatewayConfig');
const gateways = require('../integrations');
const onlinePayments = require('../onlinePayments');
const { denyApiToken } = require('../auth');
const { log } = require('../utils');
const router = express.Router();

const { httpError } = require('../errorHandler');
// Webhook-URL enthält einen geheimen Schlüssel; sie gehört nicht in Viewer-/API-Token-Antworten.
const canSeeWebhook = (req) => !req.viaApiToken && req.can('admin', 'read');

router.get('/', async (req, res) => {
  const entries = await gatewayConfig.load(req.company);
  res.json({ data: entries.map((e) => gatewayConfig.view(e, onlinePayments.baseUrl(req), canSeeWebhook(req))) });
});

router.put('/:gateway', async (req, res) => {
  const entry = await gatewayConfig.save(req.company, req.params.gateway, req.body || {});
  res.json({ data: gatewayConfig.view(entry, onlinePayments.baseUrl(req), canSeeWebhook(req)) });
});

/** Webhook-Schlüssel erneuern: alte Webhook-URL sofort ungültig (beim Anbieter die neue URL eintragen). */
router.post('/:gateway/rotate-webhook-key', denyApiToken, async (req, res) => {
  const entry = await gatewayConfig.rotateWebhookKey(req.company, req.params.gateway);
  if (!entry) throw httpError(404, 'Zahlungsanbieter ist nicht eingerichtet');
  await log(req.company.id, req.user.id, 'company', req.company.id, 'gateway_webhook_key', `Webhook-Schlüssel für ${req.params.gateway} erneuert`);
  res.json({ data: gatewayConfig.view(entry, onlinePayments.baseUrl(req), canSeeWebhook(req)) });
});

router.post('/:gateway/test', async (req, res) => {
  const driver = gateways.get(req.params.gateway);
  if (!driver || !gateways.allowed(driver.id)) throw httpError(404, 'Unbekannter Zahlungsanbieter');
  if (typeof driver.testConnection !== 'function') throw httpError(400, 'Für diesen Anbieter gibt es keinen Verbindungstest.');
  const entry = await gatewayConfig.get(req.company, req.params.gateway);
  if (require('../gatewayConfig').sandboxOnly() && ['stripe', 'paypal'].includes(entry.gateway) &&
      (!entry.test_mode || (entry.gateway === 'stripe' && !String(entry.config.secret_key || '').startsWith('sk_test_')))) {
    throw httpError(400, 'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) nur Sandbox-Zahlungsanbieter testen.');
  }
  if (entry.config_error) throw httpError(400, entry.config_error);
  const result = await driver.testConnection({ cfg: entry.config, testMode: entry.test_mode });
  res.json({ data: result });
});

module.exports = router;
