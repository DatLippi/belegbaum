'use strict';

/**
 * Helfer für HTTP-E2E-Tests: startet die echte Express-App auf einem freien Port
 * gegen die Test-Datenbank und bietet einen kleinen HTTP-Client mit Cookie-Jar.
 *
 * Beim Laden passiert bewusst nichts (`node --test` führt auch Dateien unter
 * `test/helpers` aus). Env und Server werden erst in `startApp()` vorbereitet.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ADMIN_EMAIL = 'admin@test.de';
const METRICS_TOKEN = 'test-metrics-token';
const PASSWORD = 'geheim123';

/** Einfacher HTTP-Client mit Cookie-Jar (Set-Cookie → Cookie-Header). */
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

  /** Meldet an; wirft bei Fehlschlag, damit Tests klar abbrechen. */
  async login(email, password = PASSWORD, extra = {}) {
    const res = await this.post('/api/auth/login', { email, password, ...extra });
    if (res.status !== 200) throw new Error(`Login ${email} fehlgeschlagen: ${res.status} ${JSON.stringify(res.data)}`);
    return res;
  }
}

/**
 * Bereitet die Test-Umgebung vor und startet die App auf Port 0.
 * Muss vor jedem anderen `require` von `src/*` aufgerufen werden.
 */
async function startApp(env = {}) {
  const testDb = require('./testDb'); // setzt PGDATABASE, bevor src/db.js geladen wird
  // Punkt-Ordner mit Absicht: Dateiauslieferung muss auch unter ~/.local, ~/.belegbaum o. ä. funktionieren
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
 * Legt einen Benutzer an – mit eigener Firma (Owner) oder als Mitglied einer
 * bestehenden Firma (`companyId` + `role`).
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
 * Neues Team-Mitglied wie in der Anwendung: einladen (`POST /api/companies/users`), dann legt die eingeladene Person
 * ihr Konto über den Link selbst an (`POST /api/auth/invite/register`). Liefert die Antworten, die angemeldete
 * Sitzung des neuen Mitglieds und seine Benutzer-ID.
 * @param {{ client: () => any }} app
 * @param {any} inviter angemeldeter Eigentümer/Admin
 * @param {{ email: string, role?: string, permissions?: Record<string, string>, password?: string, name?: string }} member
 */
async function inviteMember(app, inviter, { email, role = 'member', permissions, password = PASSWORD, name = '' }) {
  const invite = await inviter.post('/api/companies/users', { email, role, permissions });
  if (invite.status !== 202 || !invite.data.data.link) return { invite, joined: null, member: null, id: null };
  const token = invite.data.data.link.split('/invite/')[1];
  const member = app.client();
  const joined = await member.post('/api/auth/invite/register', { token, password, name });
  return { invite, joined, member, id: joined.data && joined.data.data ? joined.data.data.user.id : null };
}

module.exports = { startApp, seedUser, inviteMember, HttpClient, ADMIN_EMAIL, METRICS_TOKEN, PASSWORD };
