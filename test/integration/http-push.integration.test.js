'use strict';

/**
 * E2E for push (ADR-0012): device management only with an app session, recipients by session/membership/read
 * right/event,
 * the triggers (payment, quote accepted, overdue with deduplication), dead tokens, push off.
 * The transfer to Google is replaced by a dummy; nothing goes to the network.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const CREDENTIALS = JSON.stringify({ project_id: 'belegbaum-test', client_email: 'push@belegbaum-test.iam.gserviceaccount.com', private_key: privateKey });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const items = [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }];
const ALL_EVENTS = ['einvoice_received', 'invoice_overdue', 'payment_received', 'quote_accepted'];
/** Device token: valid format (20+ characters), unique per device. */
const tokenFor = (name) => `${name}:`.padEnd(30, 'x');

let app;
let db;
let push;
let utils;
let company;
let owner; // cookie session of the owner
let clientId;
/** Messages received by the dummy: { token, message }. */
let sent = [];
/** Tokens that FCM answers as unregistered (404) or with a server error (500). */
const dead = new Set();
const broken = new Set();

function fakeTransport() {
  return async (req) => {
    if (req.url === 'https://oauth2.googleapis.com/token') return { status: 200, json: { access_token: 'ya29.fake', expires_in: 3600 } };
    const { message } = JSON.parse(req.body);
    if (dead.has(message.token)) return { status: 404, json: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } };
    if (broken.has(message.token)) return { status: 500, json: { error: { status: 'INTERNAL' } } };
    sent.push({ token: message.token, message });
    return { status: 200, json: { name: 'ok' } };
  };
}

/** Sign-in of the app: client with a bearer header and the refresh token. */
async function appLogin(email) {
  const res = await app.client().post('/api/auth/app/login', { email, password: PASSWORD, device_name: 'Testgerät' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const client = app.client();
  client.headers.Authorization = `Bearer ${res.data.access_token}`;
  return { client, refresh: res.data.refresh_token };
}

/** Register a device and check the result. */
async function register(session, name, extra = {}) {
  const res = await session.client.post('/api/devices', { fcm_token: tokenFor(name), ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
}

const tokensSent = () => sent.map((s) => s.token).sort();
const reset = () => {
  sent = [];
  dead.clear();
  broken.clear();
};
/** Wait for all sendings started and return the tokens (sorted). */
async function settled() {
  await push.idle();
  return tokensSent();
}

/** Create an invoice for the client. */
const newInvoice = async (extra = {}) => (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items, ...extra })).data.data;
const yesterday = () => utils.addDays(utils.businessToday(), -1);
const userId = (email) => `(SELECT id FROM users WHERE email='${email}')`;

let ownerApp; // app session of the owner
let accountant; // member with the read right for payments
let noPayments; // member without a right for payments and quotes
let stranger; // owner of a foreign company

test.before(async () => {
  if (!enabled) return;
  process.env.BELEGBAUM_FCM_CREDENTIALS = CREDENTIALS;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  db = testDb.db;
  push = require('../../src/push');
  utils = require('../../src/utils');
  push.reset();
  push.setTransport(fakeTransport());
  await testDb.reset();

  ({ company } = await seedUser({ email: 'push-owner@test.de', companyName: 'Push GmbH' }));
  await seedUser({ email: 'push-accountant@test.de', companyId: company.id, role: 'accountant' });
  await seedUser({ email: 'push-nopay@test.de', companyId: company.id, role: 'member' });
  await db.run(`UPDATE company_users SET permissions='{"payments":"none","quotes":"none"}'::jsonb WHERE company_id=? AND user_id=${userId('push-nopay@test.de')}`, company.id);
  await seedUser({ email: 'push-stranger@test.de', companyName: 'Fremde Push GmbH' });

  owner = app.client();
  await owner.login('push-owner@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde Push' })).data.data.id;

  ownerApp = await appLogin('push-owner@test.de');
  accountant = await appLogin('push-accountant@test.de');
  noPayments = await appLogin('push-nopay@test.de');
  stranger = await appLogin('push-stranger@test.de');
});

