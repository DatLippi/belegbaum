'use strict';

/**
 * Generates `test/fixtures/old-versions/<version>.json.gz`: the data that earlier versions leave behind, with their errors, and what their
 * reports showed. Used by `test/integration/http-update-review.integration.test.js`.
 *
 *   BELEGBAUM_ADMIN_PSQL="psql -d postgres" node scripts/old-version-fixtures.js [version …]
 *
 * The old programs run on DAY, whatever the date is today: a few cases need a payment in the month of the invoice. Node and the database
 * (a `now()` of its own in the temporary database) are set back by the same time.
 *
 * For each version the code of that time is unpacked from the Git history into a temporary folder and started with a database of its own.
 * Then `scenarios.js` works with it over the API, one company per error. Version 0.9.0 was never released: its fixture comes from the first
 * public commit. No PDF is archived, it would only make the files large.
 *
 * Only needed again when a scenario is added.
 */
const { execSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Client } = require('pg');
const { businessToday, addDays } = require('../src/utils');

const DAY = '2026-12-30';
const noon = (iso) => Date.parse(`${iso}T12:00:00Z`);
/** Whole days between DAY and today, so the time of day stays the same. */
const SHIFT = noon(businessToday()) - noon(DAY);
/** Runs before the program: every `new Date()` and `Date.now()` is SHIFT earlier. */
const CLOCK = `const Real = Date;
globalThis.Date = class extends Real {
  constructor(...args) { super(...(args.length ? args : [Real.now() - ${SHIFT}])); }
  static now() { return Real.now() - ${SHIFT}; }
};`;
// This script too: the scenarios count their days from today
new Function(CLOCK)();

const { SCENARIOS } = require('../test/fixtures/old-versions/scenarios');

const VERSIONS = { '0.9.0': '1d97515', '0.10.0': 'v0.10.0', '0.11.0': 'v0.11.0', '0.12.0': 'v0.12.0' };
const ROOT = path.join(__dirname, '..');
const TARGET = path.join(ROOT, 'test/fixtures/old-versions');
const PASSWORD = 'Muster-Pass-2026';
const ADMIN = process.env.BELEGBAUM_ADMIN_PSQL || 'sudo -u postgres psql';

const order = (v) => v.split('.').map((n) => n.padStart(3, '0')).join('.');
const older = (a, b) => order(a) < order(b);
const admin = (sql) => execSync(`${ADMIN} -v ON_ERROR_STOP=1 -q -c "${sql}"`, { stdio: ['ignore', 'ignore', 'inherit'] });

/** The reports whose figures the test compares before and after the update. */
const REPORTS = {
  dashboard: () => '/dashboard',
  profit_loss: (year) => `/reports/profit-loss?year=${year}`,
  vat: (year) => `/reports/tax-summary?from=${year}-01-01&to=${year}-12-31`,
  open_items: () => '/reports/aged-receivables',
  sales: (year) => `/reports/sales-by-client?from=${year}-01-01&to=${year}-12-31`,
  expenses: (year) => `/reports/expenses-by-category?from=${year}-01-01&to=${year}-12-31`,
  cash_basis: (year) => `/reports/cash-basis?year=${year}`,
  vat_return: (year) => `/reports/vat-return?period=${year}-12`,
};

/** One business at the old program. */
class Business {
  constructor(version, sql, base) {
    this.version = version;
    this.base = base;
    this.pg = sql;
    this.today = businessToday();
    this.cookie = '';
  }

  before(version) { return older(this.version, version); }
  day(n) { return addDays(this.today, n); }
  german(iso) { return iso.split('-').reverse().join('.'); }

