'use strict';

/**
 * E2E: customer portal – optional two-factor sign-in (TOTP), session revocation via the
 * token version (sign out everywhere, password change, 2FA change, admin reset), secrets never in
 * responses and portal branding (only public company fields).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, holdClock } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const PUBLIC_URL = 'https://portal.example.test';
const PW = 'portal-passwort';

let app;
let db;
let totp;
let portalLogin;
let owner;
let ownerB;
let company;
const mails = [];

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_PUBLIC_URL: PUBLIC_URL, BELEGBAUM_MAGIC_LINK_IP_MAX: '1000' });
  db = require('../helpers/testDb').db;
  await require('../helpers/testDb').reset();
  const mailer = require('../../src/mailer');
  const original = mailer.sendMail;
  mailer.sendMail = async (co, msg) => {
    mails.push({ to: msg.to, text: msg.text });
    return original(co, msg);
  };
  totp = require('../../src/totp');
  portalLogin = require('../../src/portalLogin');
  ({ company } = await seedUser({ email: 'chef@test.de', companyName: 'Marken GmbH' }));
  await seedUser({ email: 'leser@test.de', companyId: company.id, role: 'viewer' });
  await seedUser({ email: 'chef-b@test.de', companyName: 'Andere AG' });
  owner = app.client();
  await owner.login('chef@test.de');
  ownerB = app.client();
  await ownerB.login('chef-b@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

/** Create a client with portal access and a password. */
async function portalClient(name, email) {
  const k = (await owner.post('/api/clients', { name, email })).data.data;
  assert.equal((await owner.post(`/api/clients/${k.id}/portal`, { enabled: true, password: PW })).status, 200);
  return k;
}

async function session(email, extra = {}) {
  const p = app.client();
  const res = await p.post('/api/portal/login', { email, password: PW, ...extra });
  return { p, res };
}

/**
 * TOTP code of a time step relative to now (−1, 0, +1 lie within the tolerance window). Every code is valid only
 * once (replay protection), so consecutive sign-ins use ascending time steps.
 */
const codeAt = (secret, steps = 0) => totp.totp(secret, Date.now() + steps * 30000);

/** Set up and enable 2FA for the session `p` (code of the time step `steps`); returns the secret. */
async function enable2fa(p, steps = 0) {
  const setup = await p.post('/api/portal/2fa/setup');
  assert.equal(setup.status, 200, JSON.stringify(setup.data));
  const { secret } = setup.data.data;
  assert.equal((await p.post('/api/portal/2fa/enable', { password: PW, code: codeAt(secret, steps) })).status, 200);
  return secret;
}

const lastToken = (email, kind) => {
  const mail = mails.filter((m) => m.to === email).at(-1);
  return mail.text.match(new RegExp(`/#/portal/${kind}/([A-Za-z0-9_-]+)`))[1];
};

