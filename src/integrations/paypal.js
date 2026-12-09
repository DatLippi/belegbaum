'use strict';

/**
 * PayPal-Treiber über die REST-API (Orders v2). Ohne SDK, per `fetch`; der Kunde wird zu PayPal weitergeleitet
 * (kein eingebettetes Fremdskript) und die Zahlung nach der Rückkehr serverseitig „captured“.
 */

const API = { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' };
// Währungen ohne Nachkommastellen bei PayPal
const ZERO_DECIMAL = ['HUF', 'JPY', 'TWD'];
const tokenCache = new Map();

const { httpError } = require('../errorHandler');
const base = (testMode) => (testMode ? API.sandbox : API.live);

function formatAmount(amount, currency) {
  return ZERO_DECIMAL.includes(String(currency).toUpperCase()) ? String(Math.round(Number(amount))) : Number(amount).toFixed(2);
}

function errorMessage(data, status) {
  if (data && data.details && data.details[0]) return `${data.details[0].issue}: ${data.details[0].description || ''}`.trim();
  return (data && (data.message || data.error_description || data.error)) || `HTTP ${status}`;
}

/** OAuth2-Token (Client Credentials), zwischengespeichert bis kurz vor Ablauf. */
async function accessToken(cfg, testMode) {
  // Schlüssel auch über das Secret: gleiche Client-ID mit anderem Secret (andere Firma) bekommt nie fremde Tokens
  const cacheKey = `${base(testMode)}|${cfg.client_id}|${require('crypto').createHash('sha256').update(String(cfg.client_secret || '')).digest('hex')}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.token;
  const res = await fetch(`${base(testMode)}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${cfg.client_id}:${cfg.client_secret}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  const data = await res.json();
  if (!res.ok) throw httpError(502, 'PayPal: Anmeldung fehlgeschlagen – ' + errorMessage(data, res.status));
  tokenCache.set(cacheKey, { token: data.access_token, expires: Date.now() + (Number(data.expires_in || 300) - 60) * 1000 });
  return data.access_token;
}

async function paypalRequest(cfg, testMode, method, path, body, extraHeaders = {}) {
  const token = await accessToken(cfg, testMode);
  const res = await fetch(`${base(testMode)}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  return { ok: res.ok, status: res.status, data };
}

/** Bestellung (Order) auf das Ergebnis eines Bezahlvorgangs abbilden. */
function orderResult(order) {
  const unit = (order.purchase_units || [])[0] || {};
  const capture = ((unit.payments || {}).captures || [])[0];
  if (!capture) {
    return { providerRef: order.id, status: order.status === 'VOIDED' ? 'cancelled' : 'open' };
  }
  const result = {
    providerRef: order.id,
    amount: Number(capture.amount && capture.amount.value),
    currency: capture.amount && capture.amount.currency_code ? String(capture.amount.currency_code).toUpperCase() : undefined,
    reference: capture.id,
  };
  if (capture.status === 'COMPLETED') return { ...result, status: 'succeeded' };
  if (capture.status === 'PENDING') return { ...result, status: 'pending' };
  return { ...result, status: 'failed', reason: `PayPal: ${capture.status}` };
}

module.exports = {
  id: 'paypal',
  label: 'PayPal',
  methods: ['paypal'],
  defaultMethods: ['paypal'],
  configFields: [
    { key: 'client_id', label: 'Client-ID', required: true },
    { key: 'client_secret', label: 'Secret', secret: true, required: true },
    { key: 'webhook_id', label: 'Webhook-ID', placeholder: 'für die Signaturprüfung' },
  ],
  formatAmount,
  _tokenCache: tokenCache,

  isConfigured(cfg) {
    return !!(cfg && cfg.client_id && cfg.client_secret);
  },

  /** Order anlegen (intent CAPTURE) → Weiterleitung auf die PayPal-Freigabe. */
  async createCheckout({ cfg, testMode, company, invoice, attempt, returnUrl, cancelUrl }) {
    const currency = String(attempt.currency || company.currency || 'EUR').toUpperCase();
    const order = {
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: `attempt-${attempt.id}`,
          // Muss bei PayPal je Händlerkonto eindeutig sein
          invoice_id: `${invoice.number}-${attempt.id}`,
          custom_id: attempt.token,
          description: `Rechnung ${invoice.number}`,
          amount: { currency_code: currency, value: formatAmount(attempt.amount, currency) },
        },
      ],
      payment_source: {
        paypal: {
          experience_context: {
            brand_name: String(company.name || '').slice(0, 127),
            shipping_preference: 'NO_SHIPPING',
            user_action: 'PAY_NOW',
            return_url: returnUrl,
            cancel_url: cancelUrl,
          },
        },
      },
    };
    const res = await paypalRequest(cfg, testMode, 'POST', '/v2/checkout/orders', order, { 'PayPal-Request-Id': attempt.token });
    if (!res.ok) throw httpError(502, 'PayPal: ' + errorMessage(res.data, res.status));
    const link = (res.data.links || []).find((l) => l.rel === 'payer-action' || l.rel === 'approve');
    if (!link) throw httpError(502, 'PayPal: keine Freigabe-URL erhalten');
    return { redirectUrl: link.href, providerRef: res.data.id };
  },

  /** Nach der Rückkehr: Zahlung einziehen (capture); bereits eingezogene Orders werden nur gelesen. */
  async confirmReturn({ cfg, testMode, attempt }) {
    const id = encodeURIComponent(attempt.provider_ref);
    const res = await paypalRequest(cfg, testMode, 'POST', `/v2/checkout/orders/${id}/capture`, undefined, {
      'PayPal-Request-Id': `${attempt.token}-capture`,
    });
    if (res.ok) return orderResult(res.data);
    const issue = res.data && res.data.details && res.data.details[0] && res.data.details[0].issue;
    if (issue === 'ORDER_ALREADY_CAPTURED') {
      const order = await paypalRequest(cfg, testMode, 'GET', `/v2/checkout/orders/${id}`);
      if (order.ok) return orderResult(order.data);
    }
    if (issue === 'ORDER_NOT_APPROVED') return { providerRef: attempt.provider_ref, status: 'open' };
    if (issue === 'INSTRUMENT_DECLINED' || issue === 'PAYER_ACTION_REQUIRED') {
      return { providerRef: attempt.provider_ref, status: 'failed', reason: `PayPal: ${issue}` };
    }
    throw httpError(502, 'PayPal: ' + errorMessage(res.data, res.status));
  },

  /** Webhook über die PayPal-API verifizieren (verify-webhook-signature) und übersetzen. */
  async parseWebhook({ cfg, testMode, headers, rawBody }) {
    if (!cfg.webhook_id) throw httpError(400, 'Keine Webhook-ID hinterlegt');
    let event;
    try {
      event = JSON.parse(String(rawBody));
    } catch (_) {
      throw httpError(400, 'Ungültiger Webhook-Körper');
    }
    const check = await paypalRequest(cfg, testMode, 'POST', '/v1/notifications/verify-webhook-signature', {
      auth_algo: headers['paypal-auth-algo'],
      cert_url: headers['paypal-cert-url'],
      transmission_id: headers['paypal-transmission-id'],
      transmission_sig: headers['paypal-transmission-sig'],
      transmission_time: headers['paypal-transmission-time'],
      webhook_id: cfg.webhook_id,
      webhook_event: event,
    });
    if (!check.ok || check.data.verification_status !== 'SUCCESS') throw httpError(400, 'Ungültige Signatur');

    const capture = event.resource || {};
    const related = (capture.supplementary_data && capture.supplementary_data.related_ids) || {};
    const result = {
      providerRef: related.order_id || '',
      attemptToken: capture.custom_id || '',
      amount: capture.amount ? Number(capture.amount.value) : undefined,
      currency: capture.amount && capture.amount.currency_code ? String(capture.amount.currency_code).toUpperCase() : undefined,
      reference: capture.id,
    };
    switch (event.event_type) {
      case 'PAYMENT.CAPTURE.COMPLETED':
        return [{ ...result, status: 'succeeded' }];
      case 'PAYMENT.CAPTURE.PENDING':
        return [{ ...result, status: 'pending' }];
      case 'PAYMENT.CAPTURE.DENIED':
      case 'PAYMENT.CAPTURE.DECLINED':
        return [{ ...result, status: 'failed', reason: `PayPal: ${event.event_type}` }];
      default:
        return [];
    }
  },

  /** Zugangsdaten prüfen (holt nur ein Token). */
  async testConnection({ cfg, testMode }) {
    await accessToken(cfg, testMode);
    return { ok: true, message: `Verbunden (${testMode ? 'Sandbox' : 'Live'})` };
  },
};
