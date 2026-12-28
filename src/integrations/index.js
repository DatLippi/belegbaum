'use strict';

/**
 * Plugin registry for payment providers.
 *
 * A driver is a module with
 * `{ id, label, methods, defaultMethods, configFields, currencies?, isConfigured(cfg),
 *    createCheckout?(ctx), confirmReturn?(ctx), parseWebhook?(ctx), testConnection?(ctx), instructions? }`.
 * The configuration per company is stored encrypted in `company_gateways` (`src/gatewayConfig.js`),
 * `src/onlinePayments.js` controls the payment flow – register new providers only here.
 */

const registry = new Map();

function register(gateway) {
  if (!gateway || !gateway.id) throw new Error('Gateway braucht eine id');
  registry.set(gateway.id, gateway);
  return gateway;
}

function get(id) {
  return registry.get(id) || null;
}

/**
 * Does this instance offer the provider? `BELEGBAUM_GATEWAYS` is a comma-separated list of provider IDs
 * (e.g. `bank_transfer` for the beta); empty means all. A provider that is not offered is missing from the settings,
 * the customer portal and webhooks. `get()` still finds it, so that older payment attempts keep their label.
 * @param {string} id
 * @returns {boolean}
 */
function allowed(id) {
  const raw = String(process.env.BELEGBAUM_GATEWAYS || '').trim();
  if (!raw) return true;
  return raw.split(',').map((s) => s.trim().toLowerCase()).includes(id);
}

/** The providers that this instance offers (see `allowed`). */
function list() {
  return [...registry.values()].filter((g) => allowed(g.id));
}

register(require('./stripe'));
register(require('./paypal'));
register(require('./bank_transfer'));

module.exports = { register, get, list, allowed };
