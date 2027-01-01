'use strict';

/**
 * Helper for HTTP E2E tests: starts the real Express app on a free port
 * against the test database and offers a small HTTP client with a cookie jar.
 *
 * Deliberately nothing happens on loading (`node --test` also runs files under
 * `test/helpers`). Env and server are only prepared in `startApp()`.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ADMIN_EMAIL = 'admin@test.de';
const METRICS_TOKEN = 'test-metrics-token';
const PASSWORD = 'geheim123';

/** Simple HTTP client with a cookie jar (Set-Cookie → Cookie header). */
class HttpClient {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
    this.headers = {};
  }

  async request(method, url, { body = undefined, headers = {}, form = undefined, raw = false } = {}) {
    const h = /** @type {Record<string, string>} */ ({ ...this.headers, ...headers });
    if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + url, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1);
      if (!value || /expires=Thu, 01 Jan 1970/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const ct = res.headers.get('content-type') || '';
    let data;
    if (raw) data = Buffer.from(await res.arrayBuffer());
    else if (ct.includes('application/json')) data = await res.json();
    else data = await res.text();
    return { status: res.status, headers: res.headers, data };
  }

  get(url, opts = {}) {
    return this.request('GET', url, opts);
  }
  post(url, body = {}, opts = {}) {
    return this.request('POST', url, { ...opts, body });
  }
  put(url, body = {}, opts = {}) {
    return this.request('PUT', url, { ...opts, body });
  }
  del(url, opts = {}) {
    return this.request('DELETE', url, opts);
  }

  /** Signs in; throws on failure, so that tests abort clearly. */
  async login(email, password = PASSWORD, extra = {}) {
    const res = await this.post('/api/auth/login', { email, password, ...extra });
    if (res.status !== 200) throw new Error(`Sign-in of ${email} failed: ${res.status} ${JSON.stringify(res.data)}`);
    return res;
  }
}

/**
 * Prepares the test environment and starts the app on port 0.
 * Must be called before any other `require` of `src/*`.
 */
async function startApp(env = {}) {
  const testDb = require('./testDb'); // sets PGDATABASE before src/db.js is loaded
  // A dot folder on purpose: file delivery must also work under ~/.local, ~/.belegbaum and the like
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '.belegbaum-e2e-'));
  Object.assign(process.env, {
    BELEGBAUM_SCHEDULER: '0',
    BELEGBAUM_RATELIMIT_AUTH_MAX: '10000',
    BELEGBAUM_RATELIMIT_MAX: '10000',
    BELEGBAUM_RATELIMIT_PUBLIC_MAX: '10000',
    BELEGBAUM_BACKUP_DIR: path.join(tmpDir, 'backups'),
    BELEGBAUM_UPLOAD_DIR: path.join(tmpDir, 'uploads'),
    BELEGBAUM_ADMIN_EMAILS: ADMIN_EMAIL,
    BELEGBAUM_METRICS_TOKEN: METRICS_TOKEN,
    ...env,
  });
  await testDb.init();
  const { app } = require('../../src/server');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = /** @type {import('net').AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    tmpDir,
    client: () => new HttpClient(base),
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await require('../../src/security').throttle.flush();
      await testDb.db.pool.end();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

/**
 * Creates a user – with their own company (owner) or as a member of an
 * existing company (`companyId` + `role`).
 */
async function seedUser({ email, password = PASSWORD, name = '', companyId = null, role = 'owner', companyName = 'Test GmbH' }) {
  const { db } = require('./testDb');
  const { hashPassword } = require('../../src/auth');
  const u = await db.run('INSERT INTO users (email, password_hash, name, email_verified_at) VALUES (?,?,?,now())', email, await hashPassword(password), name || email);
  let cid = companyId;
  if (!cid) {
    const c = await db.run(
      'INSERT INTO companies (user_id, name, email, currency) VALUES (?,?,?,?)',
      u.lastInsertRowid,
      companyName,
      email,
      'EUR'
    );
    cid = c.lastInsertRowid;
  }
  await db.run('INSERT INTO company_users (company_id, user_id, role) VALUES (?,?,?)', cid, u.lastInsertRowid, companyId ? role : 'owner');
  return {
    user: await db.get('SELECT * FROM users WHERE id=?', u.lastInsertRowid),
    company: await db.get('SELECT * FROM companies WHERE id=?', cid),
  };
}

/**
 * New team member as in the application: invite (`POST /api/companies/users`), then the invited person creates their
 * account themselves via the link (`POST /api/auth/invite/register`). Returns the responses, the signed-in
 * session of the new member and their user ID.
 * @param {{ client: () => any }} app
 * @param {any} inviter signed-in owner/admin
 * @param {{ email: string, role?: string, permissions?: Record<string, string>, password?: string, name?: string }}
 *   member
 */
async function inviteMember(app, inviter, { email, role = 'member', permissions, password = PASSWORD, name = '' }) {
  const invite = await inviter.post('/api/companies/users', { email, role, permissions });
  if (invite.status !== 202 || !invite.data.data.link) return { invite, joined: null, member: null, id: null };
  const token = invite.data.data.link.split('/invite/')[1];
  const member = app.client();
  const joined = await member.post('/api/auth/invite/register', { token, password, name });
  return { invite, joined, member, id: joined.data && joined.data.data ? joined.data.data.user.id : null };
}

/**
 * Stops the clock for one test, in the test and in the server, which runs in the same process. One-time codes change every 30 seconds: without
 * this, a change between two codes of a test puts one of them outside the tolerance or before a code that was already used.
 * @param {import('node:test').TestContext} t
 */
const holdClock = (t) => t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

module.exports = { startApp, holdClock, seedUser, inviteMember, HttpClient, ADMIN_EMAIL, METRICS_TOKEN, PASSWORD };
