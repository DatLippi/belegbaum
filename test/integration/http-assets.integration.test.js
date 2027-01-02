'use strict';

/**
 * E2E: asset register (src/assets.js): switch, tenants, rights, the link to the expense, sale on an invoice, period lock, log.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let db;
let companyId;
let client;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../../src/db');
  companyId = (await seedUser({ email: 'asset-a@test.de', companyName: 'Anlage A' })).company.id;
  await seedUser({ email: 'asset-b@test.de', companyName: 'Anlage B' });
  a = app.client();
  await a.login('asset-a@test.de');
  b = app.client();
  await b.login('asset-b@test.de');
  client = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const refused = (res, status, pattern) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  if (pattern) assert.match(res.data.error, pattern);
};
const input = (extra = {}) => ({ name: 'Notebook', kind: 'office', method: 'linear', acquired_on: '2025-01-15', cost: 1200, useful_life: 3, ...extra });
const expense = async (body) => ok(await a.post('/api/expenses', { amount: 1428, tax_amount: 228, category: 'Bürobedarf', expense_date: '2025-01-15', payment_date: '2025-01-15', ...body }), 201);
const creditOf = async (id) => {
  const credit = ok(await a.post(`/api/invoices/${id}/credit`, {}), 201);
  ok(await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  return credit;
};
const report = async (year) => ok(await a.get(`/api/reports/cash-basis?year=${year}`));
const amounts = (rows) => Object.fromEntries(rows.map((r) => [r.code, r.amount]));

test('off by default; the switch turns it on for this company only', opts, async () => {
  refused(await a.get('/api/assets'), 409);
  refused(await a.post('/api/assets', input()), 409);
  ok(await a.put('/api/settings/company', { asset_register: true, cash_basis_report: true }));
  assert.deepEqual(ok(await a.get('/api/assets')).assets, []);
  refused(await b.get('/api/assets'), 409);
  refused(await a.get('/api/assets?year=25'), 400);
});

test('expense and asset: depreciation replaces the purchase, the pair stays consistent', opts, async () => {
  const e = await expense({ vendor: 'Technikladen' });
  assert.deepEqual(amounts((await report(2025)).expenses), { 229: 1200, 185: 228 });
  const candidate = ok(await a.get('/api/assets/candidates')).find((c) => c.id === e.id);
  assert.deepEqual([candidate.available, candidate.vat_included], [1200, 0]);

  const asset = ok(await a.post('/api/assets', input({ expense_id: e.id })), 201);
  assert.equal(asset.expense_vendor, 'Technikladen');
  assert.deepEqual(asset.schedule.rows.map((r) => r.depreciation), [400, 400, 400]);
  assert.deepEqual(amounts((await report(2025)).expenses), { 130: 400, 185: 228 });
  assert.deepEqual(amounts((await report(2026)).expenses), { 130: 400 });
  assert.equal(ok(await a.get('/api/assets/candidates')).length, 0);
  assert.equal(ok(await a.get(`/api/assets/candidates?include=${e.id}`)).length, 1);

  // Neither side may lose the other
  refused(await a.del(`/api/expenses/${e.id}`), 409, /Notebook/);
  refused(await a.put(`/api/expenses/${e.id}`, { amount: 500, tax_amount: 0 }), 409);
  refused(await a.put(`/api/expenses/${e.id}`, { currency: 'USD' }), 409);
  assert.equal((await db.get('SELECT amount FROM expenses WHERE id=?', e.id)).amount, 1428);
  ok(await a.put(`/api/expenses/${e.id}`, { notes: 'Garantie bis 2027' }));
  refused(await a.post('/api/assets', input({ name: 'Zweites', cost: 0.01, expense_id: e.id })), 409);
  refused(await a.put(`/api/assets/${asset.id}`, { cost: 1200.01 }), 409);

  // Switched off: the purchase counts in full again
  ok(await a.put('/api/settings/company', { asset_register: false }));
  assert.deepEqual(amounts((await report(2025)).expenses), { 229: 1200, 185: 228 });
  ok(await a.put('/api/settings/company', { asset_register: true }));

  ok(await a.del(`/api/assets/${asset.id}`));
  ok(await a.del(`/api/expenses/${e.id}`));
});

test('preview calculates without saving; wrong input is refused in the language of the user', opts, async () => {
  const p = ok(await a.post('/api/assets/preview', input({ method: 'declining', acquired_on: '2026-01-01', cost: 10000, useful_life: 10 })));
  assert.equal(p.rate, 0.3);
  assert.equal(p.rows[0].depreciation, 3000);
  assert.equal(ok(await a.get('/api/assets')).assets.length, 0);
  refused(await a.post('/api/assets', input({ method: 'immediate', useful_life: null })), 400, /800 € netto/);
});

test('other tenants: neither the assets nor their expenses and invoices', opts, async () => {
  ok(await b.put('/api/settings/company', { asset_register: true }));
  const mine = ok(await a.post('/api/assets', input()), 201);
  const e = await expense({});
  for (const res of [await b.get(`/api/assets/${mine.id}`), await b.put(`/api/assets/${mine.id}`, { name: 'X' }), await b.del(`/api/assets/${mine.id}`)]) assert.equal(res.status, 404);
  assert.deepEqual(ok(await b.get('/api/assets')).assets, []);
  refused(await b.post('/api/assets', input({ expense_id: e.id })), 400);
  assert.deepEqual(ok(await b.get(`/api/assets/candidates?include=${e.id}`)), []);
  const inv = ok(await a.post('/api/invoices', { client_id: client, items: [{ description: 'x', quantity: 1, unit_price: 1, tax_rate: 19 }] }), 201);
  refused(await b.post('/api/assets', input({ disposed_on: '2026-01-01', disposal_kind: 'sold', disposal_invoice_id: inv.id })), 400);
  ok(await a.del(`/api/assets/${mine.id}`));
  ok(await a.del(`/api/expenses/${e.id}`));
});

test('rights: the module "expenses" decides', opts, async () => {
  await db.run(`UPDATE company_users SET role='member', permissions='{"expenses":"read"}'::jsonb WHERE company_id=?`, companyId);
  try {
    assert.equal((await a.get('/api/assets')).status, 200);
    assert.equal((await a.post('/api/assets', input())).status, 403);
    await db.run(`UPDATE company_users SET permissions='{"expenses":"none"}'::jsonb WHERE company_id=?`, companyId);
    assert.equal((await a.get('/api/assets')).status, 403);
  } finally {
    await db.run(`UPDATE company_users SET role='owner', permissions=NULL WHERE company_id=?`, companyId);
  }
});

test('collective item or full deduction: one choice for all assets of a year', opts, async () => {
  const pool = ok(await a.post('/api/assets', input({ name: 'Stuhl', method: 'pool', cost: 500 })), 201);
  refused(await a.post('/api/assets', input({ name: 'Tisch', method: 'immediate', cost: 400 })), 409, /Stuhl/);
  const cheap = ok(await a.post('/api/assets', input({ name: 'Lampe', method: 'immediate', cost: 250 })), 201);
  const later = ok(await a.post('/api/assets', input({ name: 'Tisch', method: 'immediate', cost: 400, acquired_on: '2026-02-01' })), 201);
  refused(await a.put(`/api/assets/${later.id}`, { acquired_on: '2025-02-01' }), 409);
  for (const x of [pool, cheap, later]) ok(await a.del(`/api/assets/${x.id}`));
});

test('sale on an invoice: proceeds in the line for sold assets', opts, async () => {
  const asset = ok(await a.post('/api/assets', input()), 201);
  const inv = ok(await a.post('/api/invoices', { client_id: client, status: 'sent', invoice_date: '2026-03-10', items: [{ description: 'Notebook gebraucht', quantity: 1, unit_price: 500, tax_rate: 19 }] }), 201);
  ok(await a.post('/api/payments', { client_id: client, invoice_id: inv.id, amount: 595, payment_date: '2026-03-12' }), 201);
  assert.deepEqual(amounts((await report(2026)).income), { 112: 500, 140: 95 });
  const sold = ok(await a.put(`/api/assets/${asset.id}`, { disposed_on: '2026-03-10', disposal_kind: 'sold', disposal_invoice_id: inv.id }));
  assert.equal(sold.disposal_invoice_number, inv.number);
  const r = await report(2026);
  assert.deepEqual(amounts(r.income), { 140: 95, 102: 500 });
  assert.deepEqual(amounts(r.expenses), { 130: 100, 135: 700 });
  // Back in use: the fields of the sale go with the date
  const back = ok(await a.put(`/api/assets/${asset.id}`, { disposed_on: null }));
  assert.deepEqual([back.disposed_on, back.disposal_kind, back.disposal_invoice_id], [null, null, null]);
  ok(await a.del(`/api/assets/${asset.id}`));
});

test('sale: credit note and deposit follow the invoice, a draft is refused', opts, async () => {
  const asset = ok(await a.post('/api/assets', input()), 201);
  const items = [{ description: 'Notebook gebraucht', quantity: 1, unit_price: 500, tax_rate: 19 }];
  const draft = ok(await a.post('/api/invoices', { client_id: client, invoice_date: '2026-04-10', items }), 201);
  const sale = (id) => ({ disposed_on: '2026-04-10', disposal_kind: 'sold', disposal_invoice_id: id });
  refused(await a.put(`/api/assets/${asset.id}`, sale(draft.id)), 400);
  const inv = ok(await a.post('/api/invoices', { client_id: client, status: 'sent', invoice_date: '2026-04-10', items }), 201);
  const before = amounts((await report(2026)).income);
  ok(await a.put(`/api/assets/${asset.id}`, sale(inv.id)));
  const pay = async (id, amount) => ok(await a.post('/api/payments', { client_id: client, invoice_id: id, amount, payment_date: '2026-04-12' }), 201);
  await pay(inv.id, 595);
  // Only the links count here, how they come about is tested with the invoices
  const other = ok(await a.post('/api/invoices', { client_id: client, status: 'sent', invoice_date: '2026-04-01', items }), 201);
  await db.run('UPDATE invoices SET deposit_applied_to=? WHERE id=?', inv.id, other.id);
  await pay(other.id, 595);
  const income = amounts((await report(2026)).income);
  assert.equal(income[102], 1000);
  assert.equal(income[112], before[112]);
  // The deposit was credited and paid back
  await db.run('UPDATE invoices SET deposit_applied_to=NULL WHERE id=?', other.id);
  await pay((await creditOf(other.id)).id, 595);
  await db.run('UPDATE invoices SET deposit_applied_to=? WHERE id=?', inv.id, other.id);
  const refunded = amounts((await report(2026)).income);
  assert.deepEqual([refunded[102], refunded[112]], [500, before[112]]);
  const credited = ok(await a.post('/api/invoices', { client_id: client, status: 'sent', invoice_date: '2026-04-01', items }), 201);
  await pay(credited.id, 595);
  await db.run('UPDATE invoices SET credit_for_invoice_id=? WHERE id=?', inv.id, credited.id);
  assert.equal(amounts((await report(2026)).income)[102], 1000);
  ok(await a.del(`/api/assets/${asset.id}`));
});

test('invoice of the sale: linking it and its number need the right for invoices', opts, async () => {
  const asset = ok(await a.post('/api/assets', input()), 201);
  const inv = ok(await a.post('/api/invoices', { client_id: client, status: 'sent', invoice_date: '2026-03-10', items: [{ description: 'X', quantity: 1, unit_price: 5, tax_rate: 19 }] }), 201);
  const sale = { disposed_on: '2026-03-10', disposal_kind: 'sold', disposal_invoice_id: inv.id };
  const role = (permissions) => db.run("UPDATE company_users SET role='member', permissions=?::jsonb WHERE company_id=?", JSON.stringify(permissions), companyId);
  const before = await db.get('SELECT role, permissions FROM company_users WHERE company_id=?', companyId);
  try {
    await role({ expenses: 'write', invoices: 'none' });
    refused(await a.put(`/api/assets/${asset.id}`, sale), 403);
    refused(await a.post('/api/assets', input(sale)), 403);
    await role({ expenses: 'write', invoices: 'read' });
    assert.equal(ok(await a.put(`/api/assets/${asset.id}`, sale)).disposal_invoice_number, inv.number);
    await role({ expenses: 'write', invoices: 'none' });
    assert.equal(ok(await a.put(`/api/assets/${asset.id}`, { ...sale, notes: 'X' })).disposal_invoice_number, null);
    assert.equal(ok(await a.get('/api/assets?year=2026')).assets.find((x) => x.id === asset.id).disposal_invoice_number, null);
  } finally {
    await db.run('UPDATE company_users SET role=?, permissions=?::jsonb WHERE company_id=?', before.role, before.permissions && JSON.stringify(before.permissions), companyId);
  }
  ok(await a.del(`/api/assets/${asset.id}`));
});

test('settings: what an expense costs cannot drop below its asset; the switch is logged and explains itself', opts, async () => {
  const settings = (body) => a.put('/api/settings/company', body);
  ok(await settings({ small_business: true }));
  const e = await expense({});
  const asset = ok(await a.post('/api/assets', input({ cost: 1428, vat_included: 228, expense_id: e.id })), 201);
  refused(await settings({ small_business: false }), 409, /Notebook/);
  refused(await settings({ currency: 'CHF' }), 409, /Notebook/);
  ok(await settings({ asset_register: false }));
  refused(await a.del(`/api/expenses/${e.id}`), 409, /ausgeschaltet/);
  ok(await settings({ asset_register: true }));
  ok(await a.put(`/api/assets/${asset.id}`, { cost: 1200, vat_included: 0 }));
  ok(await settings({ small_business: false }));
  ok(await a.del(`/api/assets/${asset.id}`));
  ok(await a.del(`/api/expenses/${e.id}`));
  const logged = await db.all("SELECT message FROM audit_chain WHERE company_id=? AND message LIKE 'Anlagenverzeichnis:%' ORDER BY seq", companyId);
  assert.deepEqual(logged.slice(-2).map((r) => r.message), ['Anlagenverzeichnis: an → aus', 'Anlagenverzeichnis: aus → an']);
});

test('CSV: one row per asset, formulas in names stay harmless', opts, async () => {
  const asset = ok(await a.post('/api/assets', input({ name: '=1+1' })), 201);
  const res = await a.get('/api/assets?year=2025&format=csv');
  const text = String(res.data);
  assert.match(text, /Buchwert Jahresende/);
  assert.match(text, /400[.,]00/);
  assert.doesNotMatch(text, /(^|[;,"\n])=1\+1/);
  ok(await a.del(`/api/assets/${asset.id}`));
});

test('conflict check and log: the earlier values stay readable in the chain', opts, async () => {
  const asset = ok(await a.post('/api/assets', input()), 201);
  ok(await a.put(`/api/assets/${asset.id}`, { cost: 1500, expected_updated_at: asset.updated_at }));
  refused(await a.put(`/api/assets/${asset.id}`, { cost: 1600, expected_updated_at: asset.updated_at }), 409);
  ok(await a.del(`/api/assets/${asset.id}`));
  const messages = (await db.all("SELECT message FROM audit_chain WHERE company_id=? AND entity='asset' AND entity_id=? ORDER BY seq", companyId, asset.id)).map((r) => r.message);
  assert.equal(messages.length, 3);
  assert.match(messages[1], /cost: 1200 → 1500/);
  assert.match(messages[2], /gelöscht.*cost=1500/);
  assert.equal(ok(await a.get('/api/audit/verify?deep=1')).ok, true);
});

test('period lock: a locked year keeps its figures, later years and names stay open', opts, async () => {
  const e = await expense({});
  const old = ok(await a.post('/api/assets', input({ expense_id: e.id })), 201);
  // Only the refund of the deposit lies in the locked year
  const items = [{ description: 'Kamera gebraucht', quantity: 1, unit_price: 500, tax_rate: 19 }];
  const invoice = async () => ok(await a.post('/api/invoices', { client_id: client, status: 'sent', invoice_date: '2026-01-20', items }), 201);
  const [deposit, final] = [await invoice(), await invoice()];
  const credit = await creditOf(deposit.id);
  ok(await a.post('/api/payments', { client_id: client, invoice_id: credit.id, amount: 595, payment_date: '2025-12-20' }), 201);
  await db.run('UPDATE invoices SET deposit_applied_to=? WHERE id=?', final.id, deposit.id);
  const camera = ok(await a.post('/api/assets', input({ name: 'Kamera', acquired_on: '2026-01-10' })), 201);
  ok(await a.put('/api/settings/company', { lock_date: '2025-12-31' }));
  const before = await report(2025);
  refused(await a.put(`/api/assets/${old.id}`, { useful_life: 4 }), 423);
  refused(await a.put(`/api/assets/${old.id}`, { cost: 1100 }), 423);
  refused(await a.put(`/api/assets/${old.id}`, { expense_id: null }), 423);
  refused(await a.put(`/api/assets/${old.id}`, { kind: 'intangible' }), 423);
  refused(await a.del(`/api/assets/${old.id}`), 423);
  refused(await a.post('/api/assets', input({ name: 'Nachgetragen' })), 423);
  refused(await a.post('/api/assets', input({ name: 'Damals gegangen', disposed_on: '2025-06-01', disposal_kind: 'scrapped' })), 423);
  refused(await a.put(`/api/assets/${camera.id}`, { disposed_on: '2026-02-01', disposal_kind: 'sold', disposal_invoice_id: final.id }), 423);
  // What only concerns open years
  ok(await a.put(`/api/assets/${old.id}`, { name: 'Notebook Büro', notes: 'Seriennummer 1' }));
  ok(await a.put(`/api/assets/${old.id}`, { disposed_on: '2026-02-01', disposal_kind: 'scrapped' }));
  const taken = ok(await a.post('/api/assets', input({ name: 'Aus altem Verzeichnis', opening_year: 2026, opening_value: 800 })), 201);
  assert.deepEqual(taken.schedule.rows.map((r) => [r.year, r.depreciation]), [[2026, 400], [2027, 400]]);
  assert.deepEqual(await report(2025), before);
});
