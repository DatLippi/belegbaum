'use strict';

/**
 * All API endpoints, from two sources: the API description (src/openapi.js) and the code (mounts in src/server.js with the routes of
 * their files). Tests that go through every endpoint use it, so that a new function cannot be left out unnoticed.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');

/** `[method, path]` of all endpoints in the API description. */
function documented() {
  const out = [];
  for (const [p, methods] of Object.entries(require('../../src/openapi').paths)) {
    for (const method of Object.keys(methods)) out.push([method.toUpperCase(), p.startsWith('/api') ? p : `/api${p}`]);
  }
  return out;
}

/** `[method, path, route]` of all endpoints in the code; `route` is the path as it is written there, without its mount. */
function inCode() {
  const server = fs.readFileSync(path.join(SRC, 'server.js'), 'utf8');
  const out = [...server.matchAll(/\b(app|api)\.(get|post|put|patch|delete)\('([^']+)'/g)]
    .map((m) => [m[2].toUpperCase(), (m[1] === 'api' ? '/api' : '') + m[3], m[3]]);
  const files = new Set();
  for (const m of server.matchAll(/\b(app|api)\.use\('([^']+)'.*?require\('\.\/routes\/([^']+)'\)\)/g)) {
    files.add(`${m[3]}.js`);
    const base = ((m[1] === 'api' ? '/api' : '') + m[2]).replace(/\/$/, '');
    let code = fs.readFileSync(path.join(SRC, 'routes', `${m[3]}.js`), 'utf8');
    if (code.includes('orderDocumentRoutes')) code += fs.readFileSync(path.join(SRC, 'orderDocumentRoutes.js'), 'utf8');
    for (const r of code.matchAll(/\brouter\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
      out.push([r[1].toUpperCase(), (base + r[2]).replace(/\/$/, '').replace(/:(\w+)/g, '{$1}'), r[2]]);
    }
  }
  const unmounted = fs.readdirSync(path.join(SRC, 'routes')).filter((f) => f.endsWith('.js') && !files.has(f));
  assert.deepEqual(unmounted, [], 'route files whose mount this test does not find');
  return out;
}

/** `METHOD route` of everything the running app really answers, as Express has registered it: `inCode()` must know all of it. */
function registered(app) {
  const out = [];
  const walk = (stack) => {
    for (const layer of stack) {
      if (layer.route) for (const method of Object.keys(layer.route.methods)) out.push(`${method.toUpperCase()} ${layer.route.path}`);
      else if (layer.handle && layer.handle.stack) walk(layer.handle.stack);
    }
  };
  walk(app.router.stack);
  return out;
}

/** `[method, path]` of every endpoint once; `wanted` chooses by method. */
const endpoints = (wanted = (_method) => true) => [...new Map(
  [...documented(), ...inCode()].filter(([m, p]) => p.startsWith('/api') && wanted(m)).map(([m, p]) => [`${m} ${p}`, [m, p]])
).values()];

module.exports = { endpoints, inCode, registered, SRC };
