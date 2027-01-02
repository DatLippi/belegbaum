'use strict';

/**
 * E2E: after an update from 0.9.0, 0.10.0, 0.11.0 and 0.12.0 every document that an old error touched is named, and nobody else sees a note.
 * The data comes from the real old programs (`scripts/old-version-fixtures.js`); 0.9.0 was never released, its fixture is made with the first
 * public commit (1d97515).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, inviteMember } = require('../helpers/httpApp');
const { read, install } = require('../helpers/oldVersion');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const VERSIONS = ['0.9.0', '0.10.0', '0.11.0', '0.12.0'];
const PASSWORD = 'Muster-Pass-2026';

let app;
let db;
let review;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../../src/db');
  review = require('../../src/updateReview');
});

test.after(async () => {
  if (!app) return;
  // The next test file of this process slot expects an empty database
  await require('../helpers/testDb').reset();
  await app.close();
});

const order = (v) => v.split('.').map((n) => n.padStart(3, '0')).join('.');
const data = async (c, url) => {
  const r = await c.get(`/api${url}`);
  assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.data)}`);
  return r.data.data;
};

/** Everything a business entered. Without the log and the chain, to which the update adds its own entry. */
async function contents(columns) {
  const out = {};
  for (const [table, list] of Object.entries(columns)) {
    out[table] = (await db.all(`SELECT row_to_json(x)::text AS row FROM (SELECT ${list} FROM ${table} ORDER BY id) x`)).map((r) => JSON.stringify(JSON.parse(r.row))); // 0.13 and 0.130000 are the same price
  }
  return out;
}

/** The figures of a report, in a form that has stayed the same since 0.9.0. */
const FIGURES = {
  dashboard: (d) => [d.kpis.totalRevenue, d.kpis.openBalance, d.kpis.overdue, d.kpis.expensesYear, d.kpis.revenueMonth, d.revenueByMonth.map((m) => [m.month, m.revenue, m.expenses]), d.topClients.map((c) => [c.name, c.total])],
  profit_loss: (d) => d.months.map((m) => [m.month, m.revenue, m.expenses]),
  vat: (d) => [d.rows.filter((r) => r.net || r.tax).map((r) => [Number(r.tax_rate), r.net, r.tax]), d.expenseTax],
  open_items: (d) => [d.total, d.buckets],
  sales: (d) => d.rows.filter((r) => r.total || r.paid || r.balance).map((r) => [r.name, r.total, r.paid, r.balance]),
  expenses: (d) => d.rows.map((r) => [r.category, r.total]),
  cash_basis: (d) => [d.totals, d.income.map((r) => [r.code, r.amount]), d.expenses.map((r) => [r.code, r.amount])],
  vat_return: (d) => d.rows.map((r) => [r.code, r.base, r.tax]),
};
const URLS = {
  dashboard: () => '/dashboard',
  profit_loss: (y) => `/reports/profit-loss?year=${y}`,
  vat: (y) => `/reports/tax-summary?from=${y}-01-01&to=${y}-12-31`,
  open_items: () => '/reports/aged-receivables',
  sales: (y) => `/reports/sales-by-client?from=${y}-01-01&to=${y}-12-31`,
  expenses: (y) => `/reports/expenses-by-category?from=${y}-01-01&to=${y}-12-31`,
  cash_basis: (y) => `/reports/cash-basis?year=${y}`,
  vat_return: (y) => `/reports/vat-return?period=${y}-12`,
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const fixedAfter = (id, version) => {
  const c = review.CHECKS.find((x) => x.id === id);
  assert.ok(c, `unknown check ${id}`);
  return order(c.fixed) > order(version);
};

test('every check has a case with the real old error', opts, () => {
  const covered = new Set(VERSIONS.flatMap((v) => read(v).companies.flatMap((c) => Object.keys(c.expect).filter((id) => fixedAfter(id, v)))));
  // Found for everybody who comes from 0.9.0, see below
  covered.add('datev_old');
  assert.deepEqual(review.CHECKS.map((c) => c.id).filter((id) => !covered.has(id)), []);
});

for (const version of VERSIONS) {
  test(`update from ${version}: every document with an old error is named, nothing is converted`, opts, async (t) => {
    const fixture = await install(version);
    // The day on which the old program was used: due dates, the months of the dashboard and recurring templates depend on it
    t.mock.timers.enable({ apis: ['Date'], now: new Date(`${fixture.day}T12:00:00Z`) });
    const columns = Object.fromEntries(['invoices', 'invoice_items', 'products', 'payments', 'expenses', 'bank_transactions', 'time_entries', 'recurring_invoices', 'archive_documents', 'audit_chain']
      .map((name) => [name, Object.keys(fixture.tables[name]?.[0] || { id: 0 })
        // Migration 0049 fills a new column of drafts, which moves their state for the synchronisation
        .filter((c) => c !== 'updated_at').map((c) => `"${c}"`).join(',')]));
    const before = await contents(columns);

    const run = await require('../../src/updateProcedure').update({ ignoreConnections: true });
    assert.equal(run.ok, true, run.fehler);
    assert.ok(run.migrationen.includes('0066_update_review'));

    const after = await contents(columns);
    for (const [table, rows] of Object.entries(before)) {
      const now = new Set(after[table]);
      assert.deepEqual(rows.filter((r) => !now.has(r)), [], `${table} unchanged`);
      // The update adds one link per company to the chain
      if (table !== 'audit_chain') assert.equal(after[table].length, rows.length, table);
    }

    const problems = [];
    // The hashes of the old version cost 300 ms per sign-in
    await db.run('UPDATE users SET password_hash=?', await require('../../src/auth').hashPassword(PASSWORD));
    for (const company of fixture.companies) {
      const c = app.client();
      await c.login(company.email, PASSWORD);
      const d = await data(c, '/reports/update-review');
      const found = Object.fromEntries(d.points.map((p) => [p.id, p.documents.map((x) => x.number)]).sort());
      const expected = Object.fromEntries(Object.entries(company.expect)
        .filter(([id, list]) => fixedAfter(id, version) && (list.length || review.CHECKS.find((x) => x.id === id).general)));
      // Nobody can tell who has passed on a DATEV file from 0.9.0, so everybody with a document is told
      const own = (table) => (fixture.tables[table] || []).some((r) => r.company_id === company.id);
      if (version === '0.9.0' && (own('invoices') || own('expenses'))) expected.datev_old = [];
      const sorted = (o) => Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, [...v].sort()]));
      if (!same(sorted(found), sorted(expected))) problems.push({ company: company.name, found: sorted(found), expected: sorted(expected) });

      // Whatever a report shows differently today, one of the points has to say so
      const named = new Set(d.points.flatMap((p) => p.reports));
      for (const [key, old] of Object.entries(company.reports)) {
        const [name, year] = key.split(' ');
        const now = await data(c, URLS[name](year));
        if (!same(FIGURES[name](old), FIGURES[name](now)) && !named.has(name)) {
          problems.push({ company: company.name, report: key, old: FIGURES[name](old), now: FIGURES[name](now), points: d.points.map((p) => p.id) });
        }
      }
      if (company.name === 'Clean') assert.equal(d.points.filter((p) => p.id !== 'datev_old').length, 0);
      assert.equal((await require('../../src/archive').verify(company.id, { deep: true })).ok, true, company.name);
    }
    assert.deepEqual(problems, []);
  });
}

