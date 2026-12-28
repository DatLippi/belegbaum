'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const spec = /** @type {any} */ (require('../src/openapi'));

test('the basic OpenAPI structure is valid', () => {
  assert.match(spec.openapi, /^3\./);
  assert.ok(spec.info && spec.info.title.includes('Belegbaum'));
  assert.ok(Object.keys(spec.paths).length > 50, 'too few paths');
  assert.ok(spec.components.securitySchemes.bearerAuth);
  assert.ok(spec.components.schemas.Invoice);
});

test('all $ref references can be resolved', () => {
  const refs = [];
  (function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (k === '$ref' && typeof v === 'string') refs.push(v);
      else walk(v);
    }
  })(spec);
  assert.ok(refs.length > 0, 'no $refs found');
  for (const ref of refs) {
    assert.ok(ref.startsWith('#/'), `external $ref: ${ref}`);
    const target = ref.slice(2).split('/').reduce((o, k) => (o ? o[k] : undefined), spec);
    assert.ok(target, `$ref that cannot be resolved: ${ref}`);
  }
});

test('every operation has responses', () => {
  for (const [p, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      assert.ok(op.responses && Object.keys(op.responses).length, `${method.toUpperCase()} ${p} without responses`);
    }
  }
});

test('contract: every mounted router is documented', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  // Optional rights guard between path and router, e.g. `requireModule('invoices'), `
  const re = /(api|app)\.use\('([^']+)',\s*(?:requireModule\w*\('[^']*'(?:,\s*'[^']*')?\),\s*)?require\('\.\/routes\/([^']+)'\)\)/g;
  const paths = Object.keys(spec.paths);
  let m;
  let checked = 0;
  while ((m = re.exec(server))) {
    const router = m[1]; // 'api' (protected, base /api) or 'app' (absolute route)
    const mount = m[2];
    const full = router === 'api' ? '/api' + mount : mount;
    const prefixes =
      full === '/' || full === '/api' || full === '/api/'
        ? ['/api/projects', '/api/tasks', '/api/time']
        : [full.replace(/\/$/, '')];
    for (const prefix of prefixes) {
      assert.ok(
        paths.some((x) => x.startsWith(prefix)),
        `Router ${full} (routes/${m[3]}) is not documented in the OpenAPI spec`
      );
    }
    checked += 1;
  }
  assert.ok(checked >= 25, `too few mounts found: ${checked}`);
});

// The mobile app generates its API client from this spec: responses need a schema and the actual envelope.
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

/** JSON schema of an operation's success response (200/201). */
function successSchema(p, method) {
  const responses = spec.paths[p][method].responses;
  const code = ['200', '201'].find((c) => responses[c]);
  const content = responses[code] && responses[code].content;
  return content && content['application/json'] ? resolve(content['application/json'].schema) : undefined;
}

test('app endpoints: every success response has a schema', () => {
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
  assert.deepEqual(missing, [], `responses without a schema:\n${missing.join('\n')}`);
});

test('standard resources respond with { data } or { data, total, limit, offset }', () => {
  for (const base of ['/api/clients', '/api/products', '/api/invoices', '/api/quotes', '/api/payments', '/api/expenses', '/api/time']) {
    const listSchema = successSchema(base, 'get');
    assert.equal(listSchema.properties.data.type, 'array', `${base}: data is an array`);
    for (const key of ['total', 'limit', 'offset']) assert.ok(listSchema.properties[key], `${base}: ${key} is missing`);
    // Only these resources have a single GET; for the others the spec must not claim one
    const hasGetOne = ['/api/clients', '/api/invoices', '/api/quotes', '/api/payments'].includes(base);
    assert.equal(!!spec.paths[`${base}/{id}`].get, hasGetOne, `${base}/{id}: GET in the spec only if the route exists`);
    if (hasGetOne) assert.ok(successSchema(`${base}/{id}`, 'get').properties.data, `${base}/{id}: the envelope { data } is missing`);
    assert.deepEqual(successSchema(`${base}/{id}`, 'delete').properties.ok.enum, [true], `${base}: DELETE returns { ok }`);
  }
  // Deviations: expenses (total = sum) and times (totals over all hits)
  assert.equal(successSchema('/api/expenses', 'get').properties.total.type, 'number');
  assert.ok(successSchema('/api/expenses', 'get').properties.count);
  assert.ok(successSchema('/api/time', 'get').properties.total_minutes);
  // Lists that are not paginated have no paging fields
  assert.equal(successSchema('/api/projects', 'get').properties.total, undefined);
});

test('app schemas: dashboard, timer, company list, sessions', () => {
  const dash = successSchema('/api/dashboard', 'get').properties.data;
  const dashSchema = resolve(dash);
  for (const key of ['kpis', 'statusCounts', 'revenueByMonth', 'recentInvoices', 'topClients', 'recentPayments', 'hidden', 'currency']) {
    assert.ok(dashSchema.properties[key], `Dashboard.${key}`);
  }
  const timerSchema = successSchema('/api/time/timer', 'get').properties.data;
  assert.equal(timerSchema.nullable, true, 'data is null if no timer is running');
  assert.ok(resolve(spec.components.schemas.Timer).properties.elapsed_seconds);
  assert.ok(successSchema('/api/time/timer/start', 'post').properties.data);
  assert.ok(successSchema('/api/time/timer/stop', 'post').properties.data);
  assert.ok(successSchema('/api/companies', 'get').properties.current);
  assert.ok(successSchema('/api/auth/app/sessions', 'get').properties.data);
  assert.ok(successSchema('/api/attachments', 'post').properties.data);
  assert.ok(successSchema('/api/invoices/bulk', 'post').properties.data);
  for (const field of ['open_balance', 'invoice_count', 'total_invoiced', 'total_paid', 'invoices', 'quotes', 'payments']) {
    assert.ok(spec.components.schemas.Client.properties[field], `Client.${field} (balances and documents of the client view)`);
  }
  assert.ok(resolve(successSchema('/api/payments', 'post').properties.data).properties.applied, 'creating a payment returns the distribution');
});
