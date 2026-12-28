'use strict';

/**
 * E2E: portal convenience – invitation (set a password), sign-in link by email, uniform
 * error messages (no account enumeration), one-time tokens only as a hash, rate limits,
 * email at several companies, disabled access, tenant separation and roles when inviting.
 *
 * The tokens are only in the email: for this the test watches `mailer.sendMail`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const PUBLIC_URL = 'https://portal.example.test';
const LINK_INVALID = 'Der Link ist ungültig oder abgelaufen.';
const LOGIN_FAILED = 'E-Mail oder Passwort ist falsch.';

let app;
let db;
let owner;
let ownerB;
let company;
let portalLogin;
const mails = [];

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_PUBLIC_URL: PUBLIC_URL, BELEGBAUM_MAGIC_LINK_IP_MAX: '1000' });
  db = require('../helpers/testDb').db;
  await require('../helpers/testDb').reset();
  const mailer = require('../../src/mailer');
  const original = mailer.sendMail;
  mailer.sendMail = async (co, msg) => {
    mails.push({ company: co.name, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
    return original(co, msg);
  };
  portalLogin = require('../../src/portalLogin');
  ({ company } = await seedUser({ email: 'chef@test.de', companyName: 'Portal GmbH' }));
  await seedUser({ email: 'leser@test.de', companyId: company.id, role: 'viewer' });
  await seedUser({ email: 'chef-b@test.de', companyName: 'Zweite Firma AG' });
  owner = app.client();
  await owner.login('chef@test.de');
  ownerB = app.client();
  await ownerB.login('chef-b@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

const tokenFrom = (mail, kind) => {
  const m = String(mail.text).match(new RegExp(`/#/portal/${kind}/([A-Za-z0-9_-]+)`));
  assert.ok(m, `no ${kind}link in the mail: ${mail.text}`);
  return m[1];
};
const mailsTo = (addr) => mails.filter((m) => m.to === addr);
const newClient = async (ownerClient, name, email) => (await ownerClient.post('/api/clients', { name, email })).data.data;
const requestLink = async (email) => {
  const res = await app.client().post('/api/portal/magic-link/request', { email });
  await portalLogin.settled();
  return res;
};

test('invitation: mail with a link, set a password, signed in; token stored only as a hash', opts, async () => {
  const k = await newClient(owner, 'Kunde Einladung', 'einladung@kunde.de');
  const res = await owner.post(`/api/clients/${k.id}/portal-invite`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.mail_status, 'simulated', 'only simulated without SMTP');
  assert.equal(res.data.portal_enabled, true);
  assert.equal(JSON.stringify(res.data).includes('/#/portal/invite/'), false, 'the link is not delivered to the administration');
  assert.equal((await owner.get(`/api/clients/${k.id}`)).data.data.portal_enabled, true);

  const mail = mailsTo('einladung@kunde.de').at(-1);
  assert.match(mail.subject, /Kundenportal von Portal GmbH/);
  assert.ok(mail.text.includes(`${PUBLIC_URL}/#/portal/invite/`), 'link base from BELEGBAUM_PUBLIC_URL');
  assert.ok(mail.html.includes('<a href="https://portal.example.test/#/portal/invite/'), 'link clickable in the HTML');
  const token = tokenFrom(mail, 'invite');

  // The database contains only the SHA-256 hash, nowhere the plain text
  const rows = await db.all('SELECT * FROM portal_login_tokens WHERE client_id=?', k.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.equal(rows[0].purpose, 'invite');
  assert.equal(JSON.stringify(rows).includes(token), false);
  const logged = await db.all('SELECT * FROM email_log WHERE entity=? AND entity_id=?', 'client', k.id);
  assert.equal(logged.length, 1);
  assert.equal(JSON.stringify(logged).includes(token), false, 'the mail log does not contain the token');

  const info = await app.client().post('/api/portal/link-info', { token, purpose: 'invite' });
  assert.equal(info.status, 200);
  assert.equal(info.data.data.company.name, 'Portal GmbH');
  assert.equal(info.data.data.client.email, 'einladung@kunde.de');

  const p = app.client();
  const short = await p.post('/api/portal/invite/accept', { token, password: 'kurz' });
  assert.equal(short.status, 400);
  const common = await p.post('/api/portal/invite/accept', { token, password: 'passwort123' });
  assert.equal(common.status, 400, 'common password');
  assert.match(common.data.error, /verbreitet/);
  const ok = await p.post('/api/portal/invite/accept', { token, password: 'neues-passwort' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.client.id, k.id);
  assert.equal((await p.get('/api/portal/me')).data.client.email, 'einladung@kunde.de');

  // only once
  const again = await app.client().post('/api/portal/invite/accept', { token, password: 'anderes-passwort' });
  assert.equal(again.status, 400);
  assert.equal(again.data.error, LINK_INVALID);
  // The password login works with the password that was set
  assert.equal((await app.client().post('/api/portal/login', { email: 'einladung@kunde.de', password: 'neues-passwort' })).status, 200);
  // The admin detail delivers no hash
  const detail = (await owner.get(`/api/clients/${k.id}`)).data.data;
  assert.equal(detail.portal_password_hash, undefined);
  assert.equal(detail.portal_password_set, true);
});

test('one-time links: wrong, expired, used up or replaced by a newer invitation → 400 with the same message', opts, async () => {
  const k = await newClient(owner, 'Kunde Ablauf', 'ablauf@kunde.de');
  await owner.post(`/api/clients/${k.id}/portal-invite`);
  const first = tokenFrom(mailsTo('ablauf@kunde.de').at(-1), 'invite');
  await owner.post(`/api/clients/${k.id}/portal-invite`);
  const second = tokenFrom(mailsTo('ablauf@kunde.de').at(-1), 'invite');
  assert.notEqual(first, second);

  const tries = [
    ['/api/portal/invite/accept', { token: first, password: 'passwort123' }],
    ['/api/portal/invite/accept', { token: crypto.randomBytes(32).toString('base64url'), password: 'passwort123' }],
    ['/api/portal/invite/accept', { token: 'x', password: 'passwort123' }],
    ['/api/portal/invite/accept', { token: { $ne: null }, password: 'passwort123' }],
    ['/api/portal/magic-link/consume', { token: second }, 'Einladung ist kein Anmeldelink'],
    ['/api/portal/magic-link/consume', { token: crypto.randomBytes(32).toString('base64url') }],
    ['/api/portal/link-info', { token: first, purpose: 'invite' }],
  ];
  for (const [url, body, why] of tries) {
    const r = await app.client().post(url, body);
    assert.equal(r.status, 400, `${url} ${why || JSON.stringify(body)}`);
    assert.equal(r.data.error, LINK_INVALID);
  }

  // expired
  await db.run("UPDATE portal_login_tokens SET expires_at = now() - interval '1 minute' WHERE client_id=?", k.id);
  const expired = await app.client().post('/api/portal/invite/accept', { token: second, password: 'passwort123' });
  assert.equal(expired.status, 400);
  assert.equal(expired.data.error, LINK_INVALID);
});

test('sign-in link: same response for a known/unknown email address, redeemed only once by POST', opts, async () => {
  const k = await newClient(owner, 'Kunde Link', 'link@kunde.de');
  await owner.post(`/api/clients/${k.id}/portal-invite`);
  const before = mails.length;

  const known = await requestLink('LINK@kunde.de ');
  const unknown = await requestLink('niemand@kunde.de');
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(known.data, unknown.data, 'identical response');
  assert.equal(mails.length, before + 1, 'only the known address receives a mail');

  const mail = mailsTo('link@kunde.de').at(-1);
  assert.match(mail.text, /15 Minuten/);
  assert.match(mail.text, /Portal GmbH/);
  const token = tokenFrom(mail, 'magic');
  const stored = await db.get("SELECT * FROM portal_login_tokens WHERE client_id=? AND purpose='magic' ORDER BY id DESC LIMIT 1", k.id);
  assert.equal(stored.token_hash, portalLogin.hashToken(token));
  assert.notEqual(stored.token_hash, token);

  // Link info uses nothing up
  assert.equal((await app.client().post('/api/portal/link-info', { token })).status, 200);
  const p = app.client();
  const res = await p.post('/api/portal/magic-link/consume', { token });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal((await p.get('/api/portal/me')).data.client.id, k.id);
  const again = await app.client().post('/api/portal/magic-link/consume', { token });
  assert.equal(again.status, 400);
  assert.equal(again.data.error, LINK_INVALID);

  // at most one link per client in 2 minutes
  const count = mails.length;
  assert.equal((await requestLink('link@kunde.de')).status, 200);
  assert.equal(mails.length, count, 'a second link within the waiting time is not sent');
});

test('sign-in link: the rate limit per email address applies – the same for known and unknown addresses', opts, async () => {
  const k = await newClient(owner, 'Kunde Limit', 'limit@kunde.de');
  await owner.post(`/api/clients/${k.id}/portal-invite`);
  const statuses = async (email) => {
    const out = [];
    for (let i = 0; i < 4; i++) out.push((await requestLink(email)).status);
    return out;
  };
  assert.deepEqual(await statuses('limit@kunde.de'), [200, 200, 200, 429]);
  assert.deepEqual(await statuses('LIMIT@kunde.de'), [429, 429, 429, 429], 'normalisation of the email address');
  assert.deepEqual(await statuses('unbekannt-limit@kunde.de'), [200, 200, 200, 429]);
});

test('sign-in link with the same email address in several companies: one link of its own per company', opts, async () => {
  const MAIL = 'mehrfach-link@kunde.de';
  const a = await newClient(owner, 'Mehrfach A', MAIL);
  const b = await newClient(ownerB, 'Mehrfach B', MAIL);
  await owner.post(`/api/clients/${a.id}/portal-invite`);
  await ownerB.post(`/api/clients/${b.id}/portal-invite`);
  const before = mailsTo(MAIL).length;
  await requestLink(MAIL);
  const sent = mailsTo(MAIL).slice(before);
  assert.equal(sent.length, 2);
  const byCompany = Object.fromEntries(sent.map((m) => [m.company, tokenFrom(m, 'magic')]));
  assert.ok(sent.find((m) => m.company === 'Zweite Firma AG').text.includes('Zweite Firma AG'), 'the mail names the company');
  for (const [name, token] of Object.entries(byCompany)) {
    const p = app.client();
    assert.equal((await p.post('/api/portal/magic-link/consume', { token })).status, 200);
    assert.equal((await p.get('/api/portal/me')).data.company.name, name);
  }
});

test('deactivated access: no sign-in link, open invitations and links become invalid', opts, async () => {
  const k = await newClient(owner, 'Kunde Aus', 'aus@kunde.de');
  await owner.post(`/api/clients/${k.id}/portal-invite`);
  const invite = tokenFrom(mailsTo('aus@kunde.de').at(-1), 'invite');
  await requestLink('aus@kunde.de');
  const magic = tokenFrom(mailsTo('aus@kunde.de').at(-1), 'magic');

  assert.equal((await owner.post(`/api/clients/${k.id}/portal`, { enabled: false })).status, 200);
  assert.equal((await app.client().post('/api/portal/magic-link/consume', { token: magic })).status, 400);
  assert.equal((await app.client().post('/api/portal/invite/accept', { token: invite, password: 'passwort123' })).status, 400);

  const count = mails.length;
  await db.run("UPDATE portal_login_tokens SET created_at = now() - interval '1 hour' WHERE client_id=?", k.id);
  assert.equal((await requestLink('aus@kunde.de')).status, 200);
  assert.equal(mails.length, count, 'no link for deactivated access');
});

test('inviting: only own clients, not as viewer, only with an email address', opts, async () => {
  const k = await newClient(owner, 'Kunde Mandant', 'mandant@kunde.de');
  const count = mails.length;
  assert.equal((await ownerB.post(`/api/clients/${k.id}/portal-invite`)).status, 404, 'other tenant');
  const viewer = app.client();
  await viewer.login('leser@test.de');
  assert.equal((await viewer.post(`/api/clients/${k.id}/portal-invite`)).status, 403, 'viewer');
  assert.equal(mails.length, count);
  assert.equal((await owner.get(`/api/clients/${k.id}`)).data.data.portal_enabled, false);

  const noMail = await newClient(owner, 'Kunde ohne Mail', '');
  assert.equal((await owner.post(`/api/clients/${noMail.id}/portal-invite`)).status, 400);
});

test('portal sign-in: same message for an unknown email address, inactive access and a wrong password', opts, async () => {
  const active = await newClient(owner, 'Kunde Aktiv', 'aktiv@kunde.de');
  await owner.post(`/api/clients/${active.id}/portal`, { enabled: true, password: 'richtig-123' });
  const inactive = await newClient(owner, 'Kunde Inaktiv', 'inaktiv@kunde.de');
  await owner.post(`/api/clients/${inactive.id}/portal`, { enabled: true, password: 'richtig-123' });
  await owner.post(`/api/clients/${inactive.id}/portal`, { enabled: false });

  const login = (email, password) => app.client().post('/api/portal/login', { email, password });
  const cases = [
    await login('gibtsnicht@kunde.de', 'richtig-123'),
    await login('inaktiv@kunde.de', 'richtig-123'),
    await login('aktiv@kunde.de', 'falsch-123'),
  ];
  for (const r of cases) {
    assert.equal(r.status, 401);
    assert.deepEqual(r.data, { error: LOGIN_FAILED });
  }
  assert.equal((await login('aktiv@kunde.de', 'richtig-123')).status, 200);
});
