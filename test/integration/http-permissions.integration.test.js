'use strict';

/**
 * E2E: role presets, module rights (overrides), filtered search/dashboard, attachments by
 * entity module, limits on granting roles, API token = admin and tenant separation.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, inviteMember } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let admin;
let member;
let accountant;
let viewer;
let ownerB;
let companyA;
let companyB;
let users = {};
let clientA;
let invoiceA;
let attInvoice;
let attClient;

const item = { description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 };

async function login(email) {
  const c = app.client();
  await c.login(email);
  return c;
}

function upload(client, entity, entityId) {
  const form = new FormData();
  form.append('entity', entity);
  if (entityId) form.append('entity_id', String(entityId));
  form.append('file', new Blob(['Beleginhalt']), 'beleg.txt');
  return client.request('POST', '/api/attachments', { form });
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  companyA = (await seedUser({ email: 'perm-owner@test.de', companyName: 'Rechte GmbH' })).company;
  companyB = (await seedUser({ email: 'perm-b@test.de', companyName: 'Fremd GmbH' })).company;
  for (const role of ['admin', 'member', 'accountant', 'viewer']) {
    users[role] = (await seedUser({ email: `perm-${role}@test.de`, companyId: companyA.id, role })).user;
  }
  owner = await login('perm-owner@test.de');
  admin = await login('perm-admin@test.de');
  member = await login('perm-member@test.de');
  accountant = await login('perm-accountant@test.de');
  viewer = await login('perm-viewer@test.de');
  ownerB = await login('perm-b@test.de');

  clientA = (await owner.post('/api/clients', { name: 'Rechtekunde' })).data.data;
  invoiceA = (await owner.post('/api/invoices', { client_id: clientA.id, items: [item] })).data.data;
  await owner.post('/api/expenses', { amount: 50, vendor: 'Rechte-Lieferant', expense_date: '2026-01-10' });
  attInvoice = (await upload(owner, 'invoice', invoiceA.id)).data.data;
  attClient = (await upload(owner, 'client', clientA.id)).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

async function expectAll(client, name, cases) {
  for (const [method, url, body, expected] of cases) {
    const res = await client.request(method, url, { body });
    assert.equal(res.status, expected, `${name}: ${method} ${url} → ${res.status} ${JSON.stringify(res.data).slice(0, 200)}`);
  }
}

test('/auth/me returns the role and the effective rights', opts, async () => {
  const me = (await accountant.get('/api/auth/me')).data;
  assert.equal(me.role, 'accountant');
  assert.equal(me.permissions.invoices, 'write');
  assert.equal(me.permissions.clients, 'read');
  assert.equal(me.permissions.admin, 'none');
  const own = (await owner.get('/api/auth/me')).data;
  assert.equal(own.role, 'owner');
  assert.equal(own.permissions.admin, 'write');
});

test('matrix: owner/admin may do everything incl. administration', opts, async () => {
  for (const [name, c] of [['owner', owner], ['admin', admin]]) {
    await expectAll(c, name, [
      ['GET', '/api/api-tokens', undefined, 200],
      ['GET', '/api/email/settings', undefined, 200],
      ['GET', '/api/gateways', undefined, 200],
      ['PUT', '/api/settings/company', { name: 'Rechte GmbH' }, 200],
      ['POST', '/api/custom-fields', { entity: 'client', name: `feld_${name}`, label: 'Feld' }, 201],
      ['POST', '/api/products', { name: `Produkt ${name}`, price: 1 }, 201],
      ['GET', '/api/audit/stats', undefined, 200],
    ]);
  }
});

test('matrix: member works in the business modules but without administration', opts, async () => {
  await expectAll(member, 'member', [
    ['GET', '/api/invoices', undefined, 200],
    ['POST', '/api/invoices', { client_id: clientA.id, items: [item] }, 201],
    ['POST', '/api/clients', { name: 'Vom Mitglied' }, 201],
    ['POST', '/api/projects', { name: 'Projekt Mitglied' }, 201],
    ['GET', '/api/reports/profit-loss', undefined, 200],
    ['GET', '/api/audit/stats', undefined, 200],
    ['GET', '/api/exports/clients.csv', undefined, 200],
    ['GET', '/api/custom-fields', undefined, 200],
    // Administration (change in behaviour: allowed before)
    ['GET', '/api/api-tokens', undefined, 403],
    ['POST', '/api/api-tokens', { name: 'x' }, 403],
    ['POST', '/api/webhooks', { url: 'https://example.test/h', event: '*' }, 403],
    ['GET', '/api/email/settings', undefined, 403],
    ['GET', '/api/gateways', undefined, 403],
    ['POST', '/api/custom-fields', { entity: 'client', name: 'nein', label: 'Nein' }, 403],
    ['PUT', '/api/settings/company', { name: 'Übernommen' }, 403],
    ['POST', '/api/settings/run-jobs', {}, 403],
    ['POST', '/api/companies/users', { email: 'neu-m@test.de', password: 'geheim123' }, 403],
    // The own account can still be changed; company data can be read
    ['PUT', '/api/settings/profile', { name: 'Mitglied' }, 200],
    ['GET', '/api/settings/company', undefined, 200],
  ]);
});

test('matrix: accountant – write documents/expenses, only read master data and projects', opts, async () => {
  await expectAll(accountant, 'accountant', [
    ['POST', '/api/invoices', { client_id: clientA.id, items: [item] }, 201],
    ['POST', '/api/expenses', { amount: 12, vendor: 'Büro' }, 201],
    ['GET', '/api/payments', undefined, 200],
    ['GET', '/api/clients', undefined, 200],
    ['POST', '/api/clients', { name: 'Nein' }, 403],
    ['PUT', `/api/clients/${clientA.id}`, { name: 'Nein' }, 403],
    ['GET', '/api/products', undefined, 200],
    ['POST', '/api/products', { name: 'Nein', price: 1 }, 403],
    ['GET', '/api/projects', undefined, 200],
    ['POST', '/api/projects', { name: 'Nein' }, 403],
    ['GET', '/api/reports/tax-summary', undefined, 200],
    ['GET', '/api/exports/datev.csv', undefined, 200],
    ['GET', '/api/audit/stats', undefined, 200],
    ['GET', '/api/api-tokens', undefined, 403],
    ['PUT', '/api/settings/company', { name: 'Nein' }, 403],
  ]);
  // Import: the target module must be writable
  assert.equal((await accountant.post('/api/import/clients?dry_run=1', { csv: 'Name\nX' })).status, 403);
  assert.equal((await accountant.post('/api/import/expenses?dry_run=1', { csv: 'Betrag\n10' })).status, 200);
});

test('matrix: viewer reads everything except administration, changes only the own account', opts, async () => {
  await expectAll(viewer, 'viewer', [
    ['GET', '/api/invoices', undefined, 200],
    ['GET', '/api/expenses', undefined, 200],
    ['GET', '/api/audit/stats', undefined, 200],
    ['POST', '/api/invoices', { client_id: clientA.id, items: [item] }, 403],
    ['POST', '/api/expenses', { amount: 1 }, 403],
    ['POST', '/api/exchange-rates', { currency: 'USD', rate: 1.1 }, 403],
    ['GET', '/api/exchange-rates', undefined, 200],
    ['GET', '/api/api-tokens', undefined, 403],
    ['GET', '/api/webhooks', undefined, 403],
    ['PUT', '/api/settings/profile', { name: 'Leser' }, 200],
    ['POST', `/api/companies/${companyA.id}/switch`, {}, 200],
  ]);
});

test('overrides: none/read/write take effect and can be reset', opts, async () => {
  const set = (userId, body) => owner.put(`/api/companies/users/${userId}`, body);
  const res = await set(users.member.id, { permissions: { invoices: 'read', clients: 'none' } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.data.effective_permissions.invoices, 'read');

  assert.equal((await member.get('/api/invoices')).status, 200);
  assert.equal((await member.post('/api/invoices', { client_id: clientA.id, items: [item] })).status, 403);
  assert.equal((await member.get('/api/clients')).status, 403);
  assert.equal((await member.get(`/api/clients/${clientA.id}`)).status, 403);
  assert.equal((await member.get('/api/exports/clients.csv')).status, 403, 'the export needs the read right for its source');
  assert.equal((await member.get('/api/auth/me')).data.permissions.clients, 'none');

  // write via override (an accountant may not create projects otherwise)
  assert.equal((await set(users.accountant.id, { permissions: { projects: 'write' } })).status, 200);
  assert.equal((await accountant.post('/api/projects', { name: 'Jetzt erlaubt' })).status, 201);

  // viewer stays read-only, even with a write override
  assert.equal((await set(users.viewer.id, { permissions: { invoices: 'write' } })).status, 200);
  assert.equal((await viewer.post('/api/invoices', { client_id: clientA.id, items: [item] })).status, 403);

  const list = (await owner.get('/api/companies/users')).data;
  const m = list.data.find((u) => u.id === users.member.id);
  assert.deepEqual(m.permissions, { invoices: 'read', clients: 'none' });
  assert.equal(m.effective_permissions.quotes, 'write');
  assert.ok(list.modules.some((x) => x.id === 'admin'));
  assert.ok(list.roles.some((r) => r.id === 'accountant' && r.preset.clients === 'read'));

  // Back to the preset
  assert.equal((await set(users.member.id, { permissions: null })).status, 200);
  assert.equal((await member.post('/api/invoices', { client_id: clientA.id, items: [item] })).status, 201);
  await set(users.accountant.id, { permissions: null });
  await set(users.viewer.id, { permissions: null });
});

test('search and dashboard only show areas with the read right', opts, async () => {
  await owner.put(`/api/companies/users/${users.member.id}`, { permissions: { clients: 'none', invoices: 'none' } });
  const s = (await member.get('/api/search?q=Rechte')).data.data.results;
  assert.ok(!('clients' in s), 'no client group');
  assert.ok(!('invoices' in s), 'no invoice group');
  assert.ok(Array.isArray(s.expenses) && s.expenses.length >= 1, 'expenses can still be searched');
  assert.ok(!JSON.stringify(s).includes('Rechtekunde'));
  const sv = (await viewer.get('/api/search?q=Rechte')).data.data.results;
  assert.ok(sv.clients.some((c) => c.name === 'Rechtekunde'));

  const dash = await member.get('/api/dashboard');
  assert.equal(dash.status, 200, 'the start page loads all the same');
  const d = dash.data.data;
  assert.equal(d.kpis.totalRevenue, null);
  assert.equal(d.kpis.clientCount, null);
  assert.notEqual(d.kpis.expensesYear, null);
  assert.deepEqual(d.recentInvoices, []);
  assert.ok(d.hidden.includes('invoices') && d.hidden.includes('clients'));
  const full = (await owner.get('/api/dashboard')).data.data;
  assert.ok(full.kpis.totalRevenue !== null && full.recentInvoices.length > 0);
  assert.deepEqual(full.hidden, []);
  await owner.put(`/api/companies/users/${users.member.id}`, { permissions: null });
});

test('attachments follow the module of their entity', opts, async () => {
  assert.ok(attInvoice && attClient, 'attachments created');
  await owner.put(`/api/companies/users/${users.member.id}`, { permissions: { invoices: 'none' } });
  assert.equal((await member.get(`/api/attachments?entity=invoice&entity_id=${invoiceA.id}`)).status, 403);
  assert.equal((await member.get(`/api/attachments/${attInvoice.id}/download`)).status, 403);
  assert.equal((await member.del(`/api/attachments/${attInvoice.id}`)).status, 403);
  assert.equal((await upload(member, 'invoice', invoiceA.id)).status, 403);
  const all = (await member.get('/api/attachments')).data.data;
  assert.ok(!all.some((a) => a.id === attInvoice.id), 'the invoice attachment is not in the overall list');
  assert.ok(all.some((a) => a.id === attClient.id), 'the client attachment is visible');
  assert.equal((await member.get(`/api/attachments/${attClient.id}/download`)).status, 200);
  await owner.put(`/api/companies/users/${users.member.id}`, { permissions: null });

  // accountant: read clients only → no upload at the client, but at invoices
  assert.equal((await upload(accountant, 'client', clientA.id)).status, 403);
  assert.equal((await upload(accountant, 'invoice', invoiceA.id)).status, 201);
  // viewer: read yes, upload/delete no; general attachments = administration
  assert.equal((await viewer.get(`/api/attachments/${attClient.id}/download`)).status, 200);
  assert.equal((await upload(viewer, 'client', clientA.id)).status, 403);
  assert.equal((await viewer.del(`/api/attachments/${attClient.id}`)).status, 403);
  assert.equal((await upload(member, 'general')).status, 403);
  assert.equal((await upload(admin, 'general')).status, 201);
});

test('assigning roles: whitelist, protection of owners, last owner, log', opts, async () => {
  // Whitelist and validation
  assert.equal((await owner.post('/api/companies/users', { email: 'x1@test.de', password: 'geheim123', role: 'superuser' })).status, 400);
  assert.equal((await owner.put(`/api/companies/users/${users.member.id}`, { role: 'chef' })).status, 400);
  assert.equal((await owner.put(`/api/companies/users/${users.member.id}`, { permissions: { foo: 'read' } })).status, 400);
  assert.equal((await owner.put(`/api/companies/users/${users.member.id}`, { permissions: { invoices: 'alles' } })).status, 400);
  assert.equal((await owner.put(`/api/companies/users/${users.member.id}`, { permissions: { admin: 'write' } })).status, 400);

  // An admin may not grant owner, nor change or remove an owner
  const ownerId = (await owner.get('/api/auth/me')).data.user.id;
  assert.equal((await admin.post('/api/companies/users', { email: 'x2@test.de', password: 'geheim123', role: 'owner' })).status, 403);
  assert.equal((await admin.put(`/api/companies/users/${users.member.id}`, { role: 'owner' })).status, 403);
  assert.equal((await admin.put(`/api/companies/users/${ownerId}`, { role: 'member' })).status, 400);
  assert.equal((await admin.del(`/api/companies/users/${ownerId}`)).status, 400);
  // A member manages no team
  assert.equal((await member.put(`/api/companies/users/${users.viewer.id}`, { role: 'member' })).status, 403);

  // Last owner: cannot be downgraded, cannot be removed
  assert.equal((await owner.put(`/api/companies/users/${ownerId}`, { role: 'admin' })).status, 400);
  assert.equal((await owner.del(`/api/companies/users/${ownerId}`)).status, 400);

  // An admin changes roles below owner
  const added = await inviteMember(app, admin, { email: 'perm-neu@test.de', password: 'geheim123', role: 'accountant', permissions: { projects: 'none' } });
  assert.equal(added.invite.status, 202, JSON.stringify(added.invite.data));
  assert.equal(added.joined.status, 201, JSON.stringify(added.joined.data));
  const newId = added.id;
  const joinedRow = (await owner.get('/api/companies/users')).data.data.find((u) => u.id === newId);
  assert.equal(joinedRow.effective_permissions.projects, 'none', 'rights from the invitation');
  assert.equal((await admin.put(`/api/companies/users/${newId}`, { role: 'viewer' })).status, 200);

  // An owner can appoint a second owner; then the first can be downgraded
  assert.equal((await owner.put(`/api/companies/users/${newId}`, { role: 'owner' })).status, 200);
  const promoted = (await owner.get('/api/companies/users')).data.data.find((u) => u.id === newId);
  assert.equal(promoted.permissions, null, 'the owner has no overrides');
  assert.equal((await owner.del(`/api/companies/users/${newId}`)).status, 200);
  assert.equal((await admin.del(`/api/companies/users/${users.viewer.id}`)).status, 200);
  // Add an existing account again: only by invitation, which the account holder accepts themselves
  const invite = await owner.post('/api/companies/users', { email: 'perm-viewer@test.de', role: 'viewer' });
  assert.equal(invite.status, 202);
  const viewerSession = app.client();
  await viewerSession.login('perm-viewer@test.de');
  const token = invite.data.data.link.split('/invite/')[1];
  assert.equal((await viewerSession.post('/api/auth/invite/accept', { token })).status, 200);

  const { db } = require('../helpers/testDb');
  const actions = (await db.all("SELECT action FROM activity_log WHERE company_id=? AND entity='company'", companyA.id)).map((r) => r.action);
  for (const a of ['user_added', 'user_updated', 'user_removed']) assert.ok(actions.includes(a), `log entry ${a}`);
});

/** Bearer client for a token. */
function tokenClient(token) {
  const c = app.client();
  c.headers.Authorization = `Bearer ${token}`;
  return c;
}

