'use strict';

/**
 * E2E: online payments via the payment provider registry.
 *
 * A fake provider is registered as a plugin (same contract as Stripe/PayPal) and
 * covers the complete flow: configuration via /api/gateways (secrets are never
 * returned), checkout from the customer portal, return with a status query at the provider,
 * webhooks with checked signatures including idempotent double delivery, and cancellation.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

// Register the fake provider BEFORE the Express app is loaded (the registry is plugin-based).
const gateways = require('../../src/integrations');
gateways.register({
  id: 'fakegw',
  label: 'Fake-Anbieter',
  methods: ['fake'],
  defaultMethods: ['fake'],
  configFields: [{ key: 'api_key', label: 'API-Key', secret: true, required: true }],
  isConfigured(cfg) {
    return !!(cfg && cfg.api_key);
  },
  async createCheckout({ attempt }) {
    return { redirectUrl: `https://fake.example/checkout/${attempt.token}`, providerRef: `fake-${attempt.id}` };
  },
  async confirmReturn({ attempt }) {
    return { providerRef: attempt.provider_ref, status: 'succeeded', amount: attempt.amount, reference: `ref-${attempt.provider_ref}` };
  },
  async parseWebhook({ headers, rawBody }) {
    if (headers['x-fake-signature'] !== 'sig-ok') throw Object.assign(new Error('Ungültige Signatur'), { status: 400 });
    const body = JSON.parse(String(rawBody));
    if (!body.status) throw Object.assign(new Error('Status fehlt'), { status: 400 });
    return [{ attemptToken: body.attemptToken || '', providerRef: body.providerRef || '', status: body.status, amount: body.amount, reference: body.reference }];
  },
  async testConnection({ cfg }) {
    return { ok: true, message: `Verbunden (${cfg.api_key ? 'konfiguriert' : 'leer'})` };
  },
});

const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let viewer;
let portal;
let client;
let invoices = [];

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  const seeded = await seedUser({ email: 'chef@pay.test', companyName: 'Pay GmbH' });
  await seedUser({ email: 'leser@pay.test', companyId: seeded.company.id, role: 'viewer' });
  owner = app.client();
  await owner.login('chef@pay.test');
  viewer = app.client();
  await viewer.login('leser@pay.test');
  // Create a client with portal access and sign in to the portal
  client = (await owner.post('/api/clients', { name: 'Zahlungskunde', email: 'kunde@pay.test' })).data.data;
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: 'portal-pw' })).status, 200);
  portal = app.client();
  const login = await portal.post('/api/portal/login', { email: 'kunde@pay.test', password: 'portal-pw' });
  assert.equal(login.status, 200);
});

test.after(async () => {
  if (app) await app.close();
});

async function createSentInvoice() {
  const inv = (await owner.post('/api/invoices', {
    client_id: client.id,
    items: [{ description: 'Dienstleistung', quantity: 1, unit_price: 100, tax_rate: 0 }],
  })).data.data;
  assert.equal((await owner.post(`/api/invoices/${inv.id}/status`, { status: 'sent' })).status, 200);
  return inv;
}

test('gateways: only signed in, secrets are never returned', opts, async () => {
  assert.equal((await app.client().get('/api/gateways')).status, 401);

  const put = await owner.put('/api/gateways/fakegw', { enabled: true, config: { api_key: 'fake-key-123' } });
  assert.equal(put.status, 200);
  assert.equal(put.data.data.configured, true);
  assert.equal(put.data.data.secrets.api_key.set, true);
  assert.ok(!JSON.stringify(put.data).includes('fake-key-123'), 'API key visible in the PUT result');

  const list = (await owner.get('/api/gateways')).data.data;
  const fake = list.find((g) => g.gateway === 'fakegw');
  assert.ok(fake, 'fake provider in the list');
  assert.ok(fake.webhook_url && fake.webhook_url.includes('/api/pay/webhook/'), 'webhook URL is missing');
  assert.ok(!JSON.stringify(list).includes('fake-key-123'), 'API key visible in the list');

  // Payment providers belong to the module "Verwaltung": a viewer does not even see the list any more
  assert.equal((await viewer.get('/api/gateways')).status, 403, 'the viewer may not read the provider configuration');
  assert.equal((await viewer.put('/api/gateways/fakegw', { enabled: false })).status, 403);
  const token = (await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'Gateway-Test' })).data.data.token;
  const api = app.client();
  api.headers.Authorization = `Bearer ${token}`;
  const apiList = (await api.get('/api/gateways')).data.data;
  assert.equal(apiList.find((g) => g.gateway === 'fakegw').webhook_url, null, 'an API token may not see the webhook key');
  const tokenUpdate = await api.put('/api/gateways/fakegw', { enabled: true });
  assert.equal(tokenUpdate.status, 200);
  assert.equal(tokenUpdate.data.data.webhook_url, null, 'webhook key not in the response to writes by API token');
});

test('online payment by webhook: booked, idempotent, signature checked', opts, async () => {
  invoices[0] = await createSentInvoice();

  // Start the checkout → redirect to the (fake) provider
  const pay = await portal.post(`/api/portal/invoices/${invoices[0].id}/pay`, { method: 'fake' });
  assert.equal(pay.status, 200);
  assert.match(pay.data.data.redirect_url, /^https:\/\/fake\.example\/checkout\//);
  const token = pay.data.data.attempt;

  // Derive the webhook URL from the gateway configuration (path after the base URL)
  const fake = (await owner.get('/api/gateways')).data.data.find((g) => g.gateway === 'fakegw');
  const webhookPath = fake.webhook_url.slice(app.base.length);

  // Invalid signature → 400, nothing booked
  assert.equal((await app.client().post(webhookPath, { attemptToken: token, status: 'succeeded' })).status, 400);
  assert.equal((await owner.get(`/api/invoices/${invoices[0].id}`)).data.data.status, 'sent');

  // First "in progress", then "successful" – as with SEPA direct debits
  const pending = await app.client().post(webhookPath, { attemptToken: token, status: 'pending' }, { headers: { 'x-fake-signature': 'sig-ok' } });
  assert.equal(pending.status, 200);
  assert.equal(pending.data.handled, 1);
  assert.equal((await owner.get(`/api/invoices/${invoices[0].id}`)).data.data.status, 'sent');

  const ok = await app.client().post(webhookPath, { attemptToken: token, status: 'succeeded', amount: 100, reference: 'ref-1' }, { headers: { 'x-fake-signature': 'sig-ok' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.handled, 1);

  // Double delivery: idempotent, no second payment
  const dup = await app.client().post(webhookPath, { attemptToken: token, status: 'succeeded', amount: 100, reference: 'ref-1' }, { headers: { 'x-fake-signature': 'sig-ok' } });
  assert.equal(dup.status, 200);
  assert.equal(dup.data.handled, 0);

  const inv = (await owner.get(`/api/invoices/${invoices[0].id}`)).data.data;
  assert.equal(inv.status, 'paid');
  assert.equal(inv.amount_paid, 100);
  const payments = (await owner.get(`/api/payments?invoice_id=${invoices[0].id}`)).data;
  assert.equal(payments.total, 1, 'the payment was booked twice');
});

test('return from the provider: the status is requested from the provider and applied', opts, async () => {
  invoices[1] = await createSentInvoice();
  const pay = await portal.post(`/api/portal/invoices/${invoices[1].id}/pay`, { method: 'fake' });
  assert.equal(pay.status, 200);
  const token = pay.data.data.attempt;

  // fetch does not follow redirects (redirect: 'manual')
  const ret = await portal.get(`/api/pay/return/${token}`);
  assert.equal(ret.status, 303);
  const location = ret.headers.get('location') || '';
  assert.match(location, /^\/#\/portal\?pay=success/);

  const inv = (await owner.get(`/api/invoices/${invoices[1].id}`)).data.data;
  assert.equal(inv.status, 'paid');
  assert.equal((await owner.get(`/api/payments?invoice_id=${invoices[1].id}`)).data.total, 1);
});

test('abort at the provider: the attempt ends, the invoice stays open', opts, async () => {
  invoices[2] = await createSentInvoice();
  const pay = await portal.post(`/api/portal/invoices/${invoices[2].id}/pay`, { method: 'fake' });
  assert.equal(pay.status, 200);

  const cancel = await portal.get(`/api/pay/cancel/${pay.data.data.attempt}`);
  assert.equal(cancel.status, 303);
  assert.match(cancel.headers.get('location') || '', /^\/#\/portal\?pay=cancel/);

  const inv = (await owner.get(`/api/invoices/${invoices[2].id}`)).data.data;
  assert.equal(inv.status, 'sent');
  assert.equal(inv.amount_paid, 0);

  // No attempt "in progress" any more – a new payment is possible
  const again = await portal.post(`/api/portal/invoices/${invoices[2].id}/pay`, { method: 'fake' });
  assert.equal(again.status, 200);
});

test('sandbox only: Stripe live keys and PayPal live mode are rejected', opts, async () => {
  const before = process.env.BELEGBAUM_SANDBOX_ONLY;
  process.env.BELEGBAUM_SANDBOX_ONLY = '1';
  try {
    const badStripe = await owner.put('/api/gateways/stripe', {
      enabled: true, test_mode: true, methods: ['credit_card', 'sepa'],
      config: { secret_key: 'sk_live_verboten', webhook_secret: 'whsec_test' },
    });
    assert.equal(badStripe.status, 400);
    const badMode = await owner.put('/api/gateways/stripe', {
      enabled: true, test_mode: false,
      config: { secret_key: 'sk_test_dummy', webhook_secret: 'whsec_test' },
    });
    assert.equal(badMode.status, 400);
    const missingWebhook = await owner.put('/api/gateways/stripe', {
      enabled: true, test_mode: true, config: { secret_key: 'sk_test_dummy' },
    });
    assert.equal(missingWebhook.status, 400);
    assert.equal((await owner.put('/api/settings/company', { stripe_secret: 'sk_live_verboten' })).status, 400);
    assert.equal((await owner.put('/api/settings/company', { stripe_secret: 'sk_test_nicht_hier' })).status, 400);
    const stripe = await owner.put('/api/gateways/stripe', {
      enabled: true, test_mode: true, methods: ['credit_card', 'sepa'],
      config: { secret_key: 'sk_test_dummy', webhook_secret: 'whsec_test' },
    });
    assert.equal(stripe.status, 200);
    assert.equal(stripe.data.data.test_mode, true);
    assert.ok(stripe.data.data.webhook_url);
    assert.equal((await owner.put('/api/gateways/paypal', {
      enabled: true, test_mode: false,
      config: { client_id: 'sandbox-id', client_secret: 'sandbox-secret', webhook_id: 'webhook-id' },
    })).status, 400);
    assert.equal((await owner.put('/api/gateways/paypal', {
      enabled: true, test_mode: true,
      config: { client_id: 'sandbox-id', client_secret: 'sandbox-secret' },
    })).status, 400);
    const paypal = await owner.put('/api/gateways/paypal', {
      enabled: true, test_mode: true,
      config: { client_id: 'sandbox-id', client_secret: 'sandbox-secret', webhook_id: 'webhook-id' },
    });
    assert.equal(paypal.status, 200);
  } finally {
    if (before === undefined) delete process.env.BELEGBAUM_SANDBOX_ONLY;
    else process.env.BELEGBAUM_SANDBOX_ONLY = before;
  }
});

test('the company names its ways to pay online, without credentials, and none when they are blocked', opts, async (t) => {
  const names = ['BELEGBAUM_OFFLINE', 'NODE_ENV', 'BELEGBAUM_PUBLIC_URL'];
  const before = names.map((n) => process.env[n]);
  const restore = () => names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; });
  t.after(restore);
  const fake = async (/** @type {any} */ who) => {
    const me = (await who.get('/api/auth/me')).data.company.online_payment;
    assert.deepEqual((await who.get('/api/settings/company')).data.data.online_payment, me);
    assert.ok(!me.some((/** @type {any} */ w) => w.method === 'bank_transfer'), 'a bank transfer needs the bank details');
    return me.filter((/** @type {any} */ w) => w.method === 'fake');
  };
  await owner.put('/api/gateways/fakegw', { enabled: true, min_amount: 5, max_amount: 5000 });
  const ways = await fake(owner);
  assert.deepEqual(ways.map((/** @type {any} */ w) => ({ ...w, min_amount: Number(w.min_amount), max_amount: Number(w.max_amount) })), [{ method: 'fake', min_amount: 5, max_amount: 5000, currencies: null }]);
  assert.deepEqual(await fake(viewer), ways, 'whoever issues invoices need not manage the company');
  process.env.BELEGBAUM_OFFLINE = '1';
  assert.deepEqual(await fake(owner), []);
  restore();
  const { onlineWays } = require('../../src/gatewayConfig');
  const company = await require('../../src/db').get('SELECT * FROM companies WHERE name=?', 'Pay GmbH');
  process.env.NODE_ENV = 'production';
  delete process.env.BELEGBAUM_PUBLIC_URL;
  assert.deepEqual(await onlineWays(company), [], 'in production every checkout needs the public address');
  process.env.BELEGBAUM_PUBLIC_URL = 'https://rechnung.example.org';
  assert.ok((await onlineWays(company)).some((/** @type {any} */ w) => w.method === 'fake'));
  restore();
  await owner.put('/api/gateways/fakegw', { test_mode: true });
  assert.deepEqual(await fake(owner), [], 'test mode takes no money');
  await owner.put('/api/gateways/fakegw', { enabled: false, test_mode: false });
  assert.deepEqual(await fake(owner), []);
  await owner.put('/api/gateways/fakegw', { enabled: true, min_amount: '', max_amount: '' });
});