test.after(async () => {
  if (push) {
    push.setTransport(null);
    delete process.env.BELEGBAUM_FCM_CREDENTIALS;
    push.reset();
  }
  if (app) await app.close();
});

test.beforeEach(() => {
  if (enabled) reset();
});

test('registering a device: no token in the response, in the list of the session, invalid details 400', opts, async () => {
  const device = await register(ownerApp, 'owner-phone');
  assert.equal(device.platform, 'android');
  assert.deepEqual([...device.events].sort(), ALL_EVENTS);
  assert.equal(JSON.stringify(device).includes('xxx'), false, 'the device token never comes back');

  const list = await ownerApp.client.get('/api/devices');
  assert.deepEqual(list.data.data.map((d) => d.id), [device.id]);
  assert.equal(JSON.stringify(list.data).includes('owner-phone'), false);

  for (const bad of [{ fcm_token: 'kurz' }, { fcm_token: `${'x'.repeat(30)} mit Leerzeichen` }, { fcm_token: 42 }, {}]) {
    assert.equal((await ownerApp.client.post('/api/devices', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x1'), events: ['gibt_es_nicht'] })).status, 400);
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x2'), events: 'payment_received' })).status, 400);
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x3'), locale: 'fr' })).status, 400);
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x4'), platform: 'windows' })).status, 400);
  assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM push_devices WHERE user_id=${userId('push-owner@test.de')}`)).n, 1, 'faulty requests create nothing');
});

test('only with an app session: browser session and API token are rejected', opts, async () => {
  assert.equal((await owner.post('/api/devices', { fcm_token: tokenFor('browser') })).status, 403);
  assert.equal((await owner.get('/api/devices')).status, 403);

  const created = await owner.post('/api/api-tokens', { password: PASSWORD, name: 'Push-Test', scopes: 'full' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const viaToken = app.client();
  viaToken.headers.Authorization = `Bearer ${created.data.data.token}`;
  assert.equal((await viaToken.post('/api/devices', { fcm_token: tokenFor('apitoken') })).status, 403);
  assert.equal((await app.client().post('/api/devices', { fcm_token: tokenFor('anon') })).status, 401);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token IN (?,?,?)', tokenFor('browser'), tokenFor('apitoken'), tokenFor('anon'))).n, 0);
});

test('a new token of the session replaces the old one; the same token at another account changes its owner', opts, async () => {
  const first = await register(accountant, 'acc-old');
  const second = await register(accountant, 'acc-new');
  assert.notEqual(first.id, second.id);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token=?', tokenFor('acc-old'))).n, 0, 'the old token of the session is dropped');

  // Same device, different account: the row then belongs to the new account, the predecessor gets nothing any more
  await register(noPayments, 'acc-new');
  const owners = await db.all('SELECT u.email FROM push_devices d JOIN users u ON u.id=d.user_id WHERE d.fcm_token=?', tokenFor('acc-new'));
  assert.deepEqual(owners.map((o) => o.email), ['push-nopay@test.de']);
  assert.deepEqual((await accountant.client.get('/api/devices')).data.data, []);

  // Initial situation for the following tests: the accountant owns "acc-new", the member without rights "nopay-phone"
  await register(accountant, 'acc-new');
  await register(noPayments, 'nopay-phone');
});

test('change events and language, unregister – only the own device of the own session', opts, async () => {
  const mine = (await ownerApp.client.get('/api/devices')).data.data[0];

  const changed = await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ['quote_accepted'], locale: 'en' });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.deepEqual(changed.data.data.events, ['quote_accepted']);
  assert.equal(changed.data.data.locale, 'en');
  assert.equal((await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ['kaputt'] })).status, 400);
  assert.deepEqual((await ownerApp.client.get('/api/devices')).data.data[0].events, ['quote_accepted'], 'an invalid change has no effect');

  // Foreign session: neither change nor delete (404, not 403 – the ID reveals nothing)
  assert.equal((await accountant.client.put(`/api/devices/${mine.id}`, { events: [] })).status, 404);
  assert.equal((await stranger.client.del(`/api/devices/${mine.id}`)).status, 404);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE id=?', mine.id)).n, 1);

  await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ALL_EVENTS, locale: 'de' });
  const temp = await register(stranger, 'stranger-phone');
  assert.equal((await stranger.client.del(`/api/devices/${temp.id}`)).status, 200);
  assert.equal((await stranger.client.del(`/api/devices/${temp.id}`)).status, 404);
  await register(stranger, 'stranger-phone');
});

test('payment booked: push only to devices of active sessions of members with the read right for payments', opts, async () => {
  const invoice = await newInvoice();

  const paid = await owner.post('/api/payments', { client_id: clientId, invoice_id: invoice.id, amount: 50 });
  assert.equal(paid.status, 201, JSON.stringify(paid.data));

  const tokens = await settled();
  assert.deepEqual(tokens, [tokenFor('acc-new'), tokenFor('owner-phone')].sort(), 'owner and accountant; neither the member without the right nor the other company');
  const message = sent.find((s) => s.token === tokenFor('acc-new')).message;
  assert.deepEqual(message.data, { event: 'payment_received', company_id: String(company.id), entity: 'invoice', id: String(invoice.id) });
  assert.equal(message.notification.title, 'Zahlung eingegangen');
  assert.doesNotMatch(JSON.stringify(message), /50|Kunde Push|Beratung|RE-/, 'neither amount nor name nor document number');
});

test('event switched off on the device: no push', opts, async () => {
  const mine = (await ownerApp.client.get('/api/devices')).data.data[0];
  await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ['quote_accepted'] });
  try {
    await owner.post('/api/payments', { client_id: clientId, invoice_id: (await newInvoice()).id, amount: 10 });
    assert.deepEqual(await settled(), [tokenFor('acc-new')], '"payment" is off on the owner\'s device');
  } finally {
    await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ALL_EVENTS });
  }
});

test('an ended session (sign-out) gets nothing any more', opts, async () => {
  const out = await app.client().post('/api/auth/app/logout', { refresh_token: accountant.refresh });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  try {
    await owner.post('/api/payments', { client_id: clientId, invoice_id: (await newInvoice()).id, amount: 10 });
    assert.deepEqual(await settled(), [tokenFor('owner-phone')]);
  } finally {
    accountant = await appLogin('push-accountant@test.de');
    await register(accountant, 'acc-new');
  }
});

test('a removed membership and a withdrawn right take effect at once, although the session lives on', opts, async () => {
  const who = userId('push-accountant@test.de');
  const row = await db.get(`SELECT role FROM company_users WHERE company_id=? AND user_id=${who}`, company.id);

  // Withdraw the right for payments
  await db.run(`UPDATE company_users SET permissions='{"payments":"none"}'::jsonb WHERE company_id=? AND user_id=${who}`, company.id);
  await push.notify(company.id, 'payment_received', { entity: 'invoice', id: 1 });
  assert.deepEqual(tokensSent(), [tokenFor('owner-phone')], 'no push without the payment right');
  await db.run(`UPDATE company_users SET permissions=NULL WHERE company_id=? AND user_id=${who}`, company.id);

  // Remove the membership
  reset();
  await db.run(`DELETE FROM company_users WHERE company_id=? AND user_id=${who}`, company.id);
  try {
    await push.notify(company.id, 'payment_received', { entity: 'invoice', id: 1 });
    assert.deepEqual(tokensSent(), [tokenFor('owner-phone')], 'no push without a membership');
  } finally {
    await db.run(`INSERT INTO company_users (company_id, user_id, role) VALUES (?, ${who}, ?)`, company.id, row.role);
  }
});

test('quote accepted: push to members with the read right for quotes', opts, async () => {
  const quote = (await owner.post('/api/quotes', { client_id: clientId, items })).data.data;
  const accepted = await owner.post(`/api/quotes/${quote.id}/accept-onsite`, { signer_name: 'Erika Muster', signature_data: PNG });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

  assert.deepEqual(await settled(), [tokenFor('acc-new'), tokenFor('owner-phone')].sort(), 'the member without the quote right is missing');
  assert.deepEqual(sent[0].message.data, { event: 'quote_accepted', company_id: String(company.id), entity: 'quote', id: String(quote.id) });
});

test('overdue: at most once per invoice, one invoice with a reference, several as a list', opts, async () => {
  await db.run(`UPDATE invoices SET status='paid', balance=0 WHERE company_id=? AND due_date < ?::date`, company.id, utils.businessToday());
  await db.run('DELETE FROM push_sent WHERE company_id=?', company.id);

  const one = await newInvoice({ due_date: yesterday() });
  await newInvoice({ due_date: utils.addDays(utils.businessToday(), 5) }); // not due
  await newInvoice({ due_date: yesterday(), status: 'draft' }); // a draft does not count

  assert.equal(await push.notifyOverdue(company), 1);
  assert.deepEqual(await settled(), [tokenFor('acc-new'), tokenFor('nopay-phone'), tokenFor('owner-phone')].sort(), 'the member without the payment and quote right may read invoices too');
  assert.deepEqual(sent[0].message.data, { event: 'invoice_overdue', company_id: String(company.id), entity: 'invoice', id: String(one.id) });

  reset();
  assert.equal(await push.notifyOverdue(company), 0, 'second run: nothing new');
  assert.deepEqual(await settled(), []);

  await newInvoice({ due_date: yesterday() });
  await newInvoice({ due_date: yesterday() });
  assert.equal(await push.notifyOverdue(company), 2);
  await push.idle();
  assert.deepEqual(sent[0].message.data, { event: 'invoice_overdue', company_id: String(company.id), entity: 'invoices' });
});

test('overdue: a credited invoice is not reported, a partly credited one is', opts, async () => {
  await db.run(`UPDATE invoices SET status='paid', balance=0 WHERE company_id=? AND due_date < ?::date`, company.id, utils.businessToday());
  const credited = await newInvoice({ due_date: yesterday() });
  const partly = await newInvoice({ due_date: yesterday() });
  for (const inv of [credited, partly]) {
    const note = (await owner.post(`/api/invoices/${inv.id}/credit`, {})).data.data;
    assert.equal((await owner.post(`/api/invoices/${note.id}/status`, { status: 'sent' })).status, 200);
    if (inv === partly) await db.run('UPDATE invoices SET balance=balance-1 WHERE id=?', note.id);
  }
  assert.equal(await push.notifyOverdue(company), 1);
  await push.idle();
  assert.equal(sent[0].message.data.id, String(partly.id));
});

test('overdue: parallel runs report the same invoice only once', opts, async () => {
  await db.run(`UPDATE invoices SET status='paid', balance=0 WHERE company_id=? AND due_date < ?::date`, company.id, utils.businessToday());
  const inv = await newInvoice({ due_date: yesterday() });
  const results = await Promise.all([push.notifyOverdue(company), push.notifyOverdue(company), push.notifyOverdue(company)]);
  assert.equal(results.reduce((a, b) => a + b, 0), 1, 'exactly one run claims the invoice');
  await push.idle();
  assert.equal(sent.filter((s) => s.token === tokenFor('owner-phone')).length, 1);
  assert.equal(Number(sent[0].message.data.id), inv.id);
});

test('a dead token is deleted, a server error with one device does not hold up the others', opts, async () => {
  dead.add(tokenFor('acc-new'));
  const result = await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(result, { sent: 1, removed: 1, failed: 0 });
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token=?', tokenFor('acc-new'))).n, 0);

  reset();
  broken.add(tokenFor('owner-phone'));
  await register(accountant, 'acc-again');
  const second = await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(second, { sent: 1, removed: 0, failed: 1 });
  assert.deepEqual(tokensSent(), [tokenFor('acc-again')]);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token=?', tokenFor('owner-phone'))).n, 1, 'the device stays registered after a server error');
});

test('a session with an outdated token version or past its validity gets nothing', opts, async () => {
  const ownerRow = await db.get(`SELECT id FROM users WHERE email='push-owner@test.de'`);
  // Password change or the like: the user's token_version goes up, the session is no longer valid
  await db.run('UPDATE users SET token_version = token_version + 1 WHERE id=?', ownerRow.id);
  try {
    await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
    assert.ok(!tokensSent().includes(tokenFor('owner-phone')), 'outdated token version');
  } finally {
    await db.run('UPDATE users SET token_version = token_version - 1 WHERE id=?', ownerRow.id);
  }

  reset();
  const session = await db.get('SELECT app_session_id AS id FROM push_devices WHERE fcm_token=?', tokenFor('owner-phone'));
  await db.run(`UPDATE app_sessions SET expires_at = now() - interval '1 hour' WHERE id=?`, session.id);
  try {
    await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
    assert.ok(!tokensSent().includes(tokenFor('owner-phone')), 'expired session');
  } finally {
    await db.run(`UPDATE app_sessions SET expires_at = now() + interval '30 days' WHERE id=?`, session.id);
  }

  reset();
  await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.ok(tokensSent().includes(tokenFor('owner-phone')), 'valid again afterwards');
});

test('owner from old data (company without member rows) gets push; as soon as the company has members, only with a row of their own', opts, async () => {
  const { company: legacy } = await seedUser({ email: 'push-legacy@test.de', companyName: 'Altdaten GmbH' });
  const legacyApp = await appLogin('push-legacy@test.de');
  await register(legacyApp, 'legacy-phone');
  await db.run('DELETE FROM company_users WHERE company_id=?', legacy.id);

  await push.notify(legacy.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(tokensSent(), [tokenFor('legacy-phone')], 'without member rows the owner of the company counts as owner');

  reset();
  await seedUser({ email: 'push-legacy-member@test.de', companyId: legacy.id, role: 'member' });
  await push.notify(legacy.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(tokensSent(), [], 'as soon as there are members, the owner needs a row too');
});

test('many errors in one dispatch: stop after a few attempts, a single error event', opts, async () => {
  const emails = [];
  for (let i = 0; i < 12; i += 1) {
    const email = `push-bulk-${i}@test.de`;
    await seedUser({ email, companyId: company.id, role: 'accountant' });
    await register(await appLogin(email), `bulk-${i}`);
    broken.add(tokenFor(`bulk-${i}`));
    emails.push(email);
  }
  const before = (await db.get('SELECT COUNT(*)::int AS n FROM error_events')).n;
  const result = await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.ok(result.failed >= 12, JSON.stringify(result));
  const after = (await db.get('SELECT COUNT(*)::int AS n FROM error_events')).n;
  assert.ok(after - before <= 1, 'at most one error event per dispatch');
  await db.run('DELETE FROM users WHERE email = ANY(?)', [emails]);
});

test('without FCM credentials: registration works, but nothing is sent and nothing fails', opts, async () => {
  delete process.env.BELEGBAUM_FCM_CREDENTIALS;
  push.reset();
  push.setTransport(fakeTransport());
  try {
    assert.equal(push.isEnabled(), false);
    await register(ownerApp, 'owner-phone');
    const paid = await owner.post('/api/payments', { client_id: clientId, invoice_id: (await newInvoice()).id, amount: 5 });
    assert.equal(paid.status, 201);
    assert.deepEqual(await settled(), []);
    assert.equal(await push.notifyOverdue(company), 0);
  } finally {
    process.env.BELEGBAUM_FCM_CREDENTIALS = CREDENTIALS;
    push.reset();
    push.setTransport(fakeTransport());
  }
});

test('clean-up: old entries of the deduplication are removed, recent ones stay', opts, async () => {
  // on INSERT db.run appends RETURNING id; push_sent has no ID column
  await db.all(`INSERT INTO push_sent (company_id, event, entity_id, sent_at) VALUES (?, 'invoice_overdue', 900001, now() - interval '500 days') RETURNING entity_id`, company.id);
  await db.all(`INSERT INTO push_sent (company_id, event, entity_id, sent_at) VALUES (?, 'invoice_overdue', 900002, now() - interval '10 days') RETURNING entity_id`, company.id);
  assert.ok((await push.purgeSent()) >= 1);
  const left = await db.all('SELECT entity_id FROM push_sent WHERE entity_id IN (900001, 900002) ORDER BY entity_id');
  assert.deepEqual(left.map((r) => r.entity_id), [900002]);
});
