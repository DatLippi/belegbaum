'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const spec = /** @type {any} */ (require('../src/openapi'));

test('OpenAPI-Grundstruktur ist gültig', () => {
  assert.match(spec.openapi, /^3\./);
  assert.ok(spec.info && spec.info.title.includes('Belegbaum'));
  assert.ok(Object.keys(spec.paths).length > 50, 'zu wenige Pfade');
  assert.ok(spec.components.securitySchemes.bearerAuth);
  assert.ok(spec.components.schemas.Invoice);
});

test('Alle $ref-Verweise sind auflösbar', () => {
  const refs = [];
  (function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (k === '$ref' && typeof v === 'string') refs.push(v);
      else walk(v);
    }
  })(spec);
  assert.ok(refs.length > 0, 'keine $refs gefunden');
  for (const ref of refs) {
    assert.ok(ref.startsWith('#/'), `externer $ref: ${ref}`);
    const target = ref.slice(2).split('/').reduce((o, k) => (o ? o[k] : undefined), spec);
    assert.ok(target, `nicht auflösbarer $ref: ${ref}`);
  }
});

test('Jede Operation besitzt responses', () => {
  for (const [p, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      assert.ok(op.responses && Object.keys(op.responses).length, `${method.toUpperCase()} ${p} ohne responses`);
    }
  }
});

test('Contract: jeder gemountete Router ist dokumentiert', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  // Optionaler Rechte-Guard zwischen Pfad und Router, z. B. `requireModule('invoices'), `
  const re = /(api|app)\.use\('([^']+)',\s*(?:requireModule\w*\('[^']*'(?:,\s*'[^']*')?\),\s*)?require\('\.\/routes\/([^']+)'\)\)/g;
  const paths = Object.keys(spec.paths);
  let m;
  let checked = 0;
  while ((m = re.exec(server))) {
    const router = m[1]; // 'api' (geschützt, Basis /api) oder 'app' (absolute Route)
    const mount = m[2];
    const full = router === 'api' ? '/api' + mount : mount;
    const prefixes =
      full === '/' || full === '/api' || full === '/api/'
        ? ['/api/projects', '/api/tasks', '/api/time']
        : [full.replace(/\/$/, '')];
    for (const prefix of prefixes) {
      assert.ok(
        paths.some((x) => x.startsWith(prefix)),
        `Router ${full} (routes/${m[3]}) ist nicht in der OpenAPI-Spec dokumentiert`
      );
    }
    checked += 1;
  }
  assert.ok(checked >= 25, `zu wenige Mounts gefunden: ${checked}`);
});

// Die Mobile App erzeugt ihren API-Client aus dieser Spec: Antworten brauchen ein Schema und die tatsächliche Hülle.
const APP_PREFIXES = [
  '/api/auth',
  '/api/dashboard',
  '/api/companies',
  '/api/clients',
  '/api/products',
  '/api/invoices',
  '/api/quotes',
  '/api/payments',
  '/api/expenses',
  '/api/projects',
  '/api/tasks',
  '/api/time',
  '/api/attachments',
];

/** @param {any} schema */
function resolve(schema) {
  if (schema && schema.$ref) return schema.$ref.slice(2).split('/').reduce((o, k) => o[k], spec);
  return schema;
}

/** JSON-Schema der Erfolgsantwort (200/201) einer Operation. */
function successSchema(p, method) {
  const responses = spec.paths[p][method].responses;
  const code = ['200', '201'].find((c) => responses[c]);
  const content = responses[code] && responses[code].content;
  return content && content['application/json'] ? resolve(content['application/json'].schema) : undefined;
}

test('App-Endpunkte: jede Erfolgsantwort hat ein Schema', () => {
  const missing = [];
  for (const [p, methods] of Object.entries(spec.paths)) {
    if (!APP_PREFIXES.some((x) => p.startsWith(x))) continue;
    for (const [method, op] of Object.entries(methods)) {
      for (const [code, res] of Object.entries(op.responses)) {
        if (!code.startsWith('2')) continue;
        const content = res.content || {};
        if (!Object.values(content).some((c) => c.schema)) missing.push(`${method.toUpperCase()} ${p} (${code})`);
      }
    }
  }
  assert.deepEqual(missing, [], `Antworten ohne Schema:\n${missing.join('\n')}`);
});

test('Standardressourcen antworten mit { data } bzw. { data, total, limit, offset }', () => {
  for (const base of ['/api/clients', '/api/products', '/api/invoices', '/api/quotes', '/api/payments', '/api/expenses', '/api/time']) {
    const listSchema = successSchema(base, 'get');
    assert.equal(listSchema.properties.data.type, 'array', `${base}: data ist ein Array`);
    for (const key of ['total', 'limit', 'offset']) assert.ok(listSchema.properties[key], `${base}: ${key} fehlt`);
    // Nur diese Ressourcen haben ein Einzel-GET; bei den übrigen darf die Spec keines behaupten
    const hasGetOne = ['/api/clients', '/api/invoices', '/api/quotes', '/api/payments'].includes(base);
    assert.equal(!!spec.paths[`${base}/{id}`].get, hasGetOne, `${base}/{id}: GET in der Spec nur, wenn es die Route gibt`);
    if (hasGetOne) assert.ok(successSchema(`${base}/{id}`, 'get').properties.data, `${base}/{id}: Hülle { data } fehlt`);
    assert.deepEqual(successSchema(`${base}/{id}`, 'delete').properties.ok.enum, [true], `${base}: DELETE liefert { ok }`);
  }
  // Abweichungen: Ausgaben (total = Summe) und Zeiten (Summen über alle Treffer)
  assert.equal(successSchema('/api/expenses', 'get').properties.total.type, 'number');
  assert.ok(successSchema('/api/expenses', 'get').properties.count);
  assert.ok(successSchema('/api/time', 'get').properties.total_minutes);
  // Nicht paginierte Listen haben keine Seitenfelder
  assert.equal(successSchema('/api/projects', 'get').properties.total, undefined);
});

test('App-Schemas: Dashboard, Timer, Firmenliste, Sitzungen', () => {
  const dash = successSchema('/api/dashboard', 'get').properties.data;
  const dashSchema = resolve(dash);
  for (const key of ['kpis', 'statusCounts', 'revenueByMonth', 'recentInvoices', 'topClients', 'recentPayments', 'hidden', 'currency']) {
    assert.ok(dashSchema.properties[key], `Dashboard.${key}`);
  }
  const timerSchema = successSchema('/api/time/timer', 'get').properties.data;
  assert.equal(timerSchema.nullable, true, 'data ist null, wenn kein Timer läuft');
  assert.ok(resolve(spec.components.schemas.Timer).properties.elapsed_seconds);
  assert.ok(successSchema('/api/time/timer/start', 'post').properties.data);
  assert.ok(successSchema('/api/time/timer/stop', 'post').properties.data);
  assert.ok(successSchema('/api/companies', 'get').properties.current);
  assert.ok(successSchema('/api/auth/app/sessions', 'get').properties.data);
  assert.ok(successSchema('/api/attachments', 'post').properties.data);
  assert.ok(successSchema('/api/invoices/bulk', 'post').properties.data);
  for (const field of ['open_balance', 'invoice_count', 'total_invoiced', 'total_paid', 'invoices', 'quotes', 'payments']) {
    assert.ok(spec.components.schemas.Client.properties[field], `Client.${field} (Salden und Belege der Kundenansicht)`);
  }
  assert.ok(resolve(successSchema('/api/payments', 'post').properties.data).properties.applied, 'Zahlung anlegen liefert die Verteilung');
});
