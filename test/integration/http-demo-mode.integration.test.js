'use strict';

/**
 * Public demo without sign-in (BELEGBAUM_DEMO_MODE, src/demoMode.js) in production mode: a browser without cookies lands on an
 * invoice, and nobody can change anything. Every writing endpoint is called as a visitor: those of the API description and those
 * found in the code, so that a new function cannot open the demo unnoticed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const COOKIE = '__Host-belegbaum_token';
/** Writing methods that change no data (READING_POSTS in src/demoMode.js). A new entry needs a reason. */
const ALLOWED = ['POST /api/reports/builder/run', 'POST /api/reports/saved/{id}/run', 'POST /api/demo/preferences'];

let app;
let db;
let demoMode;
/** Signed-in visitor. */
let visitor;

/** Checksum of every table. */
async function fingerprint() {
  const tables = await db.all("SELECT tablename FROM pg_tables WHERE schemaname=current_schema() ORDER BY tablename");
  const out = {};
  for (const { tablename } of tables) {
    const row = await db.get(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS sum FROM "${tablename}" x`);
    out[tablename] = `${row.n}:${row.sum}`;
  }
  return out;
}

/** `[method, path]` of all endpoints in the API description. */
function documented() {
  const out = [];
  for (const [p, methods] of Object.entries(require('../../src/openapi').paths)) {
    for (const method of Object.keys(methods)) out.push([method.toUpperCase(), p.startsWith('/api') ? p : `/api${p}`]);
  }
  return out;
}

/** `[method, path]` of all endpoints in the code: mounts in src/server.js with the routes of their files. */
function inCode() {
  const server = fs.readFileSync(path.join(SRC, 'server.js'), 'utf8');
  const out = [...server.matchAll(/\b(app|api)\.(get|post|put|patch|delete)\('([^']+)'/g)]
    .map((m) => [m[2].toUpperCase(), (m[1] === 'api' ? '/api' : '') + m[3]])
    .filter(([, p]) => p.startsWith('/api'));
  const files = new Set();
  for (const m of server.matchAll(/\b(app|api)\.use\('([^']+)'.*?require\('\.\/routes\/([^']+)'\)\)/g)) {
    files.add(`${m[3]}.js`);
    const base = ((m[1] === 'api' ? '/api' : '') + m[2]).replace(/\/$/, '');
    let code = fs.readFileSync(path.join(SRC, 'routes', `${m[3]}.js`), 'utf8');
    if (code.includes('orderDocumentRoutes')) code += fs.readFileSync(path.join(SRC, 'orderDocumentRoutes.js'), 'utf8');
    for (const r of code.matchAll(/\brouter\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
      out.push([r[1].toUpperCase(), (base + r[2]).replace(/\/$/, '').replace(/:(\w+)/g, '{$1}')]);
    }
  }
  const unmounted = fs.readdirSync(path.join(SRC, 'routes')).filter((f) => f.endsWith('.js') && !files.has(f));
  assert.deepEqual(unmounted, [], 'route files whose mount this test does not find');
  return out;
}

const endpoints = (wanted) => [...new Map([...documented(), ...inCode()].filter(([m]) => wanted(m)).map((e) => [e.join(' '), e])).values()];

test('demo mode', { skip: process.env.BELEGBAUM_TEST_DB !== '1' }, async (t) => {
  const { fetch } = globalThis;
  app = await require('../helpers/httpApp').startApp({
    BELEGBAUM_DEMO_MODE: '1',
    NODE_ENV: 'production',
    BELEGBAUM_REGISTRATION: 'open',
    BELEGBAUM_SETUP_CODE: 'setup-code',
    BELEGBAUM_FEEDBACK: 'internal',
    BELEGBAUM_ADMIN_EMAILS: '',
    BELEGBAUM_DEMO_IMPRINT_URL: 'https://example.org/imprint',
    BELEGBAUM_DEMO_PRIVACY_URL: 'javascript:alert(1)',
  });
  // The server blocks outbound calls for its whole process, in which the client of this test runs too
  assert.notEqual(globalThis.fetch, fetch);
  globalThis.fetch = fetch;
  const helper = require('../helpers/testDb');
  db = helper.db;
  demoMode = require('../../src/demoMode');
  await helper.reset();
  try {
    await t.test('a database with other accounts is refused', async () => {
      await require('../helpers/httpApp').seedUser({ email: 'chef@firma.example' });
      await assert.rejects(demoMode.prepare(), /other accounts or companies/);
      await helper.reset();
    });

    await t.test('the sample company is created in production, without any password', async () => {
      await demoMode.prepare();
      const users = await db.all('SELECT email, password_hash FROM users ORDER BY id');
      assert.deepEqual(users.map((u) => [u.email, u.password_hash]), [[demoMode.OWNER_EMAIL, '!'], [demoMode.VISITOR_EMAIL, '!']]);
      assert.equal(await require('../../src/auth').verifyPassword('!', '!'), false);
      const before = await fingerprint();
      await demoMode.prepare();
      assert.deepEqual(await fingerprint(), before, 'a second start changes nothing');
    });

    await t.test('a browser without cookies lands on the invoice with the part payment', async () => {
      visitor = app.client();
      // The interface asks these two and then goes to /demo
      assert.deepEqual((await visitor.get('/api/auth/me?optional=1')).data, { user: null });
      assert.equal((await visitor.get('/api/instance')).data.demo_mode, true);
      const entry = await visitor.get('/demo', { headers: { 'Accept-Language': 'de-DE,de;q=0.9' } });
      assert.equal(entry.status, 302);
      const [, id] = /^\/\?demo#\/invoices\/(\d+)$/.exec(entry.headers.get('location')) || [];
      assert.ok(id, entry.headers.get('location'));
      assert.match(entry.headers.get('set-cookie'), /__Host-belegbaum_token=.*Max-Age=14400;.*HttpOnly; Secure; SameSite=Lax/);
      const invoice = await visitor.get(`/api/invoices/${id}`);
      assert.equal(invoice.status, 200);
      assert.equal(invoice.data.data.client_name ?? invoice.data.data.client.name, 'TechSolutions GmbH');
      assert.ok(invoice.data.data.amount_paid > 0 && invoice.data.data.balance > 0);
      const pdf = await visitor.get(`/api/invoices/${id}/pdf`, { raw: true });
      assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
      assert.equal((await visitor.get('/api/auth/me')).data.demo, true);
    });

    await t.test('the link chooses language and page, but only from the list', async () => {
      const open = async (query) => (await app.client().get(`/demo${query}`)).headers.get('location');
      assert.equal(await open('?to=dashboard'), '/?demo#/dashboard');
      assert.equal(await open('?to=dunning&lang=en'), '/?demo#/dunning');
      for (const to of ['https://evil.example', '//evil.example', '/settings', 'constructor', 'dashboard&to=dunning']) {
        assert.match(await open(`?to=${to}`), /^\/\?demo#\/invoices\/\d+$/, to);
      }
    });

    await t.test('language, look and name belong to the session, not to the shared account', async () => {
      const [a, b] = [app.client(), app.client()];
      await a.get('/demo?lang=de');
      await b.get('/demo?lang=de');
      const before = await fingerprint();
      const changed = await a.post('/api/demo/preferences', { locale: 'en', look: 'klassisch' });
      assert.deepEqual(changed.data, { data: { locale: 'en', look: 'klassisch' } });
      await a.post('/api/demo/preferences', { locale: 'xx', look: '<b>' });
      const me = async (c) => (await c.get('/api/auth/me')).data;
      assert.deepEqual([(await me(a)).locale, (await me(a)).user.look, (await me(a)).user.name], ['en', 'klassisch', 'Visitor']);
      assert.deepEqual([(await me(b)).locale, (await me(b)).user.look, (await me(b)).user.name], ['de', 'leitsystem', 'Besuch']);
      assert.equal((await me(a)).role, 'viewer');
      assert.equal((await me(a)).user.instance_admin, false);
      assert.deepEqual(await fingerprint(), before);
    });

    await t.test('every writing endpoint is refused and changes nothing', async () => {
      const before = await fingerprint();
      const all = endpoints((m) => !['GET', 'HEAD', 'OPTIONS'].includes(m));
      assert.ok(all.length > 150, `only ${all.length} writing endpoints found`);
      const open = [];
      for (const [method, p] of all) {
        const url = p.replace(/\{\w+\}/g, '1');
        for (const client of [visitor, app.client()]) {
          const res = await client.request(method, url, { body: {} });
          if (res.status !== 403 || res.data.demo !== true) open.push(`${method} ${p}`);
        }
      }
      assert.deepEqual([...new Set(open)].sort(), [...ALLOWED].sort());
      assert.deepEqual(await fingerprint(), before);
    });

    await t.test('detours are closed too: spelling, upload, sign-in, tokens', async () => {
      for (const url of ['/API/Settings/Profile', '/api/settings/profile/', '/api//settings/profile', '/api/reports/builder/run/../../saved']) {
        assert.notEqual((await visitor.put(url, { name: 'X' })).status, 200, url);
      }
      const form = new FormData();
      form.append('file', new Blob(['x']), 'x.pdf');
      assert.equal((await visitor.request('POST', '/api/attachments', { form })).status, 403);
      for (const email of ['demo@example.org', demoMode.OWNER_EMAIL]) {
        assert.equal((await app.client().post('/api/auth/login', { email, password: 'demo1234' })).status, 403);
      }
      // A regular session, as it would exist without the demo mode, is worth nothing here
      const owner = await db.get('SELECT id, email, token_version FROM users WHERE email=?', demoMode.OWNER_EMAIL);
      const token = require('../../src/auth').signToken(owner);
      assert.equal((await app.client().get('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })).status, 401);
    });

    await t.test('reading changes nothing either, and administration stays closed', async () => {
      const before = await fingerprint();
      const invoice = await db.get("SELECT id, public_token FROM invoices WHERE status='sent' ORDER BY id DESC LIMIT 1");
      const quote = await db.get("SELECT public_token FROM quotes WHERE status='sent' LIMIT 1");
      const failed = [];
      // The limit for expensive requests is tested below
      const limited = [];
      for (const [, p] of endpoints((m) => m === 'GET')) {
        const res = await visitor.get(p.replace('{entity}', 'invoice').replace(/\{\w+\}/g, String(invoice.id)), { raw: true });
        if (res.status >= 500) failed.push(`${p}: ${res.status}`);
        if (res.status === 429) limited.push(p);
        if (/^\/api\/(backups|monitoring|gateways|webhooks|api-tokens|pay)\b/.test(p)) assert.equal(res.status, 403, p);
      }
      assert.deepEqual(failed, []);
      assert.deepEqual(limited, []);
      for (const url of [`invoice/${invoice.public_token}`, `quote/${quote.public_token}`]) {
        const res = await app.client().get(`/api/public/${url}`);
        assert.equal(res.status, 200, url);
        assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
      }
      assert.deepEqual(await fingerprint(), before);
    });

    await t.test('registration, feedback and the like are off for the interface', async () => {
      const { data, headers } = await app.client().get('/api/instance');
      assert.equal(headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.deepEqual(
        { registration: data.registration, setup: data.setup, demo: data.demo, demo_mode: data.demo_mode, offline: data.offline, feedback: data.feedback, demo_links: data.demo_links },
        { registration: false, setup: false, demo: false, demo_mode: true, offline: true, feedback: { mode: 'aus' }, demo_links: { imprint: 'https://example.org/imprint', privacy: '' } },
      );
      assert.equal(data.blocked_text, 'In der Vorführung abgeschaltet. In deiner eigenen Installation geht das.');
      assert.equal(require('../../src/scheduler').start(), null);
    });

    await t.test('no GiroCode, and the archive is intact', async () => {
      const company = await db.get('SELECT * FROM companies');
      const doc = { kind: 'invoice', invoice_type: 'invoice', status: 'sent', balance: 10, number: 'RE-1' };
      assert.equal(require('../../src/girocode').girocode(doc, { ...company, girocode: true }), null);
      const check = await visitor.get('/api/audit/verify?deep=1');
      assert.equal(check.status, 200);
      assert.equal((check.data.data || check.data).ok, true);
    });

    await t.test('every endpoint that renders a PDF or exports data has the tighter limit', () => {
      const costly = endpoints((m) => m === 'GET').map(([, p]) => p).filter((p) => /pdf|xrechnung|export|verify/.test(p) && !/pdf-designs|datev\/check|^\/api\/(public|portal)/.test(p));
      assert.ok(costly.length > 10);
      assert.deepEqual(costly.filter((p) => !demoMode.EXPENSIVE.test(p.replace('/api', '').replace(/\{\w+\}/g, '1'))), []);
    });

    await t.test('limits: new sessions and expensive requests', async () => {
      let last;
      for (let i = 0; i < 31; i++) last = await app.client().get('/demo?lang=en');
      assert.equal(last.status, 429);
      assert.equal(last.data, 'The demo was opened too often. Please try again in a few minutes.');
      assert.equal((await visitor.get('/demo')).status, 302, 'an open session goes on');
      for (let i = 0; i < 41; i++) last = await visitor.get('/api/search?q=web');
      assert.equal(last.status, 429);
      assert.equal((await visitor.get('/api/invoices')).status, 200);
    });

    await t.test('without the switch, a visitor session is worth nothing', async () => {
      process.env.BELEGBAUM_DEMO_MODE = '';
      assert.equal((await visitor.get('/api/auth/me')).status, 401);
      process.env.BELEGBAUM_DEMO_MODE = '1';
      assert.ok(visitor.cookies.has(COOKIE));
      assert.equal((await visitor.get('/api/auth/me')).status, 200);
    });
  } finally {
    await app.close();
  }
});