/** Creates a token directly (as created earlier by this user, e.g. before a downgrade). */
async function insertToken(userId, companyId, name) {
  const crypto = require('crypto');
  const { db } = require('../helpers/testDb');
  const token = 'blb_' + crypto.randomBytes(24).toString('hex');
  await db.run(
    'INSERT INTO api_tokens (company_id, user_id, name, token_hash) VALUES (?,?,?,?)',
    companyId,
    userId,
    name,
    crypto.createHash('sha256').update(token).digest('hex')
  );
  return token;
}

test('API token of an owner: role of the creator but never assigns owners', opts, async () => {
  const token = (await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'Owner-Token' })).data.data.token;
  const api = tokenClient(token);
  const me = (await api.get('/api/auth/me')).data;
  assert.equal(me.role, 'owner');
  assert.equal(me.permissions.admin, 'write');
  assert.equal((await api.get('/api/api-tokens')).status, 200);
  assert.equal((await api.put('/api/settings/company', { name: 'Rechte GmbH' })).status, 200);
  assert.equal((await api.post('/api/companies/users', { email: 'tok@test.de', password: 'geheim123', role: 'owner' })).status, 403, 'a token does not make anybody an owner');
  assert.equal(
    (await api.post('/api/companies/users', { email: 'tok@test.de', password: 'geheim123', role: 'member' })).status,
    403,
    'never create/invite accounts by API token'
  );
  const added = await inviteMember(app, owner, { email: 'tok@test.de', password: 'geheim123', role: 'member' });
  assert.equal(added.joined.status, 201);
  assert.equal((await api.put(`/api/companies/users/${added.id}`, { role: 'owner' })).status, 403);
  assert.equal((await api.get('/api/backups')).status, 403, 'instance functions never by token');
  assert.equal((await api.get('/api/monitoring/status')).status, 403);
});