test('2FA: set-up, activation and sign-in in two steps', opts, async (t) => {
  holdClock(t);
  const k = await portalClient('Kunde 2FA', 'zwei@kunde.de');
  const { p } = await session('zwei@kunde.de');
  const other = (await session('zwei@kunde.de')).p;

  const setup = await p.post('/api/portal/2fa/setup');
  assert.equal(setup.status, 200);
  const { secret, otpauth_url: url, qr } = setup.data.data;
  assert.match(url, /^otpauth:\/\/totp\/Marken%20GmbH:/);
  assert.ok(qr.startsWith('data:image/png;base64,'));
  const row = await db.get('SELECT portal_totp_secret, portal_totp_enabled FROM clients WHERE id=?', k.id);
  assert.ok(row.portal_totp_secret.startsWith('v1:'), 'stored encrypted');
  assert.equal(row.portal_totp_secret.includes(secret), false);
  assert.equal(row.portal_totp_enabled, false, 'active only after confirming');

  assert.equal((await p.post('/api/portal/2fa/enable', { password: PW, code: '000000' })).status, 400);
  const enableCode = totp.totp(secret);
  assert.equal((await p.post('/api/portal/2fa/enable', { password: PW, code: enableCode })).status, 200);
  const me = (await p.get('/api/portal/me')).data;
  assert.equal(me.client.totp_enabled, true, 'the own session continues with a new cookie');
  assert.equal((await other.get('/api/portal/me')).status, 401, 'the other session is revoked');

  // Stage 1: correct password → only totp_required, no cookie
  const step1 = await session('zwei@kunde.de');
  assert.equal(step1.res.status, 200);
  assert.deepEqual(step1.res.data, { totp_required: true });
  assert.equal((await step1.p.get('/api/portal/me')).status, 401);
  // a wrong password keeps the uniform message (no hint about 2FA)
  const wrongPw = await app.client().post('/api/portal/login', { email: 'zwei@kunde.de', password: 'falsch', code: totp.totp(secret) });
  assert.equal(wrongPw.status, 401);
  assert.equal(wrongPw.data.totp_required, undefined);
  // wrong code
  const wrong = await session('zwei@kunde.de', { code: '123456' });
  assert.equal(wrong.res.status, 401);
  assert.equal(wrong.res.data.totp_required, true);
  assert.equal((await wrong.p.get('/api/portal/me')).status, 401);
  // a code already used (activation) is rejected
  const replay = await session('zwei@kunde.de', { code: enableCode });
  assert.equal(replay.res.status, 401);
  assert.equal((await replay.p.get('/api/portal/me')).status, 401);
  // correct code that has not been used yet
  const ok = await session('zwei@kunde.de', { code: codeAt(secret, 1) });
  assert.equal(ok.res.status, 200);
  assert.equal((await ok.p.get('/api/portal/me')).data.client.id, k.id);
});

test('2FA also applies to the sign-in link and the invitation; the token is only used up with a valid code', opts, async (t) => {
  holdClock(t);
  await portalClient('Kunde Link 2FA', 'link2fa@kunde.de');
  const secret = await enable2fa((await session('link2fa@kunde.de')).p, -1);
  const k = (await db.get("SELECT id FROM clients WHERE email='link2fa@kunde.de'"));

  await app.client().post('/api/portal/magic-link/request', { email: 'link2fa@kunde.de' });
  await portalLogin.settled();
  const magic = lastToken('link2fa@kunde.de', 'magic');
  const info = await app.client().post('/api/portal/link-info', { token: magic });
  assert.equal(info.data.data.totp_required, true);
  const p = app.client();
  assert.deepEqual((await p.post('/api/portal/magic-link/consume', { token: magic })).data, { totp_required: true });
  assert.equal((await p.get('/api/portal/me')).status, 401);
  assert.equal((await p.post('/api/portal/magic-link/consume', { token: magic, code: '111111' })).status, 401);
  assert.equal((await p.post('/api/portal/magic-link/consume', { token: magic, code: codeAt(secret, 0) })).status, 200);
  assert.equal((await p.get('/api/portal/me')).status, 200);

  await owner.post(`/api/clients/${k.id}/portal-invite`);
  const invite = lastToken('link2fa@kunde.de', 'invite');
  const q = app.client();
  assert.deepEqual((await q.post('/api/portal/invite/accept', { token: invite, password: 'neu-passwort' })).data, { totp_required: true });
  assert.equal((await q.post('/api/portal/invite/accept', { token: invite, password: 'neu-passwort', code: codeAt(secret, 1) })).status, 200);
  assert.equal((await p.get('/api/portal/me')).status, 401, 'a new password revokes older sessions');
  assert.equal((await q.get('/api/portal/me')).status, 200);
});

