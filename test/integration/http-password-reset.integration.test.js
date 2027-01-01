'use strict';

/**
 * E2E: "forgot password" and invitations via the mail server of the instance (BELEGBAUM_SMTP_HOST). A small
 * SMTP receiver in the test accepts the system mails.
 * - A request answers the same for known and unknown addresses, mail only to known ones, limited per address.
 * - Link wrong, expired, used up or replaced by a newer one → 400; password rules as at registration.
 * - After that all sessions end (browser and app), the account gets a notice, 2FA stays in place.
 * - Offline mode (BELEGBAUM_OFFLINE=1) blocks neither the reset nor invitations by system mail.
 * - Without BELEGBAUM_SMTP_HOST the function is off (404, `/api/instance` reports `password_reset: false`).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD, holdClock } = require('../helpers/httpApp');
const { smtpServer, waitFor } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const NEW = 'Neues-Kennwort-2026!';

let app;
let smtp;
let db;
let totp;

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer();
  app = await startApp({
    BELEGBAUM_SMTP_HOST: '127.0.0.1',
    BELEGBAUM_SMTP_PORT: String(smtp.port),
    BELEGBAUM_SMTP_FROM: 'belegbaum@example.org',
    BELEGBAUM_PUBLIC_URL: 'https://beta.example.org',
    // Failed attempts (wrong links) should not lock the tests out of each other
    BELEGBAUM_LOGIN_MAX_ATTEMPTS: '50',
  });
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  totp = require('../../src/totp');
});

test.after(async () => {
  if (app) await app.close();
  if (smtp) smtp.server.close();
  for (const k of ['BELEGBAUM_SMTP_HOST', 'BELEGBAUM_SMTP_PORT', 'BELEGBAUM_SMTP_FROM', 'BELEGBAUM_PUBLIC_URL', 'BELEGBAUM_OFFLINE', 'BELEGBAUM_LOGIN_MAX_ATTEMPTS']) {
    delete process.env[k];
  }
});

const mailsTo = (addr) => smtp.mails.filter((m) => m.to.includes(addr));
const tokenFrom = (mail) => /#\/password-reset\/([\w-]+)/.exec(mail.text)[1];

/** Request a link and wait for the mail; returns the token. */
async function resetToken(addr) {
  const before = mailsTo(addr).length;
  const res = await app.client().post('/api/auth/password/forgot', { email: addr });
  assert.equal(res.status, 200);
  assert.ok(await waitFor(() => mailsTo(addr).length > before), `reset mail to ${addr} arrives`);
  return tokenFrom(mailsTo(addr).at(-1));
}

test('requesting: same response for known and unknown addresses, mail only to the account', opts, async () => {
  await seedUser({ email: 'vergessen@test.de', companyName: 'Vergessen GmbH' });
  const info = await app.client().get('/api/instance');
  assert.equal(info.data.password_reset, true);

  const known = await app.client().post('/api/auth/password/forgot', { email: '  Vergessen@Test.de ' });
  const unknown = await app.client().post('/api/auth/password/forgot', { email: 'niemand@test.de' });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(known.data, unknown.data, 'no account enumeration');
  assert.ok(await waitFor(() => mailsTo('vergessen@test.de').length === 1));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mailsTo('niemand@test.de').length, 0);

  const mail = mailsTo('vergessen@test.de')[0];
  assert.match(mail.text, /https:\/\/beta\.example\.org\/#\/password-reset\/[\w-]{40,}/);
  assert.match(mail.text, /60 Minuten/);
  const row = await db.get("SELECT token_hash, expires_at FROM user_tokens WHERE purpose='reset' ORDER BY id DESC LIMIT 1");
  assert.notEqual(row.token_hash, tokenFrom(mail), 'token stored only as a hash');

  assert.equal((await app.client().post('/api/auth/password/forgot', { email: 'kein-at' })).status, 400);
});