test('API token of a member: business modules yes, administration no', opts, async () => {
  const api = tokenClient(await insertToken(users.member.id, companyA.id, 'Member-Token'));
  assert.equal((await api.get('/api/auth/me')).data.role, 'member');
  assert.equal((await api.post('/api/clients', { name: 'Per Member-Token' })).status, 201);
  assert.equal((await api.get('/api/invoices')).status, 200);
  assert.equal((await api.get('/api/api-tokens')).status, 403);
  assert.equal((await api.post('/api/api-tokens', { password: 'geheim123',  name: 'Eskalation' })).status, 403);
  assert.equal((await api.put('/api/settings/company', { name: 'Nein' })).status, 403);
  assert.equal((await api.post('/api/companies/users', { email: 'tok2@test.de', password: 'geheim123' })).status, 403);
});

test('API token of a viewer: only reading', opts, async () => {
  const api = tokenClient(await insertToken(users.viewer.id, companyA.id, 'Viewer-Token'));
  assert.equal((await api.get('/api/invoices')).status, 200);
  assert.equal((await api.post('/api/clients', { name: 'Nein' })).status, 403);
  assert.equal((await api.del(`/api/invoices/${invoiceA.id}`)).status, 403);
  assert.equal((await api.get('/api/webhooks')).status, 403);
  assert.equal((await api.post('/api/companies', { name: 'Neue Firma per Token' })).status, 403);
});

