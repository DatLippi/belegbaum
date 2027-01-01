'use strict';

/**
 * E2E: account security –
 * instance admin cannot be reached via email variants, email change only with the password,
 * 2FA cannot be switched off without a code, account actions never via API token, session revocation,
 * brute-force brake, minimum password length and one-time TOTP codes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, inviteMember, ADMIN_EMAIL, PASSWORD, holdClock } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

/** Second admin address, not registered yet (for the block on team creation and the start warning). */
const UNREGISTERED_ADMIN = 'chef@test.de';

let app;
let db;
let totp;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_ADMIN_EMAILS: `${ADMIN_EMAIL},${UNREGISTERED_ADMIN}` });
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  totp = require('../../src/totp');
  await seedUser({ email: ADMIN_EMAIL, companyName: 'Admin GmbH' });
});

test.after(async () => {
  if (app) await app.close();
});

async function loggedIn(email) {
  const c = app.client();
  await c.login(email);
  return c;
}

/** TOTP code of a time step relative to now (−1, 0, +1 lie within the tolerance window). */
const codeAt = (secret, steps = 0) => totp.totp(secret, Date.now() + steps * 30000);

/** Set up and enable 2FA for the session `c`; returns the secret and the code used. */
async function enable2fa(c, steps = 0) {
  const { secret } = (await c.post('/api/2fa/setup')).data.data;
  const code = codeAt(secret, steps);
  assert.equal((await c.post('/api/2fa/enable', { password: 'geheim123', token: code })).status, 200);
  return { secret, code };
}

test('1.6: no instance admin through a variant of the email address (nor from old data)', opts, async () => {
  await seedUser({ email: 'angreifer@test.de', companyName: 'Angreifer GmbH' });
  await seedUser({ email: 'kollege@test.de', companyName: 'Kollegen GmbH' });
  const c = await loggedIn('angreifer@test.de');

  // The admin address (also in a different spelling) is reserved
  const admin = await c.put('/api/settings/profile', { email: 'ADMIN@test.de', current_password: PASSWORD });
  assert.equal(admin.status, 403);
  // Variants of existing addresses count as taken
  assert.equal((await c.put('/api/settings/profile', { email: 'KOLLEGE@test.de', current_password: PASSWORD })).status, 400);
  assert.equal((await c.get('/api/auth/me')).data.user.email, 'angreifer@test.de');

  // Older data: variant of an admin address that could be stored before the fix (here the address not registered
  // yet – the index now prevents a variant next to an existing address).
  await db.run("UPDATE users SET email='CHEF@test.de' WHERE email='angreifer@test.de'");
  try {
    assert.equal((await c.get('/api/auth/me')).data.user.instance_admin, false);
    assert.equal((await c.get('/api/backups')).status, 403);
    assert.equal((await c.get('/api/monitoring/status')).status, 403);
    const { startupWarnings } = require('../../src/securityChecks');
    assert.ok((await startupWarnings()).some((w) => w.includes('CHEF@test.de')), 'the start warning names the account');
  } finally {
    await db.run("UPDATE users SET email='angreifer@test.de' WHERE email='CHEF@test.de'");
  }
  await assert.rejects(
    db.run("UPDATE users SET email='ADMIN@test.de' WHERE email='angreifer@test.de'"),
    /duplicate key|unique/i,
    'the index prevents spelling variants of existing addresses'
  );

  // The real admin stays admin
  const realAdmin = await loggedIn(ADMIN_EMAIL);
  assert.equal((await realAdmin.get('/api/auth/me')).data.user.instance_admin, true);
});

