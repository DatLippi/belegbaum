'use strict';

/**
 * E2E: security decisions – issued invoices cannot be deleted (GoBD), signing out revokes the
 * session on the server (administration and portal), registration with mail confirmation without account enumeration.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const PORTAL_PW = 'Portal-Kennwort-2026';
const item = { description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 };

let app;
let owner;
let client;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'chef@entscheid.de', companyName: 'Entscheid GmbH' });
  owner = app.client();
  await owner.login('chef@entscheid.de');
  client = (await owner.post('/api/clients', { name: 'Kunde', email: 'kunde@entscheid.de' })).data.data;
});

test.after(async () => {
  delete process.env.BELEGBAUM_REGISTRATION_VERIFY;
  if (app) await app.close();
});

/** Second client with the same cookies (reuse the old session after signing out). */
function cloneClient(c) {
  const copy = app.client();
  for (const [k, v] of c.cookies) copy.cookies.set(k, v);
  return copy;
}

test('issued invoice: deleting gives 409 (single and bulk action), a draft can be deleted', opts, async () => {
  const sent = (await owner.post('/api/invoices', { client_id: client.id, items: [item] })).data.data;
  assert.equal((await owner.post(`/api/invoices/${sent.id}/status`, { status: 'sent' })).status, 200);
  assert.equal((await owner.del(`/api/invoices/${sent.id}`)).status, 409);
  const bulk = await owner.post('/api/invoices/bulk', { action: 'delete', ids: [sent.id] });
  assert.equal(bulk.data.data.failed, 1);
  assert.match(bulk.data.data.items[0].error, /stornieren/);
  assert.equal((await owner.get(`/api/invoices/${sent.id}`)).status, 200, 'the invoice still exists');

  const draft = (await owner.post('/api/invoices', { client_id: client.id, items: [item] })).data.data;
  assert.equal((await owner.del(`/api/invoices/${draft.id}`)).status, 200);
});

test('signing out revokes the session on the server (administration)', opts, async () => {
  const c = app.client();
  await c.login('chef@entscheid.de');
  const stolen = cloneClient(c);
  assert.equal((await stolen.get('/api/auth/me')).status, 200);
  assert.equal((await c.post('/api/auth/logout')).status, 200);
  assert.equal((await stolen.get('/api/auth/me')).status, 401, 'the old cookie is invalid after signing out');
  assert.equal((await owner.get('/api/auth/me')).status, 200, 'other sessions stay active');
});

test('signing out revokes the session on the server (portal)', opts, async () => {
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: PORTAL_PW })).status, 200);
  const p = app.client();
  assert.equal((await p.post('/api/portal/login', { email: 'kunde@entscheid.de', password: PORTAL_PW })).status, 200);
  const stolen = cloneClient(p);
  assert.equal((await stolen.get('/api/portal/me')).status, 200);
  assert.equal((await p.post('/api/portal/logout')).status, 200);
  assert.equal((await stolen.get('/api/portal/me')).status, 401);
});

test('registration with mail confirmation: no sign-in before confirming, same response for known addresses', opts, async () => {
  process.env.BELEGBAUM_REGISTRATION_VERIFY = '1';
  const mails = [];
  const orig = console.log;
  console.log = (line, ...rest) => {
    if (typeof line === 'string' && line.includes('System mail')) mails.push(JSON.parse(line));
    else orig(line, ...rest);
  };
  try {
    const c = app.client();
    const reg = await c.post('/api/auth/register', { email: 'Neu@Entscheid.de', password: 'Sehr-sicheres-Pw-77', name: 'Neu' });
    assert.equal(reg.status, 200);
    assert.equal(reg.data.verify_required, true);
    assert.equal(reg.data.user, undefined);
    assert.equal(c.cookies.size, 0, 'no session before confirming');

    const known = await app.client().post('/api/auth/register', { email: 'chef@entscheid.de', password: 'Sehr-sicheres-Pw-77' });
    assert.equal(known.status, 200);
    assert.deepEqual(Object.keys(known.data).sort(), Object.keys(reg.data).sort(), 'same response → no enumeration');

    // Unconfirmed and wrong answer the same (no enumeration via the login)
    const login = await app.client().post('/api/auth/login', { email: 'neu@entscheid.de', password: 'Sehr-sicheres-Pw-77' });
    const wrong = await app.client().post('/api/auth/login', { email: 'chef@entscheid.de', password: 'Sehr-sicheres-Pw-77' });
    assert.equal(login.status, 401);
    assert.deepEqual(login.data, wrong.data);

    const mail = mails.find((m) => m.to === 'neu@entscheid.de');
    assert.ok(mail, 'confirmation mail');
    assert.ok(mails.some((m) => m.to === 'chef@entscheid.de' && /bereits/.test(m.subject)), 'notice to the known address');
    const token = /#\/verify\/([\w-]+)/.exec(mail.text)[1];

    const pw = 'Sehr-sicheres-Pw-77';
    assert.equal((await app.client().post('/api/auth/verify', { token: 'x'.repeat(40), password: pw })).status, 400);
    const without = await app.client().post('/api/auth/verify', { token });
    assert.equal(without.status, 400);
    assert.equal(without.data.password_required, true, 'confirming only with the password');
    assert.equal((await app.client().post('/api/auth/verify', { token, password: 'Falsches-Passwort-99' })).status, 400);
    const v = app.client();
    assert.equal((await v.post('/api/auth/verify', { token, password: pw })).status, 200, 'a wrong password does not use up the link');
    assert.equal((await v.get('/api/auth/me')).status, 200, 'signed in after confirming');
    assert.equal((await app.client().post('/api/auth/verify', { token, password: pw })).status, 400, 'link only once');
    await app.client().login('neu@entscheid.de', pw);

    // Registration in advance by third parties: the real owner then registers herself; her credentials apply,
    // the link from the foreign registration is invalidated and the foreign password activates nothing.
    mails.length = 0;
    await app.client().post('/api/auth/register', { email: 'opfer@entscheid.de', password: 'Angreifer-Pw-4711', company_name: 'Fremd GmbH' });
    const foreignToken = /#\/verify\/([\w-]+)/.exec(mails.find((m) => m.to === 'opfer@entscheid.de').text)[1];
    mails.length = 0;
    await app.client().post('/api/auth/register', { email: 'opfer@entscheid.de', password: 'Inhaberin-Pw-0815', company_name: 'Echt GmbH' });
    const ownMail = mails.find((m) => m.to === 'opfer@entscheid.de');
    assert.ok(ownMail && !/bereits/.test(ownMail.subject), 'new confirmation link instead of "already registered"');
    const ownToken = /#\/verify\/([\w-]+)/.exec(ownMail.text)[1];
    assert.equal((await app.client().post('/api/auth/verify', { token: foreignToken, password: 'Angreifer-Pw-4711' })).status, 400, 'the old link is no longer valid');
    assert.equal((await app.client().post('/api/auth/verify', { token: ownToken, password: 'Angreifer-Pw-4711' })).status, 400, 'somebody else\'s password activates nothing');
    const victim = app.client();
    assert.equal((await victim.post('/api/auth/verify', { token: ownToken, password: 'Inhaberin-Pw-0815' })).status, 200);
    assert.equal((await app.client().post('/api/auth/login', { email: 'opfer@entscheid.de', password: 'Angreifer-Pw-4711' })).status, 401);
    const company = await victim.get('/api/auth/me');
    assert.equal(company.data.company.name, 'Echt GmbH');
  } finally {
    console.log = orig;
    delete process.env.BELEGBAUM_REGISTRATION_VERIFY;
  }
});