test('API token after its creator was downgraded or removed', opts, async () => {
  const seeded = await seedUser({ email: 'perm-tokadmin@test.de', companyId: companyA.id, role: 'admin' });
  const creator = await login('perm-tokadmin@test.de');
  const token = (await creator.post('/api/api-tokens', { password: 'geheim123',  name: 'Admin-Token' })).data.data.token;
  const api = tokenClient(token);
  assert.equal((await api.get('/api/api-tokens')).status, 200, 'created as an admin');

  // A downgrade takes effect at once
  assert.equal((await owner.put(`/api/companies/users/${seeded.user.id}`, { role: 'member', permissions: { invoices: 'read' } })).status, 200);
  assert.equal((await api.get('/api/auth/me')).data.role, 'member');
  assert.equal((await api.get('/api/api-tokens')).status, 403);
  assert.equal((await api.post('/api/invoices', { client_id: clientA.id, items: [item] })).status, 403, 'the override applies to tokens too');
  assert.equal((await api.get('/api/invoices')).status, 200);

  // Removal makes the token ineffective
  assert.equal((await owner.del(`/api/companies/users/${seeded.user.id}`)).status, 200);
  assert.equal((await api.get('/api/invoices')).status, 401);
  assert.equal((await api.get('/api/auth/me')).status, 401);
});

