'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const stripe = require('../src/integrations/stripe');

const CFG = { secret_key: 'sk_test_123', webhook_secret: 'whsec_test_123' };
const COMPANY = { currency: 'EUR' };
const INVOICE = { id: 7, number: 'RE-7', balance: 119, total: 119, currency: 'EUR' };
const ATTEMPT = { id: 12, token: 'token-12', amount: 119, currency: 'EUR', provider_ref: 'cs_1' };
const CHECKOUT = {
  cfg: CFG, company: COMPANY, invoice: INVOICE, client: { email: 'kunde@example.org' },
  attempt: ATTEMPT, method: 'credit_card', returnUrl: 'https://app.test/return', cancelUrl: 'https://app.test/cancel',
};

function withFetch(impl, fn) {
  const original = global.fetch;
  global.fetch = impl;
  return Promise.resolve().then(fn).finally(() => { global.fetch = original; });
}

function signed(body, secret = CFG.webhook_secret, timestamp = Math.floor(Date.now() / 1000)) {
  const rawBody = Buffer.from(JSON.stringify(body));
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return { rawBody, headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` } };
}

test('isConfigured: only with a secret key', () => {
  assert.equal(stripe.isConfigured(CFG), true);
  assert.equal(stripe.isConfigured({}), false);
  assert.equal(stripe.isConfigured(null), false);
  assert.deepEqual(stripe.methods, ['credit_card', 'sepa']);
});

test('createCheckout: sends the correct parameters and returns the session', async () => {
  await withFetch(
    async (url, opts) => {
      assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
      assert.equal(opts.method, 'POST');
      assert.equal(opts.headers.Authorization, 'Basic ' + Buffer.from(CFG.secret_key + ':').toString('base64'));
      const body = new URLSearchParams(opts.body);
      assert.equal(body.get('mode'), 'payment');
      assert.equal(body.get('client_reference_id'), 'attempt-12');
      assert.equal(body.get('metadata[attempt]'), ATTEMPT.token);
      assert.equal(body.get('payment_method_types[0]'), 'card');
      assert.equal(body.get('line_items[0][price_data][unit_amount]'), '11900');
      assert.equal(body.get('line_items[0][price_data][currency]'), 'eur');
      assert.equal(body.get('success_url'), CHECKOUT.returnUrl);
      assert.equal(body.get('cancel_url'), CHECKOUT.cancelUrl);
      return { ok: true, json: async () => ({ id: 'cs_1', url: 'https://checkout.stripe/cs_1' }) };
    },
    async () => {
      const res = await stripe.createCheckout(CHECKOUT);
      assert.deepEqual(res, { redirectUrl: 'https://checkout.stripe/cs_1', providerRef: 'cs_1' });
    }
  );
});

test('createCheckout: SEPA uses sepa_debit and limits the amount to cents', async () => {
  await withFetch(
    async (_url, opts) => {
      const body = new URLSearchParams(opts.body);
      assert.equal(body.get('payment_method_types[0]'), 'sepa_debit');
      assert.equal(body.get('line_items[0][price_data][unit_amount]'), '1234');
      return { ok: true, json: async () => ({ id: 'cs_sepa', url: 'https://checkout.stripe/cs_sepa' }) };
    },
    async () => {
      await stripe.createCheckout({ ...CHECKOUT, method: 'sepa', attempt: { ...ATTEMPT, amount: 12.34 } });
    }
  );
});

test('createCheckout: an error response is thrown as 502', async () => {
  await withFetch(
    async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'Ungültiger Schlüssel' } }) }),
    async () => {
      await assert.rejects(() => stripe.createCheckout(CHECKOUT), (/** @type {any} */ e) =>
        e.status === 502 && /Ungültiger Schlüssel/.test(e.message));
    }
  );
});

test('confirmReturn: queries the session on the server and assigns the payment', async () => {
  await withFetch(
    async (url, opts) => {
      assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions/cs_1');
      assert.equal(opts.method, 'GET');
      return { ok: true, json: async () => ({
        id: 'cs_1', status: 'complete', payment_status: 'paid', payment_intent: 'pi_1',
        client_reference_id: 'attempt-12', amount_total: 11900, currency: 'eur',
      }) };
    },
    async () => {
      const result = await stripe.confirmReturn({ cfg: CFG, attempt: ATTEMPT });
      assert.deepEqual(result, {
        providerRef: 'cs_1', status: 'succeeded', reference: 'pi_1',
        clientReference: 'attempt-12', amount: 119, currency: 'EUR',
      });
    }
  );
});

test('parseWebhook: checks the HMAC over the original body and maps the SEPA status', async () => {
  const session = { object: 'checkout.session', id: 'cs_1', payment_status: 'unpaid', status: 'complete', amount_total: 11900, currency: 'eur' };
  const event = { type: 'checkout.session.completed', data: { object: session } };
  const { rawBody, headers } = signed(event);
  assert.deepEqual((await stripe.parseWebhook({ cfg: CFG, headers, rawBody }))[0].status, 'pending');
  const success = signed({ ...event, type: 'checkout.session.async_payment_succeeded' });
  assert.equal((await stripe.parseWebhook({ cfg: CFG, ...success }))[0].status, 'succeeded');
  const failed = signed({ ...event, type: 'checkout.session.async_payment_failed' });
  assert.equal((await stripe.parseWebhook({ cfg: CFG, ...failed }))[0].status, 'failed');
  await assert.rejects(() => stripe.parseWebhook({ cfg: CFG, headers, rawBody: Buffer.from(rawBody.toString() + ' ') }), /Invalid signature/);
  await assert.rejects(() => stripe.parseWebhook({ cfg: CFG, headers: { 'stripe-signature': 't=1,v1=abc' }, rawBody }), /Invalid signature/);
});