test('1.6: change of the email address only with the current password, normalised, ends other sessions', opts, async () => {
  await seedUser({ email: 'wechsel@test.de', companyName: 'Wechsel GmbH' });
  const c = await loggedIn('wechsel@test.de');
  const other = await loggedIn('wechsel@test.de');

  assert.equal((await c.put('/api/settings/profile', { email: 'neu-wechsel@test.de' })).status, 400, 'without a password');
  assert.equal((await c.put('/api/settings/profile', { email: 'neu-wechsel@test.de', current_password: 'falsch' })).status, 400);
  assert.equal((await c.put('/api/settings/profile', { email: 'kein-at-zeichen', current_password: PASSWORD })).status, 400);
  // Changing only the name needs no password; an unchanged email does not count as a change
  assert.equal((await c.put('/api/settings/profile', { name: 'Neuer Name', email: 'wechsel@test.de' })).status, 200);

  const changed = await c.put('/api/settings/profile', { email: '  Neu-Wechsel@Test.de ', current_password: PASSWORD });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.data.email, 'neu-wechsel@test.de');
  assert.equal((await c.get('/api/auth/me')).data.user.email, 'neu-wechsel@test.de', 'the own session keeps running');
  assert.equal((await other.get('/api/auth/me')).status, 401, 'the other session has ended');
  assert.equal((await app.client().post('/api/auth/login', { email: 'neu-wechsel@test.de', password: PASSWORD })).status, 200);

  const log = await db.get("SELECT message FROM activity_log WHERE action='email_changed' ORDER BY id DESC LIMIT 1");
  assert.match(log.message, /wechsel@test\.de auf neu-wechsel@test\.de/);
});

test('1.6: team creation and registration – admin addresses, duplicates, registration that can be switched off', opts, async () => {
  const { user } = await seedUser({ email: 'teamchef@test.de', companyName: 'Team GmbH' });
  const owner = await loggedIn('teamchef@test.de');

  // New account with an admin address (not registered yet) only by registration, not via the team
  const reserved = await owner.post('/api/companies/users', { email: 'Chef@Test.de', password: PASSWORD });
  assert.equal(reserved.status, 403);
  assert.equal(await db.get('SELECT id FROM users WHERE lower(email)=?', UNREGISTERED_ADMIN), undefined);
  // An existing account (in a different spelling) is found instead of duplicated – and only invited
  await seedUser({ email: 'mitglied@test.de', companyName: 'Mitglied GmbH' });
  const added = await owner.post('/api/companies/users', { email: 'MITGLIED@test.de', role: 'member' });
  assert.equal(added.status, 202);
  assert.equal(added.data.data.invited, true);
  assert.equal(added.data.data.email, 'mitglied@test.de');
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM users WHERE lower(email)='mitglied@test.de'")).n, 1);

  // Duplicates at registration regardless of the spelling
  assert.equal((await app.client().post('/api/auth/register', { email: 'TEAMCHEF@test.de', password: PASSWORD })).status, 400);
  assert.equal((await app.client().post('/api/auth/register', { email: 'ohne-at', password: PASSWORD })).status, 400);

  // Registration can be switched off
  process.env.BELEGBAUM_REGISTRATION = 'closed';
  try {
    assert.equal((await app.client().post('/api/auth/register', { email: 'zu@test.de', password: PASSWORD })).status, 403);
  } finally {
    delete process.env.BELEGBAUM_REGISTRATION;
  }
  assert.equal((await app.client().post('/api/auth/register', { email: 'offen@test.de', password: PASSWORD })).status, 200);
  assert.ok(user.id);
});

test('1.6: start warning for admin addresses that are not registered', opts, async () => {
  const { startupWarnings } = require('../../src/securityChecks');
  const warnings = await startupWarnings();
  assert.ok(warnings.some((w) => w.includes(UNREGISTERED_ADMIN)), JSON.stringify(warnings));
  assert.ok(!warnings.some((w) => w.includes(ADMIN_EMAIL)), 'a registered admin causes no warning');
  assert.ok(!warnings.some((w) => w.includes('idx_users_email_lower')), 'the index has been created');
  process.env.BELEGBAUM_REGISTRATION = 'closed';
  try {
    assert.ok(!(await startupWarnings()).some((w) => w.includes(UNREGISTERED_ADMIN)), 'no risk with closed registration');
  } finally {
    delete process.env.BELEGBAUM_REGISTRATION;
  }
});