test('setting: password rules, link once, all sessions end, log entry and notice mail', opts, async () => {
  const { company } = await seedUser({ email: 'reset@test.de', companyName: 'Reset GmbH' });
  const browser = app.client();
  await browser.login('reset@test.de');
  const appLogin = await app.client().post('/api/auth/app/login', { email: 'reset@test.de', password: PASSWORD, device_name: 'Telefon' });
  assert.equal(appLogin.status, 200);

  const token = await resetToken('reset@test.de');
  const c = app.client();
  assert.equal((await c.post('/api/auth/password/reset', { token: 'x'.repeat(43), password: NEW })).status, 400, 'wrong link');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'kurz' })).status, 400, 'too short');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'aaaaaaaaaa' })).status, 400, 'too weak');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'reset@test.de' })).status, 400, 'email address as the password');
  assert.equal((await browser.get('/api/auth/me')).status, 200, 'rejected attempts change nothing');

  const ok = await c.post('/api/auth/password/reset', { token, password: NEW });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data, { ok: true });
  assert.equal(c.cookies.size, 0, 'no new session');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'Noch-ein-Kennwort-77' })).status, 400, 'link only once');

  assert.equal((await browser.get('/api/auth/me')).status, 401, 'browser session ended');
  const refresh = await app.client().post('/api/auth/app/refresh', { refresh_token: appLogin.data.refresh_token });
  assert.notEqual(refresh.status, 200, 'app session ended');
  assert.equal((await app.client().post('/api/auth/login', { email: 'reset@test.de', password: PASSWORD })).status, 401, 'old password invalid');
  await app.client().login('reset@test.de', NEW);

  const log = await db.get("SELECT message FROM activity_log WHERE action='password_reset' AND company_id=? ORDER BY id DESC LIMIT 1", company.id);
  assert.match(log.message, /reset@test\.de/);
  assert.ok(await waitFor(() => mailsTo('reset@test.de').some((m) => /über „Passwort vergessen“ neu gesetzt/.test(m.text))), 'notice mail');
});

test('link expired or replaced by a newer one → 400', opts, async () => {
  await seedUser({ email: 'ablauf@test.de', companyName: 'Ablauf GmbH' });
  const alt = await resetToken('ablauf@test.de');
  const fresh = await resetToken('ablauf@test.de');
  assert.equal((await app.client().post('/api/auth/password/reset', { token: alt, password: NEW })).status, 400, 'the older link is no longer valid');
  await db.run("UPDATE user_tokens SET expires_at = now() - interval '1 minute' WHERE purpose='reset' AND used_at IS NULL");
  assert.equal((await app.client().post('/api/auth/password/reset', { token: fresh, password: NEW })).status, 400, 'expired');
  await app.client().login('ablauf@test.de');
});

