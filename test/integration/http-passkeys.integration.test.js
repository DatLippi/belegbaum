'use strict';

/**
 * E2E: passkeys (ADR-0016) – adding only with password and 2FA code, signing in without either, single-use challenges, locks,
 * end of the sessions, tenants and the way back for the operator.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, seedUser, PASSWORD, holdClock } = require('../helpers/httpApp');
const { Authenticator } = require('../helpers/authenticator');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const ORIGIN = 'https://belegbaum.example.org';

let app;
const db = () => require('../helpers/testDb').db;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_PUBLIC_URL: ORIGIN });
  await require('../helpers/testDb').reset();
});

test.after(async () => {
  if (app) await app.close();
});

test.beforeEach(async () => {
  if (!enabled) return;
  const { throttle } = require('../../src/security');
  await throttle.flush();
  throttle.state.clear();
  await db().run('DELETE FROM login_throttle');
});

/** Account with a session and a passkey. */
async function withPasskey(email, authenticatorOpts = {}) {
  const { user } = /** @type {any} */ (await seedUser({ email }));
  const c = app.client();
  await c.login(email);
  const device = new Authenticator(ORIGIN, authenticatorOpts);
  const o = await c.post('/api/passkeys/options', { password: PASSWORD });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  const res = await c.post('/api/passkeys', { ...device.create(o.data.data), name: 'Laptop' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return { user, c, device, id: res.data.data.id };
}

async function signIn(device, over = {}, c = app.client()) {
  const o = await c.post('/api/auth/passkey/options');
  assert.equal(o.status, 200, JSON.stringify(o.data));
  const res = await c.post('/api/auth/passkey/login', device.get(o.data.data, over));
  return { c, res, options: o.data.data };
}

test('add a passkey and sign in with it; the sign-in page learns of it only then', opts, async () => {
  assert.equal((await app.client().get('/api/instance')).data.passkey_origin, '');
  const { c, device, user } = await withPasskey('pk1@test.de');
  assert.equal((await app.client().get('/api/instance')).data.passkey_origin, ORIGIN);

  const before = await c.get('/api/passkeys');
  assert.equal(before.data.origin, ORIGIN);
  assert.equal(before.data.data.length, 1);
  assert.equal(before.data.data[0].name, 'Laptop');
  assert.equal(before.data.data[0].usable, true);
  assert.equal(before.data.data[0].last_used_at, null);
  assert.ok(!('public_key' in before.data.data[0]) && !('credential_id' in before.data.data[0]));

  const { c: fresh, res } = await signIn(device);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.user.email, 'pk1@test.de');
  assert.ok(!('token' in res.data), 'the session is only in the cookie');
  assert.equal((await fresh.get('/api/auth/me')).data.user.id, user.id);
  assert.ok((await c.get('/api/passkeys')).data.data[0].last_used_at);
  // The password stays
  await app.client().login('pk1@test.de');
});

test('the sign-in options name no accounts or passkeys', opts, async () => {
  const o = (await app.client().post('/api/auth/passkey/options')).data.data;
  assert.deepEqual(o.allowCredentials, []);
  assert.equal(o.userVerification, 'required');
  assert.equal(o.rpId, 'belegbaum.example.org');
});

test('adding needs the password and the 2FA code; wrong entries lock', opts, async (t) => {
  holdClock(t);
  const { user } = /** @type {any} */ (await seedUser({ email: 'pk2@test.de' }));
  const c = app.client();
  await c.login('pk2@test.de');
  assert.equal((await c.post('/api/passkeys/options', {})).status, 400);

  const totp = require('../../src/totp');
  const { sealText } = require('../../src/secretBox');
  const secret = totp.generateSecret();
  await db().run('UPDATE users SET totp_enabled=true, totp_secret=? WHERE id=?', sealText(secret), user.id);
  const noCode = await c.post('/api/passkeys/options', { password: PASSWORD });
  assert.equal(noCode.status, 400);
  assert.equal(noCode.data.totp_required, true);
  const o = await c.post('/api/passkeys/options', { password: PASSWORD, totp: totp.totp(secret) });
  assert.equal(o.status, 200, JSON.stringify(o.data));

  // The passkey replaces both factors when signing in
  const device = new Authenticator(ORIGIN);
  assert.equal((await c.post('/api/passkeys', device.create(o.data.data))).status, 201);
  assert.equal((await signIn(device)).res.status, 200);

  for (let i = 0; i < 5; i++) await c.post('/api/passkeys/options', { password: 'falsch' });
  assert.equal((await c.post('/api/passkeys/options', { password: PASSWORD })).status, 429);
});

test('without a challenge of the own account nothing can be added', opts, async () => {
  const a = await withPasskey('pk3a@test.de');
  await seedUser({ email: 'pk3b@test.de' });
  const b = app.client();
  await b.login('pk3b@test.de');
  const device = new Authenticator(ORIGIN);

  const foreign = (await a.c.post('/api/passkeys/options', { password: PASSWORD })).data.data;
  assert.equal((await b.post('/api/passkeys', device.create(foreign))).status, 400, 'challenge of another account');
  const login = (await b.post('/api/auth/passkey/options')).data.data;
  assert.equal((await b.post('/api/passkeys', device.create({ ...foreign, challenge: login.challenge }))).status, 400, 'challenge of a sign-in');

  const own = (await b.post('/api/passkeys/options', { password: PASSWORD })).data.data;
  assert.equal((await b.post('/api/passkeys', device.create(own, { client: { origin: 'https://evil.example' } }))).status, 400);
  assert.equal((await b.post('/api/passkeys', device.create(own))).status, 201);
  assert.equal((await b.post('/api/passkeys', new Authenticator(ORIGIN).create(own))).status, 400, 'challenge used up');

  // A passkey that already belongs to another account is not taken over
  const again = (await b.post('/api/passkeys/options', { password: PASSWORD })).data.data;
  assert.equal((await b.post('/api/passkeys', a.device.create(again))).status, 409);
});

test('forged, repeated and expired sign-ins are rejected', opts, async () => {
  const { device } = await withPasskey('pk4@test.de');
  const forged = {
    'foreign page': { client: { origin: 'https://evil.example' } },
    'device not unlocked': { flags: 0x01 },
    'wrong key': { key: new Authenticator(ORIGIN).privateKey },
    'other account': { body: { userHandle: 'AAAA' } },
  };
  for (const [name, over] of Object.entries(forged)) assert.equal((await signIn(device, over)).res.status, 401, name);

  const { options, res } = await signIn(device);
  assert.equal(res.status, 200);
  assert.equal((await app.client().post('/api/auth/passkey/login', device.get(options))).status, 401, 'challenge used twice');

  const c = app.client();
  const late = (await c.post('/api/auth/passkey/options')).data.data;
  await db().run("UPDATE passkey_challenges SET expires_at = now() - interval '1 second'");
  assert.equal((await c.post('/api/auth/passkey/login', device.get(late))).status, 401);

  const parallel = (await c.post('/api/auth/passkey/options')).data.data;
  const answer = device.get(parallel);
  const both = await Promise.all([app.client().post('/api/auth/passkey/login', answer), app.client().post('/api/auth/passkey/login', answer)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 401]);
});

test('a counter that does not rise reveals a copied key', opts, async () => {
  const { device } = await withPasskey('pk5@test.de', { counter: true });
  assert.equal((await signIn(device)).res.status, 200);
  device.count = 0;
  assert.equal((await signIn(device)).res.status, 401);
  device.count = 10;
  assert.equal((await signIn(device)).res.status, 200);
});

test('failed attempts lock only this passkey, not others and not the password', opts, async () => {
  const { device } = await withPasskey('pk6@test.de');
  const stranger = new Authenticator(ORIGIN);
  for (let i = 0; i < 5; i++) assert.equal((await signIn(stranger)).res.status, 401);
  assert.equal((await signIn(stranger)).res.status, 429);
  assert.equal((await signIn(device)).res.status, 200, 'other passkeys behind the same address keep working');
  await app.client().login('pk6@test.de');
});

test('adding and removing end the other sessions, the own one stays; a removed passkey no longer works', opts, async () => {
  const { c, device, id, user } = await withPasskey('pk7@test.de');
  const other = (await signIn(device)).c;
  assert.equal((await other.get('/api/auth/me')).status, 200);
  const o = (await c.post('/api/passkeys/options', { password: PASSWORD })).data.data;
  assert.equal(o.excludeCredentials.length, 1);
  assert.equal(o.user.id, device.userHandle, 'one handle per account');
  assert.equal((await c.post('/api/passkeys', { ...new Authenticator(ORIGIN).create(o), name: 'Handy' })).status, 201);
  assert.equal((await other.get('/api/auth/me')).status, 401);

  const second = (await signIn(device)).c;
  assert.equal((await c.del(`/api/passkeys/${id}`)).status, 200);
  assert.equal((await c.get('/api/auth/me')).status, 200);
  assert.equal((await second.get('/api/auth/me')).status, 401);
  assert.equal((await signIn(device)).res.status, 401);

  const actions = (await db().all("SELECT action FROM activity_log WHERE user_id=? AND action LIKE 'passkey_%' ORDER BY id", user.id)).map((r) => r.action);
  assert.deepEqual(actions, ['passkey_added', 'passkey_added', 'passkey_removed']);
  const chain = (await c.get('/api/audit/verify?deep=1')).data;
  assert.equal((chain.data || chain).ok, true);
});

test('a request to add a passkey does not outlive "sign out everywhere"', opts, async () => {
  await seedUser({ email: 'pk12@test.de' });
  const c = app.client();
  await c.login('pk12@test.de');
  const o = (await c.post('/api/passkeys/options', { password: PASSWORD })).data.data;
  assert.equal((await c.post('/api/auth/logout-all')).status, 200);
  await c.login('pk12@test.de');
  assert.equal((await c.post('/api/passkeys', new Authenticator(ORIGIN).create(o))).status, 400);
});

test('a sign-in during the removal of the passkey gets no session', opts, async () => {
  const { device, id, user } = await withPasskey('pk13@test.de');
  let running;
  await db().tx(async (t) => {
    // What remove() does, held open until the sign-in waits for the account row
    await t.get('SELECT id FROM users WHERE id=? FOR UPDATE', user.id);
    running = signIn(device);
    for (let i = 0; i < 100; i++) {
      const waiting = await db().get("SELECT 1 AS x FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
      if (waiting) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await t.get('DELETE FROM passkeys WHERE id=? RETURNING id', id);
    await t.get('UPDATE users SET token_version=token_version+1 WHERE id=? RETURNING id', user.id);
  });
  assert.equal((await running).res.status, 401);
});

test('passkeys of others and API tokens: no access', opts, async () => {
  const a = await withPasskey('pk8a@test.de');
  const b = await withPasskey('pk8b@test.de');
  assert.equal((await b.c.del(`/api/passkeys/${a.id}`)).status, 404);
  assert.equal((await b.c.del('/api/passkeys/abc')).status, 404);
  assert.equal((await b.c.get('/api/passkeys')).data.data.length, 1);
  assert.equal((await signIn(a.device)).res.status, 200);

  const created = await a.c.post('/api/api-tokens', { name: 'T', password: PASSWORD });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const token = created.data.token || created.data.data.token;
  const bearer = { headers: { authorization: `Bearer ${token}` } };
  assert.equal((await app.client().get('/api/passkeys', bearer)).status, 403);
  assert.equal((await app.client().post('/api/passkeys/options', { password: PASSWORD }, bearer)).status, 403);
  assert.equal((await app.client().del(`/api/passkeys/${a.id}`, bearer)).status, 403);
  assert.equal((await app.client().get('/api/passkeys')).status, 401);
});

test('at most 20 passkeys per account', opts, async () => {
  const { c, user } = await withPasskey('pk9@test.de');
  await db().run(
    `INSERT INTO passkeys (user_id, rp_id, credential_id, user_handle, public_key)
     SELECT ?, 'x', 'filler-' || g, 'h', 'k' FROM generate_series(1, 19) g RETURNING id`,
    user.id
  );
  assert.equal((await c.post('/api/passkeys/options', { password: PASSWORD })).status, 400);
});

test('after a change of address passkeys stay in the list but no longer work; without an address the function is off', opts, async () => {
  const { c, device } = await withPasskey('pk10@test.de');
  try {
    process.env.BELEGBAUM_PUBLIC_URL = 'https://neu.example.org';
    assert.equal((await c.get('/api/passkeys')).data.data[0].usable, false);
    device.origin = 'https://neu.example.org';
    assert.equal((await signIn(device)).res.status, 401);
    process.env.BELEGBAUM_PUBLIC_URL = 'http://belegbaum.example.org';
    assert.equal((await c.get('/api/passkeys')).data.origin, '');
    assert.equal((await c.post('/api/passkeys/options', { password: PASSWORD })).status, 404);
    assert.equal((await app.client().post('/api/auth/passkey/options')).status, 404);
    assert.equal((await app.client().get('/api/instance')).data.passkey_origin, '');
  } finally {
    process.env.BELEGBAUM_PUBLIC_URL = ORIGIN;
  }
});

test('way back: reset-2fa.js --passkeys removes the passkeys and ends the sessions', opts, async () => {
  const { c, device } = await withPasskey('pk11@test.de');
  const out = execFileSync(process.execPath, [path.join(__dirname, '../../scripts/reset-2fa.js'), 'pk11@test.de', '--passkeys'], { env: process.env, encoding: 'utf8' });
  assert.match(out, /passkeys removed: 1/);
  assert.equal((await c.get('/api/auth/me')).status, 401);
  assert.equal((await signIn(device)).res.status, 401);
  await app.client().login('pk11@test.de');
});