test('1.9: 2FA cannot be switched off through /2fa/setup without a code', opts, async (t) => {
  holdClock(t);
  await seedUser({ email: 'tfa-setup@test.de', companyName: 'TFA GmbH' });
  const c = await loggedIn('tfa-setup@test.de');
  // Codes in ascending time steps (−1, 0, +1): each is valid only once
  const { secret, code: enableCode } = await enable2fa(c, -1);

  assert.equal((await c.post('/api/2fa/setup')).status, 400, 'without a code');
  assert.equal((await c.post('/api/2fa/setup', { token: '000000' })).status, 400, 'wrong code');
  assert.equal((await c.post('/api/2fa/setup', { token: enableCode })).status, 400, 'code already used');
  assert.equal((await c.get('/api/2fa/status')).data.enabled, true, '2FA stays active');

  const other = app.client();
  assert.equal((await other.post('/api/auth/login', { email: 'tfa-setup@test.de', password: PASSWORD, totp: codeAt(secret, 0) })).status, 200);
  // With a valid code: new setup allowed (2FA off for now), other sessions end, the event is logged
  const reset = await c.post('/api/2fa/setup', { token: codeAt(secret, 1) });
  assert.equal(reset.status, 200);
  assert.ok(reset.data.data.secret);
  assert.equal((await c.get('/api/2fa/status')).data.enabled, false);
  assert.equal((await other.get('/api/auth/me')).status, 401, 'the other session has ended');
  const logged = await db.get("SELECT message FROM activity_log WHERE action='2fa_disabled' ORDER BY id DESC LIMIT 1");
  assert.ok(logged, 'switching off is logged');
});

test('1.9: account actions never by API token', opts, async () => {
  await seedUser({ email: 'token-konto@test.de', companyName: 'Token GmbH' });
  const c = await loggedIn('token-konto@test.de');
  const token = (await c.post('/api/api-tokens', { password: 'geheim123',  name: 'Integration' })).data.data.token;
  const api = app.client();
  api.headers.Authorization = `Bearer ${token}`;

  assert.equal((await api.get('/api/api-tokens')).status, 200, 'reading stays allowed');
  assert.equal((await api.post('/api/api-tokens', { password: 'geheim123',  name: 'Zweitzugang' })).status, 403);
  assert.equal((await api.post('/api/2fa/setup')).status, 403);
  assert.equal((await api.get('/api/2fa/status')).status, 403);
  assert.equal((await api.put('/api/settings/profile', { name: 'Per Token' })).status, 403);
  assert.equal((await api.put('/api/settings/password', { current: PASSWORD, next: 'neues-passwort' })).status, 403);
  assert.equal((await api.post('/api/auth/logout-all')).status, 403);
  assert.equal((await api.get('/api/clients')).status, 200, 'business data still by token');
});

test('2.1: revoking sessions – sign out everywhere, change of password, old sessions without tv', opts, async () => {
  const { user } = await seedUser({ email: 'sitzung@test.de', companyName: 'Sitzung GmbH' });
  const a = await loggedIn('sitzung@test.de');
  const b = await loggedIn('sitzung@test.de');
  const bearer = app.client();
  bearer.headers.Authorization = `Bearer ${(await app.client().login('sitzung@test.de')).data.token}`;
  assert.equal((await bearer.get('/api/auth/me')).status, 200);
  assert.equal((await a.get('/api/auth/me')).data.user.token_version, undefined, 'the token version is not delivered');

  // Password change: the own session stays, all others (also bearer JWT) end
  assert.equal((await a.put('/api/settings/password', { current: PASSWORD, next: 'kurz' })).status, 400);
  assert.equal((await a.put('/api/settings/password', { current: PASSWORD, next: 'ganz-neues-pw' })).status, 200);
  assert.equal((await a.get('/api/auth/me')).status, 200);
  assert.equal((await b.get('/api/auth/me')).status, 401);
  assert.equal((await bearer.get('/api/auth/me')).status, 401);

  // Signing out everywhere also ends the own session
  const d = app.client();
  await d.login('sitzung@test.de', 'ganz-neues-pw');
  assert.equal((await a.post('/api/auth/logout-all')).status, 200);
  assert.equal((await a.get('/api/auth/me')).status, 401);
  assert.equal((await d.get('/api/auth/me')).status, 401);

  // Tokens from before the update (without `tv`) are valid as long as the version is 0
  const jwt = require('jsonwebtoken');
  const { JWT_SECRET } = require('../../src/auth');
  const { user: fresh } = await seedUser({ email: 'altbestand@test.de', companyName: 'Alt GmbH' });
  const legacy = app.client();
  legacy.headers.Authorization = `Bearer ${jwt.sign({ uid: fresh.id, email: fresh.email }, JWT_SECRET, { expiresIn: '1h' })}`;
  assert.equal((await legacy.get('/api/auth/me')).status, 200);
  assert.ok(user.id);
});