test('at most three mails per address and hour – the response stays the same', opts, async () => {
  await seedUser({ email: 'flut@test.de', companyName: 'Flut GmbH' });
  for (let i = 0; i < 5; i++) {
    const res = await app.client().post('/api/auth/password/forgot', { email: 'flut@test.de' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { ok: true });
  }
  await waitFor(() => mailsTo('flut@test.de').length >= 3);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(mailsTo('flut@test.de').length, 3);
});

test('two-factor sign-in remains after the reset', opts, async (t) => {
  holdClock(t);
  await seedUser({ email: 'zweifaktor@test.de', companyName: 'Zwei GmbH' });
  const c = app.client();
  await c.login('zweifaktor@test.de');
  const { secret } = (await c.post('/api/2fa/setup')).data.data;
  assert.equal((await c.post('/api/2fa/enable', { password: PASSWORD, token: totp.totp(secret, Date.now() - 30000) })).status, 200);

  const token = await resetToken('zweifaktor@test.de');
  assert.equal((await app.client().post('/api/auth/password/reset', { token, password: NEW })).status, 200);
  const without = await app.client().post('/api/auth/login', { email: 'zweifaktor@test.de', password: NEW });
  assert.equal(without.status, 401);
  assert.equal(without.data.totp_required, true);
  const withIt = await app.client().post('/api/auth/login', { email: 'zweifaktor@test.de', password: NEW, totp: totp.totp(secret, Date.now()) });
  assert.equal(withIt.status, 200);
});

test('offline mode: reset and invitations go out as a system mail', opts, async () => {
  const { company } = await seedUser({ email: 'offline@test.de', companyName: 'Offline GmbH' });
  await seedUser({ email: 'kollegin@test.de', companyName: 'Kollegin GmbH' });
  const owner = app.client();
  await owner.login('offline@test.de');
  // The company's mail sending is set up, but blocked in offline mode
  await db.run("UPDATE companies SET smtp_host='smtp.example.org' WHERE id=?", company.id);
  process.env.BELEGBAUM_OFFLINE = '1';
  try {
    assert.equal((await app.client().get('/api/instance')).data.offline, true);
    const token = await resetToken('offline@test.de');
    assert.equal((await app.client().post('/api/auth/password/reset', { token, password: NEW })).status, 200);
    await owner.login('offline@test.de', NEW);

    // Existing account: invitation by system mail, the inviting person still sees the link
    const existing = await owner.post('/api/companies/users', { email: 'kollegin@test.de', role: 'member' });
    assert.equal(existing.status, 202);
    assert.equal(existing.data.data.mailed, true);
    assert.ok(existing.data.data.link.includes('/#/invite/'));
    // New address: invitation by system mail, link only in the mailbox (mail confirmation active)
    const fresh = await owner.post('/api/companies/users', { email: 'neuling@test.de', role: 'member' });
    assert.equal(fresh.status, 202);
    assert.equal(fresh.data.data.mailed, true);
    assert.equal(fresh.data.data.link_withheld, true);
    assert.ok(await waitFor(() => mailsTo('kollegin@test.de').length === 1 && mailsTo('neuling@test.de').length === 1));
    assert.match(mailsTo('neuling@test.de')[0].text, /#\/invite\/[\w-]+/);
    const log = await db.get("SELECT status FROM email_log WHERE company_id=? ORDER BY id DESC LIMIT 1", company.id);
    assert.equal(log.status, 'failed', 'sending mail for the company stayed blocked');
  } finally {
    delete process.env.BELEGBAUM_OFFLINE;
  }
});

test('an invitation without the company\'s mail sending goes to an existing account as a system mail', opts, async () => {
  await seedUser({ email: 'ohne-smtp@test.de', companyName: 'Ohne SMTP GmbH' });
  await seedUser({ email: 'gast@test.de', companyName: 'Gast GmbH' });
  const owner = app.client();
  await owner.login('ohne-smtp@test.de');
  const res = await owner.post('/api/companies/users', { email: 'gast@test.de', role: 'viewer' });
  assert.equal(res.status, 202);
  assert.equal(res.data.data.mailed, true);
  assert.ok(await waitFor(() => mailsTo('gast@test.de').length === 1));
});

test('without BELEGBAUM_SMTP_HOST "forgot password" is off, invitations do not go out as a system mail', opts, async () => {
  await seedUser({ email: 'aus@test.de', companyName: 'Aus GmbH' });
  const host = process.env.BELEGBAUM_SMTP_HOST;
  delete process.env.BELEGBAUM_SMTP_HOST;
  try {
    assert.equal((await app.client().get('/api/instance')).data.password_reset, false);
    const forgot = await app.client().post('/api/auth/password/forgot', { email: 'aus@test.de' });
    assert.equal(forgot.status, 404);
    assert.equal(forgot.data.password_reset, false);
    assert.match(forgot.data.error, /nicht eingerichtet/);
    const reset = await app.client().post('/api/auth/password/reset', { token: 'x'.repeat(43), password: NEW });
    assert.equal(reset.status, 404);

    const owner = app.client();
    await owner.login('aus@test.de');
    const inv = await owner.post('/api/companies/users', { email: 'reset@test.de', role: 'member' });
    assert.equal(inv.status, 202);
    assert.equal(inv.data.data.mailed, false, 'no system mail server → not delivered, link for the inviting person');
    assert.ok(inv.data.data.link);
  } finally {
    process.env.BELEGBAUM_SMTP_HOST = host;
  }
});