  async request(method, url, body, form) {
    const headers = { ...(this.cookie ? { cookie: this.cookie } : {}), ...(form ? {} : { 'content-type': 'application/json' }) };
    const res = await fetch(this.base + url, { method, headers, body: form || (method === 'GET' ? undefined : JSON.stringify(body || {})) });
    const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
    if (set.length) this.cookie = set.join('; ');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`${method} ${url}: ${res.status} ${JSON.stringify(data)}`), { status: res.status });
    return 'data' in data ? data.data : data;
  }

  get(url) { return this.request('GET', url); }
  post(url, body) { return this.request('POST', url, body); }
  put(url, body) { return this.request('PUT', url, body); }
  del(url) { return this.request('DELETE', url); }

  async start(name, index) {
    this.email = `fixture-${index}@example.org`;
    await this.post('/auth/register', { email: this.email, password: PASSWORD, name: 'Muster', company_name: name });
    this.companyId = (await this.pg.query('SELECT max(id) AS id FROM companies')).rows[0].id;
    await this.put('/settings/company', { payment_prefix: 'ZA-', payment_number_pattern: '{prefix}{SEQ}' });
  }

  sql(text) { return this.pg.query(text.replace('?', '$1'), [this.companyId]); }
  client(name, extra = {}) { return this.post('/clients', { name, email: 'kunde@example.org', country: 'Deutschland', ...extra }); }

  async invoice(items, extra = {}) {
    const client_id = extra.client_id || (await this.client('Kunde Muster')).id;
    return this.post('/invoices', { status: 'sent', invoice_date: this.today, due_date: this.day(14), service_from: this.today, service_to: this.today, ...extra, client_id, items });
  }

  status(inv, status) { return this.post(`/invoices/${inv.id}/status`, { status }); }

  async credit(inv) {
    const credit = await this.post(`/invoices/${inv.id}/credit`, {});
    await this.status(credit, 'sent');
    return credit;
  }

  async deposit(items, amount, due_date = this.day(14), clientExtra = {}) {
    const client = await this.client('Bauherr Muster', clientExtra);
    const quote = await this.post('/quotes', { client_id: client.id, items });
    const dep = await this.post(`/quotes/${quote.id}/deposit`, { amount });
    await this.put(`/invoices/${dep.id}`, { client_id: client.id, due_date, invoice_date: this.today, items: dep.items });
    await this.status(dep, 'sent');
    return dep;
  }

  async pay(inv, amount, extra = {}) {
    const r = await this.post('/payments', { client_id: inv.client_id, invoice_id: inv.id, amount, payment_date: this.today, ...extra });
    return r.payment_id;
  }

  payClient(client, amount) { return this.post('/payments', { client_id: client.id, amount, payment_date: this.today }); }
  expense(data) { return this.post('/expenses', { expense_date: this.today, ...data }); }

  async dun(inv, fee) {
    await this.put('/dunning/levels', { levels: [{ level: 1, days_after_due: 1, fee }] });
    await this.post(`/dunning/invoice/${inv.id}`, {});
  }

  /** A second level after `dun()`, without a fee of its own. */
  async dunAgain(inv) {
    await this.put('/dunning/levels', { levels: [{ level: 1, days_after_due: 1, fee: 5 }, { level: 2, days_after_due: 20, fee: 0 }] });
    await this.post(`/dunning/invoice/${inv.id}`, {});
  }

  importCsv(kind, csv) { return this.post(`/import/${kind}`, { csv }); }

  async reports() {
    const out = {};
    for (const [name, url] of Object.entries(REPORTS)) {
      for (const year of ['dashboard', 'open_items'].includes(name) ? [''] : ['2025', '2026']) {
        try {
          out[year ? `${name} ${year}` : name] = await this.get(url(year));
        } catch (e) {
          // Not there yet or switched off
          if (![400, 403, 404, 409].includes(e.status)) throw e;
        }
      }
    }
    return out;
  }
}

