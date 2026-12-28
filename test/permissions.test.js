'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const perms = require('../src/permissions');

const { MODULE_IDS, resolve, can, validateOverrides, requireModule, requireModuleWrite } = perms;

test('presets: owner/admin write everything incl. administration', () => {
  for (const role of ['owner', 'admin']) {
    const p = resolve(role, null);
    for (const m of MODULE_IDS) assert.equal(p[m], 'write', `${role}.${m}`);
  }
});

test('presets: member without administration, only reads the archive', () => {
  const p = resolve('member', null);
  assert.equal(p.admin, 'none');
  assert.equal(p.audit, 'read');
  for (const m of ['invoices', 'quotes', 'clients', 'products', 'payments', 'expenses', 'projects', 'exports']) assert.equal(p[m], 'write', m);
});

test('presets: accountant – write documents, read master data/projects, no administration', () => {
  const p = resolve('accountant', null);
  for (const m of ['invoices', 'quotes', 'payments', 'expenses', 'exports']) assert.equal(p[m], 'write', m);
  for (const m of ['clients', 'products', 'projects', 'reports', 'audit']) assert.equal(p[m], 'read', m);
  assert.equal(p.admin, 'none');
});

test('presets: viewer reads everything except administration', () => {
  const p = resolve('viewer', null);
  for (const m of MODULE_IDS) assert.equal(p[m], m === 'admin' ? 'none' : 'read', m);
});

test('every preset covers all modules', () => {
  for (const role of perms.ROLES) assert.deepEqual(Object.keys(perms.PRESETS[role]).sort(), [...MODULE_IDS].sort(), role);
});

test('overrides take precedence over the preset', () => {
  const p = resolve('member', { invoices: 'read', clients: 'none' });
  assert.equal(p.invoices, 'read');
  assert.equal(p.clients, 'none');
  assert.equal(p.quotes, 'write', 'other modules keep the preset');
  const a = resolve('accountant', { projects: 'write' });
  assert.equal(a.projects, 'write');
});

test('owner/admin cannot be restricted by override', () => {
  assert.equal(resolve('owner', { invoices: 'none', admin: 'none' }).invoices, 'write');
  assert.equal(resolve('admin', { clients: 'read' }).clients, 'write');
  assert.equal(resolve('admin', { admin: 'none' }).admin, 'write');
});

test('administration cannot be granted by override; viewer stays read-only', () => {
  assert.equal(resolve('member', { admin: 'write' }).admin, 'none');
  const v = resolve('viewer', { invoices: 'write', clients: 'none' });
  assert.equal(v.invoices, 'read');
  assert.equal(v.clients, 'none');
});

test('invalid overrides are ignored when resolving, unknown roles are treated like member', () => {
  const p = resolve('member', { invoices: 'root', foo: 'write' });
  assert.equal(p.invoices, 'write');
  assert.equal(p.foo, undefined);
  assert.deepEqual(resolve('irgendwas', null), resolve('member', null));
});

test('can(): levels none < read < write', () => {
  const p = { invoices: 'write', clients: 'read', admin: 'none' };
  assert.ok(can(p, 'invoices', 'read'));
  assert.ok(can(p, 'invoices', 'write'));
  assert.ok(can(p, 'clients', 'read'));
  assert.ok(!can(p, 'clients', 'write'));
  assert.ok(!can(p, 'admin', 'read'));
  assert.ok(!can(p, 'unbekannt', 'read'));
  assert.ok(!can(null, 'invoices', 'read'));
});

test('validateOverrides: normalises, checks modules and levels', () => {
  assert.deepEqual(validateOverrides(null), { value: null });
  assert.deepEqual(validateOverrides({ invoices: 'read', quotes: 'preset' }), { value: { invoices: 'read' } });
  assert.deepEqual(validateOverrides({ quotes: 'preset' }), { value: null });
  assert.ok(validateOverrides({ foo: 'read' }).error);
  assert.ok(validateOverrides({ invoices: 'alles' }).error);
  assert.ok(validateOverrides({ admin: 'write' }).error);
  assert.ok(validateOverrides([1, 2]).error);
  assert.ok(validateOverrides('write').error);
});

function run(mw, method, permissions) {
  const req = { method, can: (m, a) => can(permissions, m, a) };
  let status = 200;
  let body = null;
  let passed = false;
  const res = {
    status(s) {
      status = s;
      return this;
    },
    json(b) {
      body = b;
      return this;
    },
  };
  mw(req, res, () => {
    passed = true;
  });
  return { passed, status, body };
}

test('requireModule: GET needs read, POST needs write; 403 with a message', () => {
  const mw = requireModule('invoices');
  const readOnly = { invoices: 'read' };
  assert.ok(run(mw, 'GET', readOnly).passed);
  assert.ok(run(mw, 'HEAD', readOnly).passed);
  const denied = run(mw, 'POST', readOnly);
  assert.equal(denied.passed, false);
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /write access for “Invoices”/);
  assert.equal(run(mw, 'GET', { invoices: 'none' }).status, 403);
  assert.ok(run(mw, 'DELETE', { invoices: 'write' }).passed);
  assert.throws(() => requireModule('gibtsnicht'));
});

test('requireModuleWrite: reading is free, writing only with the right', () => {
  const mw = requireModuleWrite('admin');
  assert.ok(run(mw, 'GET', { admin: 'none' }).passed);
  assert.equal(run(mw, 'POST', { admin: 'none' }).status, 403);
  assert.ok(run(mw, 'PUT', { admin: 'write' }).passed);
});

test('validateScopes: full/empty = like the creator, read = read only without administration, object normalised', () => {
  assert.deepEqual(perms.validateScopes(undefined), { value: null });
  assert.deepEqual(perms.validateScopes('full'), { value: null });
  const read = perms.validateScopes('read').value;
  assert.equal(read.invoices, 'read');
  assert.equal(read.admin, 'none');
  const custom = perms.validateScopes({ invoices: 'write' }).value;
  assert.equal(custom.invoices, 'write');
  assert.equal(custom.clients, 'none', 'modules not named = none');
  assert.ok(perms.validateScopes({ nope: 'read' }).error);
  assert.ok(perms.validateScopes({ invoices: 'admin' }).error);
  assert.ok(perms.validateScopes(['read']).error);
});

test('restrict: per module the minimum of role and token, unchanged without a token', () => {
  const owner = resolve('owner');
  assert.deepEqual(perms.restrict(owner, null), owner);
  const r = perms.restrict(owner, { invoices: 'read', clients: 'write' });
  assert.equal(r.invoices, 'read');
  assert.equal(r.clients, 'write');
  assert.equal(r.admin, 'none');
  // A token can never do more than the role
  const viewer = perms.restrict(resolve('viewer'), { invoices: 'write' });
  assert.equal(viewer.invoices, 'read');
  const member = perms.restrict(resolve('member'), { admin: 'write' });
  assert.equal(member.admin, 'none');
});
