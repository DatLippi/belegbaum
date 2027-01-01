'use strict';

/**
 * E2E: limits for failed sign-ins, and what ends open links and stored passwords of a mail server.
 * - A counter belongs to one kind of sign-in: success in the portal does not reset the one of the administration.
 * - Codes of the second factor are also counted per account, whatever address the request names and wherever it comes from.
 * - Links end with what they were based on: the rights of the inviting person, the address and the password of the account.
 * - A stored password belongs to its mail server and is never sent to another one.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, holdClock, inviteMember, PASSWORD } = require('../helpers/httpApp');
const { smtpServer } = require('../helpers/smtpServer');

const opts = { skip: process.env.BELEGBAUM_TEST_DB !== '1' };
const PORTAL_PASSWORD = 'portal-passwort';

let app;
let db;
let smtp;
let owner;
let company;
let throttle;

async function loggedIn(email) {
  const c = app.client();
  await c.login(email);
  return c;
}

/** Client with portal access and a password. */
async function portalClient(email) {
  const client = (await owner.post('/api/clients', { name: email, email })).data.data;
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: PORTAL_PASSWORD })).status, 200);
  return client;
}

const times = async (n, fn) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push((await fn(i)).status);
  return out;
};

/** Secret of a second factor that is switched on, without using up a code. */
async function secondFactor(table, prefix, id) {
  const secret = require('../../src/totp').generateSecret();
  await db.run(`UPDATE ${table} SET ${prefix}totp_secret=?, ${prefix}totp_enabled=true, ${prefix}totp_last_step=NULL WHERE id=?`, require('../../src/secretBox').sealText(secret), id);
  return secret;
}
/** A code that is not valid now. */
function wrongCode(secret) {
  const { totp } = require('../../src/totp');
  const valid = [-2, -1, 0, 1, 2].map((s) => totp(secret, Date.now() + s * 30000));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !valid.includes(c));
}

