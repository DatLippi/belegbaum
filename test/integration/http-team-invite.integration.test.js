'use strict';

/**
 * E2E: team invitations – existing accounts are no longer added without their consent
 * but invited; accepting only with the link token and with exactly this account, once, limited in time, revocable.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let company;
const tokenOf = (res) => res.data.data.link.split('/invite/')[1];

async function loggedIn(email) {
  const c = app.client();
  await c.login(email);
  return c;
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'inv-owner@test.de', companyName: 'Einladende GmbH' })).company;
  owner = await loggedIn('inv-owner@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('an existing account is only invited – no membership, no change of the active company', opts, async () => {
  const { company: own } = await seedUser({ email: 'inv-opfer@test.de', companyName: 'Opfer GmbH' });
  const res = await owner.post('/api/companies/users', { email: 'inv-opfer@test.de', role: 'admin' });
  assert.equal(res.status, 202);
  assert.equal(res.data.data.invited, true);
  assert.equal(res.data.data.name, undefined, 'no name of the other account');
  assert.ok(res.data.data.link.includes('/#/invite/'));

  const victim = await loggedIn('inv-opfer@test.de');
  assert.equal((await victim.get('/api/auth/me')).data.company.id, own.id);
  const firms = (await victim.get('/api/companies')).data.data.map((c) => c.id);
  assert.deepEqual(firms, [own.id], 'not a member of the inviting company');
  const members = (await owner.get('/api/companies/users')).data.data.map((u) => u.email);
  assert.ok(!members.includes('inv-opfer@test.de'));
  const pending = (await owner.get('/api/companies/invites')).data.data;
  assert.deepEqual(pending.map((i) => [i.email, i.role]), [['inv-opfer@test.de', 'admin']]);
});

test('accepting only with the token and the matching account, exactly once', opts, async () => {
  await seedUser({ email: 'inv-ziel@test.de', companyName: 'Ziel GmbH' });
  await seedUser({ email: 'inv-fremd@test.de', companyName: 'Fremd GmbH' });
  const token = tokenOf(await owner.post('/api/companies/users', { email: 'inv-ziel@test.de', role: 'member' }));

  const foreign = await loggedIn('inv-fremd@test.de');
  assert.equal((await foreign.post('/api/auth/invite/accept', { token })).status, 403, 'another account');
  assert.equal((await foreign.post('/api/auth/invite/info', { token })).status, 403);

  const target = await loggedIn('inv-ziel@test.de');
  assert.equal((await target.post('/api/auth/invite/accept', { token: 'falsch' })).status, 404);
  const info = await target.post('/api/auth/invite/info', { token });
  assert.equal(info.status, 200);
  assert.equal(info.data.data.company_name, 'Einladende GmbH');

  const acc = await target.post('/api/auth/invite/accept', { token });
  assert.equal(acc.status, 200, JSON.stringify(acc.data));
  assert.equal(acc.data.data.company_id, company.id);
  const row = await db.get(
    'SELECT cu.role FROM company_users cu JOIN users u ON u.id=cu.user_id WHERE cu.company_id=? AND u.email=?',
    company.id,
    'inv-ziel@test.de'
  );
  assert.equal(row.role, 'member');
  assert.equal((await target.post('/api/auth/invite/accept', { token })).status, 404, 'only once');
  assert.equal((await owner.get('/api/companies/invites')).data.data.some((i) => i.email === 'inv-ziel@test.de'), false);
  // Accepting does not switch the active company
  assert.notEqual((await target.get('/api/auth/me')).data.company.id, company.id);
});

test('revoking, a new invitation replaces the old one, expiry; inviting not by API token', opts, async () => {
  await seedUser({ email: 'inv-spaet@test.de', companyName: 'Spät GmbH' });
  const late = await loggedIn('inv-spaet@test.de');

  const first = tokenOf(await owner.post('/api/companies/users', { email: 'inv-spaet@test.de', role: 'viewer' }));
  const second = await owner.post('/api/companies/users', { email: 'inv-spaet@test.de', role: 'viewer' });
  assert.equal((await late.post('/api/auth/invite/accept', { token: first })).status, 404, 'old invitation replaced');

  await owner.del(`/api/companies/invites/${second.data.data.id}`);
  assert.equal((await late.post('/api/auth/invite/accept', { token: tokenOf(second) })).status, 404, 'revoked');

  const third = await owner.post('/api/companies/users', { email: 'inv-spaet@test.de', role: 'viewer' });
  await db.run("UPDATE company_invites SET expires_at = now() - interval '1 minute' WHERE id=?", third.data.data.id);
  assert.equal((await late.post('/api/auth/invite/accept', { token: tokenOf(third) })).status, 410);

  const tok = await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'Team' });
  const api = app.client();
  api.headers.Authorization = `Bearer ${tok.data.data.token}`;
  assert.equal((await api.post('/api/companies/users', { email: 'inv-spaet@test.de', role: 'viewer' })).status, 403);
  const fourth = await owner.post('/api/companies/users', { email: 'inv-spaet@test.de', role: 'viewer' });
  assert.equal((await api.post('/api/auth/invite/accept', { token: tokenOf(fourth) })).status, 403, 'accepting not by token');
});