test('gateway test and error cases', opts, async () => {
  const t = await owner.post('/api/gateways/fakegw/test');
  assert.equal(t.status, 200);
  assert.equal(t.data.data.ok, true);

  assert.equal((await owner.put('/api/gateways/gibtsnicht', { enabled: true })).status, 404);
  assert.equal((await app.client().post('/api/pay/webhook/1/0000', {})).status, 404);
  assert.equal((await portal.get('/api/pay/return/ungueltig')).status, 404);
});

test('BELEGBAUM_GATEWAYS: providers that are not offered are missing from settings, portal and webhook', opts, async (t) => {
  const before = process.env.BELEGBAUM_GATEWAYS;
  t.after(() => { if (before === undefined) delete process.env.BELEGBAUM_GATEWAYS; else process.env.BELEGBAUM_GATEWAYS = before; });
  // fakegw is set up and active from the first test
  const fake = (await owner.get('/api/gateways')).data.data.find((g) => g.gateway === 'fakegw');
  const webhookPath = fake.webhook_url.slice(app.base.length);
  const inv = await createSentInvoice();

  process.env.BELEGBAUM_GATEWAYS = 'bank_transfer';
  assert.deepEqual((await owner.get('/api/gateways')).data.data.map((g) => g.gateway), ['bank_transfer']);
  assert.equal((await owner.put('/api/gateways/fakegw', { enabled: true })).status, 404);
  assert.equal((await owner.post('/api/gateways/fakegw/test')).status, 404);
  const quote = (await portal.post(`/api/portal/invoices/${inv.id}/pay`, {})).data.data;
  assert.deepEqual(quote.methods.map((m) => m.method), ['bank_transfer']);
  assert.equal((await portal.post(`/api/portal/invoices/${inv.id}/pay`, { method: 'fake' })).status, 400);
  assert.equal((await app.client().post(webhookPath, { status: 'succeeded' }, { headers: { 'x-fake-signature': 'sig-ok' } })).status, 404);

  delete process.env.BELEGBAUM_GATEWAYS;
  assert.ok((await owner.get('/api/gateways')).data.data.some((g) => g.gateway === 'fakegw'), 'all again without the switch');
});