test.before(async () => {
  if (!opts.skip) {
    smtp = await smtpServer();
    app = await startApp({ BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1', BELEGBAUM_TRUST_PROXY: '1', BELEGBAUM_MAGIC_LINK_IP_MAX: '1000' });
    await require('../helpers/testDb').reset();
    db = require('../helpers/testDb').db;
    ({ throttle } = require('../../src/security'));
    ({ company } = await seedUser({ email: 'chef@rules.example', companyName: 'Regel GmbH' }));
    owner = await loggedIn('chef@rules.example');
  }
});
test.after(async () => {
  if (smtp) smtp.server.close();
  if (app) await app.close();
});

test('signing in to the portal does not reset the failed sign-ins of the administration', opts, async () => {
  await seedUser({ email: 'ziel@rules.example', companyName: 'Ziel GmbH' });
  await portalClient('ziel@rules.example');
  const c = app.client();
  const wrong = () => c.post('/api/auth/login', { email: 'ziel@rules.example', password: 'falsch' });
  assert.deepEqual(await times(4, wrong), [401, 401, 401, 401]);
  assert.equal((await app.client().post('/api/portal/login', { email: 'ziel@rules.example', password: PORTAL_PASSWORD })).status, 200);
  assert.deepEqual(await times(2, wrong), [401, 429]);
});

test('a link from a mail does not reset the failed sign-ins of an address named with it', opts, async () => {
  await seedUser({ email: 'ziel2@rules.example', companyName: 'Ziel Zwei GmbH' });
  const own = await portalClient('eigen@rules.example');
  const c = app.client();
  const wrong = () => c.post('/api/auth/login', { email: 'ziel2@rules.example', password: 'falsch' });
  assert.deepEqual(await times(4, wrong), [401, 401, 401, 401]);
  const token = await require('../../src/portalLogin').issueToken({ companyId: company.id, clientId: own.id, purpose: 'magic' });
  assert.equal((await app.client().post('/api/portal/magic-link/consume', { token, email: 'ziel2@rules.example' })).status, 200);
  assert.deepEqual(await times(2, wrong), [401, 429]);
});

test('codes of the second factor are counted per client, whatever address the request names', opts, async (t) => {
  const client = await portalClient('zwei@rules.example');
  holdClock(t);
  const secret = await secondFactor('clients', 'portal_', client.id);
  const token = await require('../../src/portalLogin').issueToken({ companyId: company.id, clientId: client.id, purpose: 'magic' });
  const code = wrongCode(secret);
  const guess = (i) => app.client().post('/api/portal/magic-link/consume', { token, code, email: `n${i}@rules.example` });
  assert.deepEqual(await times(6, guess), [401, 401, 401, 401, 401, 429]);
  const signIn = await app.client().post('/api/portal/login', { email: 'zwei@rules.example', password: PORTAL_PASSWORD, code });
  assert.equal(signIn.status, 429, 'the same limit in every way into the portal');
});

test('codes of the second factor are counted per account, wherever the requests come from', opts, async (t) => {
  const { user } = await seedUser({ email: 'faktor@rules.example', companyName: 'Faktor GmbH' });
  holdClock(t);
  const secret = await secondFactor('users', '', user.id);
  const login = (totp, ip) => app.client().post('/api/auth/login', { email: 'faktor@rules.example', password: PASSWORD, totp }, { headers: { 'X-Forwarded-For': ip } });
  const code = wrongCode(secret);
  assert.deepEqual(await times(6, (i) => login(code, `203.0.113.${i + 1}`)), [401, 401, 401, 401, 401, 429]);
  throttle.state.clear();
  await db.run('DELETE FROM login_throttle');
  // All at once: the sixth does not slip through while the others are being checked
  const many = await Promise.all(Array.from({ length: 20 }, (_, i) => login(code, `198.51.100.${i + 1}`)));
  assert.equal(many.filter((r) => r.status === 401).length, 5);
  throttle.state.clear();
  await db.run('DELETE FROM login_throttle');
  assert.equal((await login(require('../../src/totp').totp(secret), '203.0.113.99')).status, 200);
});

test('switching on the second factor in the portal limits wrong passwords', opts, async () => {
  await portalClient('an@rules.example');
  const p = app.client();
  assert.equal((await p.post('/api/portal/login', { email: 'an@rules.example', password: PORTAL_PASSWORD })).status, 200);
  assert.equal((await p.post('/api/portal/2fa/setup')).status, 200);
  assert.deepEqual(await times(6, () => p.post('/api/portal/2fa/enable', { password: 'falsch', code: '123456' })), [400, 400, 400, 400, 400, 429]);
});

test('a link that is withheld from the inviting person does not go through the mail server of the company', opts, async () => {
  await db.run("UPDATE companies SET smtp_host='127.0.0.1', smtp_port=?, smtp_secure=false WHERE id=?", smtp.port, company.id);
  const instance = await smtpServer();
  Object.assign(process.env, { BELEGBAUM_SMTP_HOST: '127.0.0.1', BELEGBAUM_SMTP_PORT: String(instance.port) });
  try {
    const invite = await owner.post('/api/companies/users', { email: 'fremd@rules.example', role: 'member' });
    assert.equal(invite.status, 202);
    assert.equal(invite.data.data.link_withheld, true);
    assert.equal(invite.data.data.mailed, true);
    assert.deepEqual(smtp.mails.map((m) => m.to), []);
    assert.deepEqual(instance.mails.map((m) => m.to), [['fremd@rules.example']]);
  } finally {
    delete process.env.BELEGBAUM_SMTP_HOST;
    delete process.env.BELEGBAUM_SMTP_PORT;
    instance.server.close();
    await db.run("UPDATE companies SET smtp_host='' WHERE id=?", company.id);
  }
});

test('a link for a new password ends with the address and the password it was requested for', opts, async () => {
  const reset = require('../../src/passwordReset');
  const { createHash } = require('node:crypto');
  const { user } = await seedUser({ email: 'alt@rules.example', companyName: 'Alt GmbH' });
  const c = await loggedIn('alt@rules.example');
  const link = async (token) => {
    await db.run("INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, 'reset', ?, now() + interval '1 hour')", user.id, createHash('sha256').update(token).digest('hex'));
    assert.ok(await reset.pendingReset(token));
    return token;
  };
  const first = await link('a'.repeat(43));
  assert.equal((await c.put('/api/settings/profile', { email: 'neu@rules.example', current_password: PASSWORD })).status, 200);
  assert.ok(!(await reset.pendingReset(first)), 'after a change of the address');

  const second = await link('b'.repeat(43));
  assert.equal((await c.put('/api/settings/password', { current: PASSWORD, next: 'Ein-neues-Wort-77' })).status, 200);
  assert.ok(!(await reset.pendingReset(second)), 'after a change of the password');

  const third = await link('c'.repeat(43));
  const change = 'd'.repeat(43);
  await db.run("INSERT INTO user_tokens (user_id, purpose, token_hash, new_email, expires_at) VALUES (?, 'email_change', ?, 'drei@rules.example', now() + interval '1 hour')", user.id, createHash('sha256').update(change).digest('hex'));
  assert.equal((await c.post('/api/auth/email/confirm', { token: change })).status, 200);
  assert.ok(!(await reset.pendingReset(third)), 'after the confirmed change of the address');
});

test('invitations end when the inviting person loses the right to invite', opts, async () => {
  const preview = (link) => app.client().post('/api/auth/invite/preview', { token: link.split('/invite/')[1] });
  const invite = async (by, email, role = 'admin') => (await by.post('/api/companies/users', { email, role })).data.data.link;
  const admin = await inviteMember(app, owner, { email: 'admin1@rules.example', role: 'admin' });
  const kept = await invite(owner, 'bleibt@rules.example');

  const first = await invite(admin.member, 'gast1@rules.example');
  assert.equal((await preview(first)).status, 200);
  assert.equal((await owner.put(`/api/companies/users/${admin.id}`, { role: 'member' })).status, 200);
  assert.equal((await preview(first)).status, 404, 'after the downgrade');

  assert.equal((await owner.put(`/api/companies/users/${admin.id}`, { role: 'admin' })).status, 200);
  const second = await invite(admin.member, 'gast2@rules.example');
  assert.equal((await owner.del(`/api/companies/users/${admin.id}`)).status, 200);
  assert.equal((await preview(second)).status, 404, 'after the removal');

  const partner = await inviteMember(app, owner, { email: 'partner@rules.example', role: 'owner' });
  const third = await invite(partner.member, 'gast3@rules.example', 'owner');
  assert.equal((await owner.put(`/api/companies/users/${partner.id}`, { role: 'admin' })).status, 200);
  assert.equal((await preview(third)).status, 404, 'an administrator could not have invited an owner');
  assert.equal((await preview(kept)).status, 200, 'invitations of others stay');
});

test('an invitation sent while its sender is being removed is not created', opts, async () => {
  const admin = await inviteMember(app, owner, { email: 'geht@rules.example', role: 'admin' });
  let pending;
  await db.tx(async (t) => {
    // What the removal does, held open until the invitation waits for the company
    await t.get('SELECT id FROM companies WHERE id=? FOR UPDATE', company.id);
    await t.run('DELETE FROM company_users WHERE company_id=? AND user_id=?', company.id, admin.id);
    pending = admin.member.post('/api/companies/users', { email: 'nachzuegler@rules.example', role: 'admin' });
    for (let i = 0; i < 100; i++) {
      if (await db.get("SELECT 1 AS x FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")) return;
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.fail('the invitation does not wait for the removal');
  });
  assert.equal((await pending).status, 403);
  assert.equal(await db.get("SELECT 1 AS x FROM company_invites WHERE email='nachzuegler@rules.example'") || null, null);
});

test('a new portal password ends the open links of the client', opts, async () => {
  const portal = require('../../src/portalLogin');
  const client = await portalClient('links@rules.example');
  const link = () => portal.issueToken({ companyId: company.id, clientId: client.id, purpose: 'invite' });
  const used = (token) => app.client().post('/api/portal/invite/accept', { token, password: 'Fremd-Wort-99' });

  const first = await link();
  const p = app.client();
  assert.equal((await p.post('/api/portal/login', { email: 'links@rules.example', password: PORTAL_PASSWORD })).status, 200);
  assert.equal((await p.post('/api/portal/password', { current: PORTAL_PASSWORD, new: 'Eigenes-Wort-77' })).status, 200);
  assert.equal((await used(first)).status, 400, 'changed by the client');

  const second = await link();
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: 'Neues-Wort-88' })).status, 200);
  assert.equal((await used(second)).status, 400, 'set by the company');
});