test('points can be settled and opened again; rights and companies are kept apart', opts, async (t) => {
  const fixture = await install('0.11.0');
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${fixture.day}T12:00:00Z`) });
  assert.equal((await require('../../src/updateProcedure').update({ ignoreConnections: true })).ok, true);
  await db.run('UPDATE users SET password_hash=?', await require('../../src/auth').hashPassword(PASSWORD));
  const signIn = async (name) => {
    const c = app.client();
    await c.login(fixture.companies.find((x) => x.name === name).email, PASSWORD);
    return c;
  };
  const owner = await signIn('Credit notes');
  const other = await signIn('Dunned despite credit note');
  const path = '/api/reports/update-review/credit_notes';
  const all = await data(owner, '/reports/update-review');
  assert.deepEqual(await data(owner, '/reports/update-review/summary'), { total: all.points.length, open: all.points.length });

  assert.equal((await owner.put(path, {})).status, 400);
  assert.equal((await owner.put('/api/reports/update-review/unknown', { done: true })).status, 404);
  const figures = await data(owner, '/reports/aged-receivables');
  assert.equal((await owner.put(path, { done: true })).status, 200);
  assert.equal((await owner.put(path, { done: true })).status, 200, 'settling twice is no error');
  assert.ok((await data(owner, '/reports/update-review')).points.find((p) => p.id === 'credit_notes').done_at);
  assert.equal((await data(owner, '/reports/update-review/summary')).open, all.points.length - 1);
  assert.deepEqual(await data(owner, '/reports/aged-receivables'), figures, 'no figure changes');
  assert.equal((await data(other, '/reports/update-review')).points.find((p) => p.id === 'credit_notes').done_at, null, 'the other company keeps its point');

  // Reading the reports is enough to see the points, settling them needs the write right
  const reader = (await inviteMember(app, owner, { email: 'leser@test.de', role: 'viewer' })).member;
  const seen = await data(reader, '/reports/update-review');
  assert.ok(seen.points.some((p) => p.id === 'credit_notes'));
  assert.equal((await reader.put(path, { done: false })).status, 403);
  const blind = (await inviteMember(app, owner, {
    email: 'ohne@test.de', role: 'viewer', permissions: { invoices: 'none', payments: 'none', expenses: 'none', projects: 'none' },
  })).member;
  const hidden = await data(blind, '/reports/update-review');
  assert.deepEqual([hidden.points, hidden.hidden], [[], all.points.length]);
  assert.deepEqual(await data(blind, '/reports/update-review/summary'), { total: 0, open: 0 });
  // Write right for the reports, but not allowed to see the invoices: no settling of a point nobody showed them
  const partly = (await inviteMember(app, owner, { email: 'teil@test.de', role: 'member', permissions: { invoices: 'none', reports: 'write' } })).member;
  assert.equal((await partly.put(path, { done: false })).status, 404);
  assert.equal((await data(owner, '/reports/update-review/summary')).open, all.points.length - 1);

  assert.equal((await owner.put(path, { done: false })).status, 200);
  assert.equal((await data(owner, '/reports/update-review/summary')).open, all.points.length);
});

test('a bank transaction that was set to "ignore" is settled, whichever of the two it is', opts, async (t) => {
  const fixture = await install('0.11.0');
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${fixture.day}T12:00:00Z`) });
  await db.migrate({ logger: { log: () => {} } });
  const { id } = fixture.companies.find((x) => x.name === 'Bank statements');
  const company = await db.get('SELECT * FROM companies WHERE id=?', id);
  const named = async (check) => ((await review.updateReview(company, () => true)).points.find((p) => p.id === check)?.documents || []).map((x) => x.number);
  assert.deepEqual(await named('bank_twice'), ['Lang', 'Miete Muster']);
  await db.run(`UPDATE bank_transactions SET status='ignored' WHERE id=(SELECT MIN(id) FROM bank_transactions WHERE company_id=? AND counterparty='Miete Muster')`, id);
  assert.deepEqual(await named('bank_twice'), ['Lang']);
  await db.run("UPDATE bank_transactions SET status='ignored' WHERE company_id=? AND counterparty IN ('Ohne Datum','Großkunde')", id);
  assert.deepEqual([await named('bank_date'), await named('bank_amount')], [[], []]);
});

