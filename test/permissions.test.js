'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const perms = require('../src/permissions');

const { MODULE_IDS, resolve, can, validateOverrides, requireModule, requireModuleWrite } = perms;

test('Presets: owner/admin alles schreiben inkl. Verwaltung', () => {
  for (const role of ['owner', 'admin']) {
    const p = resolve(role, null);
    for (const m of MODULE_IDS) assert.equal(p[m], 'write', `${role}.${m}`);
  }
});

test('Presets: member ohne Verwaltung, Archiv nur lesen', () => {
  const p = resolve('member', null);
  assert.equal(p.admin, 'none');
  assert.equal(p.audit, 'read');
  for (const m of ['invoices', 'quotes', 'clients', 'products', 'payments', 'expenses', 'projects', 'exports']) assert.equal(p[m], 'write', m);
});

test('Presets: accountant – Belege schreiben, Stammdaten/Projekte lesen, keine Verwaltung', () => {
  const p = resolve('accountant', null);
  for (const m of ['invoices', 'quotes', 'payments', 'expenses', 'exports']) assert.equal(p[m], 'write', m);
  for (const m of ['clients', 'products', 'projects', 'reports', 'audit']) assert.equal(p[m], 'read', m);
  assert.equal(p.admin, 'none');
});

test('Presets: viewer liest alles außer Verwaltung', () => {
  const p = resolve('viewer', null);
  for (const m of MODULE_IDS) assert.equal(p[m], m === 'admin' ? 'none' : 'read', m);
});

test('Jedes Preset deckt alle Module ab', () => {
  for (const role of perms.ROLES) assert.deepEqual(Object.keys(perms.PRESETS[role]).sort(), [...MODULE_IDS].sort(), role);
});

test('Overrides überlagern das Preset', () => {
  const p = resolve('member', { invoices: 'read', clients: 'none' });
  assert.equal(p.invoices, 'read');
  assert.equal(p.clients, 'none');
  assert.equal(p.quotes, 'write', 'übrige Module bleiben beim Preset');
  const a = resolve('accountant', { projects: 'write' });
  assert.equal(a.projects, 'write');
});

test('Owner/Admin sind per Override nicht einschränkbar', () => {
  assert.equal(resolve('owner', { invoices: 'none', admin: 'none' }).invoices, 'write');
  assert.equal(resolve('admin', { clients: 'read' }).clients, 'write');
  assert.equal(resolve('admin', { admin: 'none' }).admin, 'write');
});

test('Verwaltung ist per Override nicht vergebbar; viewer bleibt Nur-Lesen', () => {
  assert.equal(resolve('member', { admin: 'write' }).admin, 'none');
  const v = resolve('viewer', { invoices: 'write', clients: 'none' });
  assert.equal(v.invoices, 'read');
  assert.equal(v.clients, 'none');
});

test('Ungültige Overrides werden beim Auflösen ignoriert, unbekannte Rollen wie member', () => {
  const p = resolve('member', { invoices: 'root', foo: 'write' });
  assert.equal(p.invoices, 'write');
  assert.equal(p.foo, undefined);
  assert.deepEqual(resolve('irgendwas', null), resolve('member', null));
});

test('can(): Stufen none < read < write', () => {
  const p = { invoices: 'write', clients: 'read', admin: 'none' };
  assert.ok(can(p, 'invoices', 'read'));
  assert.ok(can(p, 'invoices', 'write'));
  assert.ok(can(p, 'clients', 'read'));
  assert.ok(!can(p, 'clients', 'write'));
  assert.ok(!can(p, 'admin', 'read'));
  assert.ok(!can(p, 'unbekannt', 'read'));
  assert.ok(!can(null, 'invoices', 'read'));
});

test('validateOverrides: normiert, prüft Module und Stufen', () => {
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

test('requireModule: GET braucht read, POST braucht write; 403 mit deutscher Meldung', () => {
  const mw = requireModule('invoices');
  const readOnly = { invoices: 'read' };
  assert.ok(run(mw, 'GET', readOnly).passed);
  assert.ok(run(mw, 'HEAD', readOnly).passed);
  const denied = run(mw, 'POST', readOnly);
  assert.equal(denied.passed, false);
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /Schreibrecht für „Rechnungen“/);
  assert.equal(run(mw, 'GET', { invoices: 'none' }).status, 403);
  assert.ok(run(mw, 'DELETE', { invoices: 'write' }).passed);
  assert.throws(() => requireModule('gibtsnicht'));
});

test('requireModuleWrite: Lesen frei, Schreiben nur mit Recht', () => {
  const mw = requireModuleWrite('admin');
  assert.ok(run(mw, 'GET', { admin: 'none' }).passed);
  assert.equal(run(mw, 'POST', { admin: 'none' }).status, 403);
  assert.ok(run(mw, 'PUT', { admin: 'write' }).passed);
});

test('validateScopes: full/leer = wie Ersteller, read = nur lesen ohne Verwaltung, Objekt normiert', () => {
  assert.deepEqual(perms.validateScopes(undefined), { value: null });
  assert.deepEqual(perms.validateScopes('full'), { value: null });
  const read = perms.validateScopes('read').value;
  assert.equal(read.invoices, 'read');
  assert.equal(read.admin, 'none');
  const custom = perms.validateScopes({ invoices: 'write' }).value;
  assert.equal(custom.invoices, 'write');
  assert.equal(custom.clients, 'none', 'nicht genannte Module = none');
  assert.ok(perms.validateScopes({ nope: 'read' }).error);
  assert.ok(perms.validateScopes({ invoices: 'admin' }).error);
  assert.ok(perms.validateScopes(['read']).error);
});

test('restrict: je Modul das Minimum aus Rolle und Token, ohne Token unverändert', () => {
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