test('two owners who downgrade each other at the same moment leave one owner', opts, async () => {
  const { company: two, user: one } = await seedUser({ email: 'eins@rules.example', companyName: 'Zwei Chefs GmbH' });
  const { user: other } = await seedUser({ email: 'zwei2@rules.example', companyId: two.id, role: 'owner' });
  const [a, b] = [await loggedIn('eins@rules.example'), await loggedIn('zwei2@rules.example')];
  for (let i = 0; i < 5; i++) {
    await Promise.all([a.put(`/api/companies/users/${other.id}`, { role: 'member' }), b.put(`/api/companies/users/${one.id}`, { role: 'member' })]);
    assert.ok((await db.get("SELECT COUNT(*)::int AS n FROM company_users WHERE company_id=? AND role='owner'", two.id)).n >= 1);
    await db.run("UPDATE company_users SET role='owner' WHERE company_id=?", two.id);
  }
});

test('the stored password of a mail server is not used for another server', opts, async () => {
  const { openText } = require('../../src/secretBox');
  const stored = async () => openText((await db.get('SELECT smtp_pass FROM companies WHERE id=?', company.id)).smtp_pass);
  const save = (body) => owner.put('/api/email/settings', body);
  assert.equal((await save({ smtp_host: 'smtp.example.org', smtp_user: 'post', smtp_pass: 'erstes-wort' })).status, 200);
  assert.equal((await save({ smtp_host: 'SMTP.example.org ', smtp_port: 465, smtp_pass: '' })).status, 200, 'same server');
  assert.equal(await stored(), 'erstes-wort');
  assert.equal((await save({ smtp_host: 'other.example.org', smtp_pass: '' })).status, 400);
  assert.equal((await save({ smtp_host: 'other.example.org' })).status, 400);
  assert.equal((await owner.get('/api/email/settings')).data.data.smtp_host.trim().toLowerCase(), 'smtp.example.org');
  assert.equal((await save({ smtp_host: 'other.example.org', smtp_pass: 'zweites-wort' })).status, 200);
  assert.equal(await stored(), 'zweites-wort');
  // Without a server there is no password either, so that the way round over an empty field is closed
  assert.equal((await save({ smtp_host: '' })).status, 200);
  assert.equal(await stored(), '');
  assert.equal((await save({ smtp_host: 'third.example.org' })).status, 200);

  const inbox = (body) => owner.put('/api/einvoice-inbox', body);
  const inboxPassword = async () => openText((await db.get('SELECT password FROM einvoice_inboxes WHERE company_id=?', company.id)).password);
  assert.equal((await inbox({ host: 'imap.example.org', username: 'post', password: 'postfach-wort' })).status, 200);
  assert.equal((await inbox({ host: 'imap.example.org', folder: 'Rechnungen', password: '' })).status, 200);
  assert.equal(await inboxPassword(), 'postfach-wort');
  assert.equal((await inbox({ host: 'other.example.org', password: '' })).status, 400);
  assert.equal((await inbox({ host: '' })).status, 200);
  assert.equal(await inboxPassword(), '');
});