test('a sale linked to its asset only after the update was never in the wrong line', opts, async (t) => {
  const fixture = await install('0.12.0');
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${fixture.day}T12:00:00Z`) });
  await db.migrate({ logger: { log: () => {} } });
  const { id } = fixture.companies.find((x) => x.name === 'Deposit for a sold asset paid back');
  const company = await db.get('SELECT * FROM companies WHERE id=?', id);
  const named = async () => (await review.updateReview(company, () => true)).points.some((p) => p.id === 'asset_deposit_refund');
  assert.equal(await named(), true);
  const assets = require('../../src/assets');
  const [asset] = await assets.load(id);
  const sale = { disposed_on: asset.disposed_on, disposal_kind: 'sold', disposal_invoice_id: asset.disposal_invoice_id };
  await assets.update(id, null, asset.id, { disposed_on: null });
  assert.equal(await named(), false, 'no longer sold');
  await assets.update(id, null, asset.id, sale);
  assert.equal(await named(), true, 'linked before the update as well');
  await assets.remove(id, null, asset.id);
  const later = await assets.create(id, null, { name: 'Kamera', kind: 'office', method: 'linear', acquired_on: '2025-01-15', cost: 1200, useful_life: 3 });
  await assets.update(id, null, later.id, sale);
  assert.equal(await named(), false);
});

test('a credited deposit on a final invoice: named as a draft too, settled once one of the two documents is cancelled', opts, async () => {
  const fixture = await install('0.12.0');
  await db.migrate({ logger: { log: () => {} } });
  const { id } = fixture.companies.find((x) => x.name === 'Deposit for a sold asset paid back');
  const company = await db.get('SELECT * FROM companies WHERE id=?', id);
  const named = async () => (await review.updateReview(company, () => true)).points.some((p) => p.id === 'deposit_credited');
  const final = (status) => db.run('UPDATE invoices SET status=? WHERE company_id=? AND id=(SELECT deposit_applied_to FROM invoices WHERE company_id=? AND is_deposit)', status, id, id);
  const credit = (status) => db.run("UPDATE invoices SET status=? WHERE company_id=? AND invoice_type='credit'", status, id);
  assert.equal(await named(), true);
  await final('draft');
  assert.equal(await named(), true);
  await final('cancelled');
  assert.equal(await named(), false);
  await final('sent');
  for (const status of ['draft', 'cancelled']) {
    await credit(status);
    assert.equal(await named(), false, `credit note ${status}`);
  }
  // Credited in part: right as soon as only the rest is deducted
  await credit('sent');
  await db.run("UPDATE invoices SET subtotal=50 WHERE company_id=? AND invoice_type='credit'", id);
  assert.equal(await named(), true);
  await db.run('UPDATE invoice_items SET line_total=-150 WHERE deposit_invoice_id IN (SELECT id FROM invoices WHERE company_id=?)', id);
  assert.equal(await named(), false);
});

test('a new installation and a new company see nothing, whatever they record', opts, async () => {
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'neu@test.de', companyName: 'Neu GmbH' });
  const c = app.client();
  await c.login('neu@test.de');
  const client = (await c.post('/api/clients', { name: 'Kunde Muster' })).data.data;
  const item = { description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 };
  const inv = (await c.post('/api/invoices', { client_id: client.id, items: [item], discount: 10, status: 'sent' })).data.data;
  assert.equal((await c.post('/api/invoices', { client_id: client.id, items: [item], currency: 'USD', status: 'sent' })).status, 201);
  assert.equal((await c.post(`/api/invoices/${inv.id}/credit`, {})).status, 201);
  assert.deepEqual(await data(c, '/reports/update-review'), { points: [], open: 0, hidden: 0 });
});
