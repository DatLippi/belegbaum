'use strict';

/**
 * Plugin-Registry für Zahlungsanbieter.
 *
 * Ein Treiber ist ein Modul mit
 * `{ id, label, methods, defaultMethods, configFields, currencies?, isConfigured(cfg),
 *    createCheckout?(ctx), confirmReturn?(ctx), parseWebhook?(ctx), testConnection?(ctx), instructions? }`.
 * Die Konfiguration je Firma liegt verschlüsselt in `company_gateways` (`src/gatewayConfig.js`),
 * den Bezahlablauf steuert `src/onlinePayments.js` – neue Anbieter nur hier registrieren.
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
 * Bietet diese Instanz den Anbieter an? `BELEGBAUM_GATEWAYS` ist eine kommagetrennte Liste von Anbieter-IDs
 * (z. B. `bank_transfer` für die Beta); leer heißt alle. Ein nicht angebotener Anbieter fehlt in den Einstellungen,
 * im Kundenportal und bei Webhooks. `get()` findet ihn weiter, damit ältere Zahlungsvorgänge ihre Bezeichnung behalten.
 * @param {string} id
 * @returns {boolean}
 */
function allowed(id) {
  const raw = String(process.env.BELEGBAUM_GATEWAYS || '').trim();
  if (!raw) return true;
  return raw.split(',').map((s) => s.trim().toLowerCase()).includes(id);
}

/** Die Anbieter, die diese Instanz anbietet (siehe `allowed`). */
function list() {
  return [...registry.values()].filter((g) => allowed(g.id));
}

register(require('./stripe'));
register(require('./paypal'));
register(require('./bank_transfer'));

module.exports = { register, get, list, allowed };