test('revoking: sign out everywhere, change of password, switch off 2FA, password set by the administration', opts, async (t) => {
  holdClock(t);
  const k = await portalClient('Kunde Widerruf', 'widerruf@kunde.de');

  // sign out everywhere
  const a = (await session('widerruf@kunde.de')).p;
  const b = (await session('widerruf@kunde.de')).p;
  assert.equal((await a.post('/api/portal/logout-all')).status, 200);
  assert.equal((await a.get('/api/portal/me')).status, 401);
  assert.equal((await b.get('/api/portal/me')).status, 401);

  // change the password: the current session stays, others end
  const c = (await session('widerruf@kunde.de')).p;
  const d = (await session('widerruf@kunde.de')).p;
  assert.equal((await c.post('/api/portal/password', { current: 'falsch', new: 'ganz-neu-123' })).status, 400);
  assert.equal((await c.post('/api/portal/password', { current: PW, new: 'kurz' })).status, 400);
  assert.equal((await c.post('/api/portal/password', { current: PW, new: 'ganz-neu-123' })).status, 200);
  assert.equal((await c.get('/api/portal/me')).status, 200);
  assert.equal((await d.get('/api/portal/me')).status, 401);
  assert.equal((await app.client().post('/api/portal/login', { email: 'widerruf@kunde.de', password: 'ganz-neu-123' })).status, 200);
  assert.equal((await c.post('/api/portal/password', { current: 'ganz-neu-123', new: PW })).status, 200);

  // switching 2FA off (with the password) revokes other sessions
  const secret = await enable2fa(c);
  const e = (await session('widerruf@kunde.de', { code: codeAt(secret, 1) })).p;
  assert.equal((await c.post('/api/portal/2fa/disable', { code: '000000' })).status, 400);
  assert.equal((await c.post('/api/portal/2fa/disable', { password: PW })).status, 200);
  assert.equal((await c.get('/api/portal/me')).data.client.totp_enabled, false);
  assert.equal((await e.get('/api/portal/me')).status, 401);
  assert.equal((await session('widerruf@kunde.de')).res.data.client.id, k.id, 'sign-in without a code again');

  // the administration sets a new password → sessions end
  const f = (await session('widerruf@kunde.de')).p;
  assert.equal((await owner.post(`/api/clients/${k.id}/portal`, { enabled: true, password: 'vom-chef-123' })).status, 200);
  assert.equal((await f.get('/api/portal/me')).status, 401);
  // saving without a password change leaves sessions in place
  const g = app.client();
  assert.equal((await g.post('/api/portal/login', { email: 'widerruf@kunde.de', password: 'vom-chef-123' })).status, 200);
  assert.equal((await owner.post(`/api/clients/${k.id}/portal`, { enabled: true })).status, 200);
  assert.equal((await g.get('/api/portal/me')).status, 200);
});

test('admin: reset 2FA (only own clients, not as viewer), secret never in responses', opts, async (t) => {
  holdClock(t);
  const k = await portalClient('Kunde Reset', 'reset@kunde.de');
  const p = (await session('reset@kunde.de')).p;
  const secret = await enable2fa(p);
  const sealed = (await db.get('SELECT portal_totp_secret FROM clients WHERE id=?', k.id)).portal_totp_secret;

  const project = (await owner.post('/api/projects', { name: 'Projekt Reset', client_id: k.id })).data;
  const projectId = (project.data && project.data.id) || project.id;
  const rec = (await owner.post('/api/recurring', { client_id: k.id, frequency: 'monthly', items: [{ description: 'Abo', quantity: 1, unit_price: 10, tax_rate: 19 }] })).data.data;
  const responses = {
    'GET /api/clients/:id': (await owner.get(`/api/clients/${k.id}`)).data,
    'GET /api/clients': (await owner.get('/api/clients')).data,
    'GET /api/projects/:id': (await owner.get(`/api/projects/${projectId}`)).data,
    'GET /api/recurring/:id': (await owner.get(`/api/recurring/${rec.id}`)).data,
    'GET /api/portal/me': (await p.get('/api/portal/me')).data,
  };
  for (const [name, body] of Object.entries(responses)) {
    const json = JSON.stringify(body);
    for (const needle of ['portal_totp_secret', 'portal_password_hash', sealed, secret]) {
      assert.equal(json.includes(needle), false, `${name} contains ${needle.slice(0, 20)}`);
    }
  }
  assert.ok(JSON.stringify(responses['GET /api/projects/:id']).includes('Kunde Reset'), 'the client stays visible in the project');
  assert.equal(responses['GET /api/clients/:id'].data.portal_totp_enabled, true, 'the admin only sees the status');

  assert.equal((await ownerB.post(`/api/clients/${k.id}/portal-2fa-reset`)).status, 404, 'other tenant');
  const viewer = app.client();
  await viewer.login('leser@test.de');
  assert.equal((await viewer.post(`/api/clients/${k.id}/portal-2fa-reset`)).status, 403);
  assert.equal((await p.get('/api/portal/me')).status, 200);

  assert.equal((await owner.post(`/api/clients/${k.id}/portal-2fa-reset`)).status, 200);
  assert.equal((await p.get('/api/portal/me')).status, 401, 'sessions end');
  const row = await db.get('SELECT portal_totp_secret, portal_totp_enabled FROM clients WHERE id=?', k.id);
  assert.equal(row.portal_totp_enabled, false);
  assert.equal(row.portal_totp_secret, null);
  const again = await session('reset@kunde.de');
  assert.equal(again.res.data.client.id, k.id, 'sign-in without a code');
  const audit = await db.get("SELECT * FROM activity_log WHERE entity='client' AND entity_id=? AND action='portal_2fa_reset'", k.id);
  assert.ok(audit, 'reset logged');
});