async function dump(pg) {
  const tables = {};
  const names = (await pg.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1")).rows;
  for (const { table_name: name } of names) {
    const rows = (await pg.query(`SELECT to_json(t)::text AS row FROM ${name} t`)).rows.map((r) => JSON.parse(r.row));
    if (rows.length) tables[name] = rows;
  }
  // One-time state of the server, nothing a business entered
  for (const name of ['login_throttle', 'revoked_sessions', 'app_sessions', 'user_tokens', 'error_events']) delete tables[name];
  return tables;
}

async function generate(version) {
  // Own database and port, so that all versions can run at the same time
  const DB = `belegbaum_old_version_${version.replace(/\./g, '_')}`;
  const PORT = 3990 + Object.keys(VERSIONS).indexOf(version);
  const base = `http://127.0.0.1:${PORT}/api`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-old-'));
  execSync(`git archive ${VERSIONS[version]} src public package.json | tar x -C ${dir}`, { cwd: ROOT, shell: '/bin/bash' });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  fs.appendFileSync(path.join(dir, 'src/pdfService.js'), "\nfor (const k of Object.keys(module.exports)) if (/^generate/.test(k)) module.exports[k] = async () => { throw new Error('no PDF in fixtures'); };\n");
  admin(`DROP DATABASE IF EXISTS ${DB}`);
  admin(`CREATE DATABASE ${DB} OWNER ${process.env.PGUSER || 'belegbaum'}`);
  const clock = path.join(dir, 'clock.js');
  fs.writeFileSync(clock, CLOCK);
  const env = {
    ...process.env, NODE_OPTIONS: `--require ${clock}`, PGDATABASE: DB, PORT: String(PORT), PGTZ: 'UTC', BELEGBAUM_SCHEDULER: '0', BELEGBAUM_SECRET: 'fixture', BELEGBAUM_RATELIMIT_MAX: '100000',
    BELEGBAUM_RATELIMIT_AUTH_MAX: '100000', BELEGBAUM_RATELIMIT_PUBLIC_MAX: '100000', BELEGBAUM_BACKUP_DIR: path.join(dir, 'b'), BELEGBAUM_UPLOAD_DIR: path.join(dir, 'u'),
  };
  // The tables take their default from here, because `public` comes before the catalog
  const owner = new Client({ database: DB });
  await owner.connect();
  await owner.query(`CREATE FUNCTION public.now() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT pg_catalog.now() - interval ''${SHIFT} milliseconds'''`);
  await owner.query(`ALTER DATABASE ${DB} SET search_path = public, pg_catalog`);
  await owner.end();
  execSync('node src/db.js migrate', { cwd: dir, env, stdio: 'ignore' });
  const server = spawn('node', ['src/server.js'], { cwd: dir, env, stdio: ['ignore', 'ignore', 'inherit'] });
  const pg = new Client({ database: DB });
  await pg.connect();
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break;
      if (i > 60) throw new Error('The old version does not start');
      await new Promise((r) => { setTimeout(r, 500); });
    }
    const companies = [];
    for (const [i, s] of SCENARIOS.entries()) {
      if ((s.since && older(version, s.since)) || (s.until && older(s.until, version))) continue;
      const b = new Business(version, pg, base);
      await b.start(s.name, i);
      const expect = await s.run(b).catch((e) => { throw new Error(`${version}, ${s.name}: ${e.message}`); });
      companies.push({ name: s.name, id: b.companyId, email: b.email, expect: Object.fromEntries(Object.entries(expect).filter(([, v]) => v)), reports: await b.reports() });
    }
    const migrations = (await pg.query('SELECT id FROM schema_migrations ORDER BY id')).rows.map((r) => r.id);
    const fixture = { version, commit: VERSIONS[version], day: businessToday(), migrations, companies, tables: await dump(pg) };
    const file = path.join(TARGET, `${version}.json.gz`);
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(fixture), { level: 9 }));
    console.log(`${version}: ${companies.length} companies, ${Math.round(fs.statSync(file).size / 1024)} KB`);
  } finally {
    await pg.end();
    server.kill();
    await new Promise((r) => { server.once('exit', r); });
    admin(`DROP DATABASE IF EXISTS ${DB}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const wanted = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(VERSIONS);
const unknown = wanted.find((v) => !VERSIONS[v]);
(unknown ? Promise.reject(new Error(`Unknown version: ${unknown}`)) : Promise.all(wanted.map(generate))).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
