'use strict';

/**
 * Stripe-Treiber: Kreditkarte und SEPA-Lastschrift über Stripe Checkout. Ohne SDK, per `fetch`.
 *
 * SEPA-Lastschriften sind nach dem Checkout zunächst „in Bearbeitung“ (payment_status `unpaid`)
 * und werden erst per Webhook (`checkout.session.async_payment_succeeded/failed`) endgültig.
 */
const crypto = require('crypto');

const STRIPE_API = 'https://api.stripe.com/v1';
const METHOD_TYPES = { credit_card: 'card', sepa: 'sepa_debit' };
// Währungen ohne Nachkommastellen (Stripe erwartet dort ganze Einheiten)
const ZERO_DECIMAL = ['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'];
const SIGNATURE_TOLERANCE_SEC = 300;

const { httpError } = require('../errorHandler');

function toMinor(amount, currency) {
  const factor = ZERO_DECIMAL.includes(String(currency).toLowerCase()) ? 1 : 100;
  return Math.round(Number(amount) * factor);
}

function fromMinor(value, currency) {
  const factor = ZERO_DECIMAL.includes(String(currency).toLowerCase()) ? 1 : 100;
  return Math.round((Number(value) / factor) * 100) / 100;
}

async function stripeRequest(cfg, method, path, params) {
  const res = await fetch(`${STRIPE_API}${path}`, {
    method,
    headers: {
      Authorization: 'Basic ' + Buffer.from(cfg.secret_key + ':').toString('base64'),
      ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: params ? params.toString() : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw httpError(502, 'Stripe: ' + (data.error ? data.error.message : `HTTP ${res.status}`));
  return data;
}

/** Checkout-Session auf das Ergebnis eines Bezahlvorgangs abbilden. */
function sessionResult(session) {
  const base = {
    providerRef: session.id,
    amount: session.amount_total != null ? fromMinor(session.amount_total, session.currency) : undefined,
    currency: session.currency ? String(session.currency).toUpperCase() : undefined,
    reference: session.payment_intent || session.id,
    clientReference: session.client_reference_id || '',
  };
  if (session.payment_status === 'paid' || session.payment_status === 'no_payment_required') return { ...base, status: 'succeeded' };
  if (session.status === 'complete') return { ...base, status: 'pending' }; // SEPA: Einzug läuft
  if (session.status === 'expired') return { ...base, status: 'cancelled', reason: 'Checkout abgelaufen' };
  return { ...base, status: 'open' };
}

/**
 * Prüft die `Stripe-Signature` (HMAC-SHA256 über `<t>.<rohdaten>`) inkl. Zeitfenster.
 * @param {Buffer|string} rawBody
 */
function verifySignature(rawBody, header, secret, nowMs = Date.now()) {
  if (!header || !secret || rawBody == null) return false;
  let t = null;
  const sigs = [];
  for (const part of String(header).split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') t = Number(v);
    if (k === 'v1' && v) sigs.push(v);
  }
  if (!t || !sigs.length || Math.abs(nowMs / 1000 - t) > SIGNATURE_TOLERANCE_SEC) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  return sigs.some((s) => {
    const given = Buffer.from(s, 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

module.exports = {
  id: 'stripe',
  label: 'Stripe',
  methods: ['credit_card', 'sepa'],
  defaultMethods: ['credit_card'],
  /** SEPA-Lastschrift gibt es nur in Euro. */
  currencies: { sepa: ['EUR'] },
  configFields: [
    { key: 'secret_key', label: 'Secret Key', secret: true, required: true, placeholder: 'sk_live_…' },
    { key: 'publishable_key', label: 'Publishable Key', placeholder: 'pk_live_…' },
    { key: 'webhook_secret', label: 'Webhook-Signing-Secret', secret: true, placeholder: 'whsec_…' },
  ],
  verifySignature,
  toMinor,

  isConfigured(cfg) {
    return !!(cfg && cfg.secret_key);
  },

  /** Legt eine Checkout-Session an → { redirectUrl, providerRef }. */
  async createCheckout({ cfg, company, invoice, client, attempt, method, returnUrl, cancelUrl }) {
    const currency = String(attempt.currency || company.currency || 'EUR').toLowerCase();
    const params = new URLSearchParams();
    params.set('mode', 'payment');
    params.set('success_url', returnUrl);
    params.set('cancel_url', cancelUrl);
    params.set('client_reference_id', `attempt-${attempt.id}`);
    params.set('payment_method_types[0]', METHOD_TYPES[method] || 'card');
    params.set('metadata[attempt]', attempt.token);
    params.set('metadata[invoice_number]', invoice.number);
    params.set('payment_intent_data[description]', `Rechnung ${invoice.number}`);
    params.set('payment_intent_data[metadata][invoice_number]', invoice.number);
    if (client && client.email) params.set('customer_email', client.email);
    params.set('line_items[0][quantity]', '1');
    params.set('line_items[0][price_data][currency]', currency);
    params.set('line_items[0][price_data][product_data][name]', `Rechnung ${invoice.number}`);
    params.set('line_items[0][price_data][unit_amount]', String(toMinor(attempt.amount, currency)));
    const session = await stripeRequest(cfg, 'POST', '/checkout/sessions', params);
    return { redirectUrl: session.url, providerRef: session.id };
  },

  /** Nach der Rückkehr: Session abfragen (nie den URL-Parametern vertrauen). */
  async confirmReturn({ cfg, attempt }) {
    const session = await stripeRequest(cfg, 'GET', `/checkout/sessions/${encodeURIComponent(attempt.provider_ref)}`);
    return sessionResult(session);
  },

  /**
   * Webhook prüfen und in Ergebnisse übersetzen; ungültige Signatur → 400.
   * @param {{ cfg: any, headers: any, rawBody: any, testMode?: boolean }} ctx
   */
  async parseWebhook({ cfg, testMode = undefined, headers, rawBody }) {
    if (!cfg.webhook_secret) throw httpError(400, 'Kein Webhook-Signing-Secret hinterlegt');
    if (!verifySignature(rawBody, headers['stripe-signature'], cfg.webhook_secret)) throw httpError(400, 'Ungültige Signatur');
    const event = JSON.parse(String(rawBody));
    // Live-Ereignis auf Test-Konfiguration (oder umgekehrt) nicht buchen
    if (typeof event.livemode === 'boolean' && typeof testMode === 'boolean' && event.livemode === testMode) return [];
    const session = event.data && event.data.object;
    if (!session || session.object !== 'checkout.session') return [];
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.expired':
        return [sessionResult(session)];
      case 'checkout.session.async_payment_succeeded':
        return [{ ...sessionResult(session), status: 'succeeded' }];
      case 'checkout.session.async_payment_failed':
        return [{ ...sessionResult(session), status: 'failed', reason: 'Lastschrift fehlgeschlagen' }];
      default:
        return [];
    }
  },

  /** Zugangsdaten prüfen (liest den Kontostand, ändert nichts). */
  async testConnection({ cfg }) {
    const balance = await stripeRequest(cfg, 'GET', '/balance');
    return { ok: true, message: `Verbunden (${balance.livemode ? 'Live' : 'Test'}modus)` };
  },
};