test('branding: logo, brand colour and greeting before and after signing in – only public company fields', opts, async () => {
  const logo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const put = await owner.put('/api/settings/company', {
    logo,
    brand_color: '#aa3366',
    portal_welcome: 'Willkommen bei Marken!',
    smtp_pass: 'geheim-smtp',
    stripe_secret: 'sk_test_geheim',
    lock_note: 'intern',
  });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const k = await portalClient('Kunde Marke', 'marke@kunde.de');
  const { p } = await session('marke@kunde.de');
  const me = (await p.get('/api/portal/me')).data;
  assert.equal(me.company.name, 'Marken GmbH');
  assert.equal(me.company.logo, logo);
  assert.equal(me.company.brand_color, '#aa3366');
  assert.equal(me.company.portal_welcome, 'Willkommen bei Marken!');
  const allowed = new Set([
    'name', 'address1', 'address2', 'postal_code', 'city', 'state', 'country', 'email', 'phone', 'website', 'vat_number',
    'currency', 'locale', 'logo', 'brand_color', 'bank_details', 'invoice_footer', 'portal_welcome',
  ]);
  for (const key of Object.keys(me.company)) assert.ok(allowed.has(key), `unexpected company field ${key}`);
  const json = JSON.stringify(me);
  for (const needle of ['geheim-smtp', 'sk_test_geheim', 'intern', 'smtp', 'stripe', 'lock_']) {
    assert.equal(json.includes(needle), false, `/me contains ${needle}`);
  }

  // before the sign-in: branding from the one-time link
  await owner.post(`/api/clients/${k.id}/portal-invite`);
  const info = (await app.client().post('/api/portal/link-info', { token: lastToken('marke@kunde.de', 'invite'), purpose: 'invite' })).data.data;
  assert.deepEqual(info.company, { name: 'Marken GmbH', locale: 'de', logo, brand_color: '#aa3366', portal_welcome: 'Willkommen bei Marken!' });
  assert.equal(info.totp_required, false);
});

test('changing the password with active 2FA only with a code (a hijacked session cannot make itself permanent)', opts, async (t) => {
  holdClock(t);
  await portalClient('Code-Pflicht', 'codepflicht@kunde.de');
  const { p } = await session('codepflicht@kunde.de');
  const secret = await enable2fa(p);
  const without = await p.post('/api/portal/password', { current: PW, new: 'ganz-neu-456' });
  assert.equal(without.status, 400);
  assert.match(without.data.error, /Code/);
  assert.equal((await p.post('/api/portal/password', { current: PW, new: 'ganz-neu-456', code: codeAt(secret, 1) })).status, 200);
});