test('a viewer creates no new company; changing the company/account stays allowed', opts, async () => {
  assert.equal((await viewer.post('/api/companies', { name: 'Leser-Firma' })).status, 403);
  assert.equal((await viewer.post(`/api/companies/${companyA.id}/switch`)).status, 200);
  assert.equal((await viewer.put('/api/settings/profile', { name: 'Leser' })).status, 200);
  assert.equal((await viewer.get('/api/2fa/status')).status, 200);
  assert.equal((await viewer.post('/api/2fa/setup')).status, 200);
  const m = await member.post('/api/companies', { name: 'Mitglieder-Firma' });
  assert.equal(m.status, 201, 'other roles may still create companies');
});

test('tenant separation: rights apply only in the own company', opts, async () => {
  assert.equal((await ownerB.put(`/api/companies/users/${users.member.id}`, { role: 'viewer' })).status, 404);
  assert.equal((await ownerB.del(`/api/companies/users/${users.member.id}`)).status, 404);
  const listB = (await ownerB.get('/api/companies/users')).data.data;
  assert.ok(!listB.some((u) => u.email.startsWith('perm-member')), 'no members of other companies');
  assert.equal((await ownerB.get(`/api/attachments/${attClient.id}/download`)).status, 404);
  // A header for a foreign company changes nothing about role/company
  const forced = (await member.get('/api/auth/me', { headers: { 'X-Company-Id': String(companyB.id) } })).data;
  assert.equal(forced.company.id, companyA.id);
  assert.equal(forced.role, 'member');
});