test('2.10: failed attempts when changing the password are slowed down', opts, async () => {
  await seedUser({ email: 'brute@test.de', companyName: 'Brute GmbH' });
  const c = await loggedIn('brute@test.de');
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await c.put('/api/settings/password', { current: `falsch-${i}`, next: 'egal-egal-1' })).status, 400);
  }
  const locked = await c.put('/api/settings/password', { current: PASSWORD, next: 'egal-egal-1' });
  assert.equal(locked.status, 429, 'the correct password is rejected too during the lock');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
});

test('3.2: minimum password length of 8 for registration, team and portal', opts, async () => {
  assert.equal((await app.client().post('/api/auth/register', { email: 'sieben@test.de', password: '1234567' })).status, 400);
  assert.equal((await app.client().post('/api/auth/register', { email: 'acht@test.de', password: 'acht-zei' })).status, 200);
  await seedUser({ email: 'laenge@test.de', companyName: 'Länge GmbH' });
  const owner = await loggedIn('laenge@test.de');
  const short = await inviteMember(app, owner, { email: 'kurz-pw@test.de', password: '1234567' });
  assert.equal(short.joined.status, 400, 'account through the invitation: minimum length');
  const client = (await owner.post('/api/clients', { name: 'Portal-Kunde', email: 'portal@kunde.de' })).data.data;
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: '1234567' })).status, 400);
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: 'acht-zei' })).status, 200);
});

test('3.2: common passwords and the own email address are refused everywhere', opts, async () => {
  const reg = await app.client().post('/api/auth/register', { email: 'verbreitet@test.de', password: 'Passwort123' });
  assert.equal(reg.status, 400);
  assert.match(reg.data.error, /verbreitet/);
  assert.equal((await app.client().post('/api/auth/register', { email: 'verbreitet@test.de', password: 'verbreitet' })).status, 400, 'name part of the email address');
  assert.equal((await app.client().post('/api/auth/register', { email: 'verbreitet@test.de', password: 'zzzzzzzz' })).status, 400, 'one character repeated');
  await seedUser({ email: 'pw-regeln@test.de', companyName: 'Regeln GmbH' });
  const owner = await loggedIn('pw-regeln@test.de');
  assert.equal((await owner.put('/api/settings/password', { current: PASSWORD, next: '12345678' })).status, 400);
  assert.equal((await inviteMember(app, owner, { email: 'neu-team@test.de', password: 'qwertz123' })).joined.status, 400);
  const client = (await owner.post('/api/clients', { name: 'Regel-Kunde', email: 'regel@kunde.de' })).data.data;
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: 'password1' })).status, 400);
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: 'regel@kunde.de' })).status, 400);
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: 'Kunde-2026!' })).status, 200);
  const portal = app.client();
  assert.equal((await portal.post('/api/portal/login', { email: 'regel@kunde.de', password: 'Kunde-2026!' })).status, 200);
  assert.equal((await portal.post('/api/portal/password', { current: 'Kunde-2026!', new: 'iloveyou' })).status, 400);
});

test('3.9: a TOTP code counts only once – also with simultaneous sign-ins', opts, async (t) => {
  holdClock(t);
  await seedUser({ email: 'replay@test.de', companyName: 'Replay GmbH' });
  const c = await loggedIn('replay@test.de');
  const { secret } = await enable2fa(c, -1);
  const code = codeAt(secret, 0);
  const attempts = await Promise.all(
    [1, 2, 3].map(() => app.client().post('/api/auth/login', { email: 'replay@test.de', password: PASSWORD, totp: code }))
  );
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 401, 401]);
  // Disabling with a code already used fails, with the next one it works
  assert.equal((await c.post('/api/2fa/disable', { token: code })).status, 400);
  assert.equal((await c.post('/api/2fa/disable', { token: codeAt(secret, 1) })).status, 200);
});
