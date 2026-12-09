'use strict';

/**
 * E2E: Report-Builder – Ergebnisse, Mandantentrennung, Injection-Abwehr, CSV, Rollen.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let companyA;
let k1;
let k2;

const line = (net) => [{ description: 'Leistung', quantity: 1, unit_price: net, tax_rate: 19 }];
const RUN = '/api/reports/builder/run';

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const { db } = await require('../helpers/testDb');
  await require('../helpers/testDb').reset();
  companyA = (await seedUser({ email: 'a@test.de', companyName: 'Firma A' })).company;
  await seedUser({ email: 'b@test.de', companyName: 'Firma B' });
  await seedUser({ email: 'viewer@test.de', companyId: companyA.id, role: 'viewer' });
  await seedUser({ email: 'acc@test.de', companyId: companyA.id, role: 'accountant' });
  const none = await seedUser({ email: 'none@test.de', companyId: companyA.id, role: 'member' });
  await db.run(`UPDATE company_users SET permissions='{"reports":"none"}'::jsonb WHERE user_id=? AND company_id=?`, none.user.id, companyA.id);
  a = app.client();
  await a.login('a@test.de');
  b = app.client();
  await b.login('b@test.de');

  k1 = (await a.post('/api/clients', { name: 'Kunde Eins' })).data.data;
  k2 = (await a.post('/api/clients', { name: 'Kunde Zwei' })).data.data;
  const mk = async (client, date, net, extra = {}) => {
    const res = await a.post('/api/invoices', { client_id: client.id, invoice_date: date, status: 'sent', items: line(net), ...extra });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data.data;
  };
  await mk(k1, '2026-01-15', 100); // 119
  await mk(k1, '2026-01-20', 200); // 238
  await mk(k2, '2026-02-10', 300); // 357
  await mk(k2, '2026-02-11', 1000, { status: 'draft' }); // Entwurf: standardmäßig ausgeschlossen
  await mk(k2, '2026-02-15', 50, { invoice_type: 'credit' }); // Gutschrift 59,50 → negativ

  await a.post('/api/expenses', { vendor: 'Büro GmbH', category: 'Büro', amount: 40, expense_date: '2026-01-05' });
  await a.post('/api/expenses', { vendor: 'Büro GmbH', category: 'Büro', amount: 60, expense_date: '2026-01-25' });
  await a.post('/api/expenses', { vendor: 'Bahn', category: 'Reise', amount: 25, expense_date: '2026-02-02' });

  const proj = (await a.post('/api/projects', { name: 'Projekt X', client_id: k1.id })).data.data;
  await a.post('/api/time', { project_id: proj.id, entry_date: '2026-01-10', minutes: 90, hourly_rate: 100, billable: true });
  await a.post('/api/time', { project_id: proj.id, entry_date: '2026-01-11', minutes: 30, hourly_rate: 100, billable: true });

  // Firma B hat eigene Daten, die A nie sehen darf
  const kb = (await b.post('/api/clients', { name: 'Kunde von B' })).data.data;
  const r = await b.post('/api/invoices', { client_id: kb.id, invoice_date: '2026-01-15', status: 'sent', items: line(9999) });
  assert.equal(r.status, 201);
});

test.after(async () => {
  if (app) await app.close();
});

const sumCol = (res, key) => res.data.data.reduce((s, r) => s + r[key], 0);

test('Summen je Kunde und Monat stimmen (Entwurf raus, Gutschrift negativ)', opts, async () => {
  const res = await a.post(RUN, {
    definition: {
      entity: 'invoices',
      group_by: [{ field: 'client_name' }, { field: 'invoice_date', period: 'month' }],
      metrics: [{ fn: 'sum', field: 'total' }, { fn: 'count' }],
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const rows = Object.fromEntries(res.data.data.map((r) => [`${r.client_name}|${r.invoice_date_month}`, r]));
  assert.equal(rows['Kunde Eins|2026-01'].sum_total, 357);
  assert.equal(rows['Kunde Eins|2026-01'].count, 2);
  assert.equal(rows['Kunde Zwei|2026-02'].sum_total, 297.5, '357 - 59,50 Gutschrift');
  assert.equal(rows['Kunde Zwei|2026-02'].count, 2);
  assert.equal(res.data.data.length, 2);
  assert.equal(res.data.totals.sum_total, 654.5);
  assert.equal(res.data.total, 2);
  assert.equal(res.data.mode, 'grouped');

  const withDrafts = await a.post(RUN, { definition: { entity: 'invoices', exclude_drafts: false, metrics: [{ fn: 'sum', field: 'total' }] } });
  assert.equal(withDrafts.data.data[0].sum_total, 654.5 + 1190);
});

test('Filter, Zeitraum, Quartal, Durchschnitt/Min/Max', opts, async () => {
  const feb = await a.post(RUN, {
    definition: { entity: 'invoices', from: '2026-02-01', to: '2026-02-28', metrics: [{ fn: 'sum', field: 'total' }] },
  });
  assert.equal(feb.data.data[0].sum_total, 297.5);

  const f = await a.post(RUN, {
    definition: {
      entity: 'invoices',
      filters: [{ field: 'total', op: 'gte', value: 200 }, { field: 'client_name', op: 'contains', value: 'kunde' }],
      group_by: [{ field: 'invoice_date', period: 'quarter' }],
      metrics: [{ fn: 'avg', field: 'total' }, { fn: 'min', field: 'total' }, { fn: 'max', field: 'total' }],
    },
  });
  assert.equal(f.data.data.length, 1);
  assert.equal(f.data.data[0].invoice_date_quarter, '2026-Q1');
  assert.equal(f.data.data[0].min_total, 238);
  assert.equal(f.data.data[0].max_total, 357);
  assert.equal(f.data.data[0].avg_total, 297.5);

  const inList = await a.post(RUN, {
    definition: { entity: 'invoices', filters: [{ field: 'client_name', op: 'in', value: ['Kunde Eins', 'gibt es nicht'] }], metrics: [{ fn: 'count' }] },
  });
  assert.equal(inList.data.data[0].count, 2);
  const between = await a.post(RUN, {
    definition: { entity: 'invoices', filters: [{ field: 'invoice_date', op: 'between', value: ['2026-01-16', '2026-02-10'] }], metrics: [{ fn: 'count' }] },
  });
  assert.equal(between.data.data[0].count, 2);
});

test('weitere Datenquellen: Ausgaben, Zeiten, Einzelansicht mit Paginierung', opts, async () => {
  const exp = await a.post(RUN, { definition: { entity: 'expenses', group_by: ['category'], metrics: [{ fn: 'sum', field: 'amount' }], sort: { field: 'sum_amount', dir: 'desc' } } });
  assert.deepEqual(exp.data.data.map((r) => [r.category, r.sum_amount]), [['Büro', 100], ['Reise', 25]]);
  assert.equal(exp.data.totals.sum_amount, 125);

  const time = await a.post(RUN, { definition: { entity: 'time_entries', group_by: ['project_name', 'client_name'], metrics: [{ fn: 'sum', field: 'hours' }, { fn: 'sum', field: 'amount' }] } });
  assert.equal(time.data.data[0].project_name, 'Projekt X');
  assert.equal(time.data.data[0].client_name, 'Kunde Eins');
  assert.equal(time.data.data[0].sum_hours, 2);
  assert.equal(time.data.data[0].sum_amount, 200);

  const detail = await a.post(`${RUN}?limit=2&offset=1`, { definition: { entity: 'expenses' } });
  assert.equal(detail.data.mode, 'detail');
  assert.equal(detail.data.total, 3);
  assert.equal(detail.data.data.length, 2);
  assert.equal(detail.data.limit, 2);
  assert.equal(detail.data.offset, 1);
  assert.equal(detail.data.data[0].expense_date, '2026-01-25', 'neueste zuerst, Offset 1');

  const capped = await a.post(RUN, { definition: { entity: 'expenses', limit: 2 } });
  assert.equal(capped.data.data.length, 2);
  assert.equal(capped.data.truncated, true);
});

test('Meta liefert Felder und Grenzen', opts, async () => {
  const res = await a.get('/api/reports/builder/meta');
  assert.equal(res.status, 200);
  assert.ok(res.data.data.entities.invoices.fields.some((f) => f.key === 'total'));
  assert.equal(res.data.data.limits.max_rows, 5000);
});

test('Mandantentrennung: Firma B sieht nichts von A (und umgekehrt)', opts, async () => {
  const res = await b.post(RUN, { definition: { entity: 'invoices', group_by: ['client_name'], metrics: [{ fn: 'sum', field: 'total' }] } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.data.map((r) => r.client_name), ['Kunde von B']);
  assert.equal(sumCol(res, 'sum_total'), 11898.81);
  const exp = await b.post(RUN, { definition: { entity: 'expenses' } });
  assert.equal(exp.data.data.length, 0);
  const time = await b.post(RUN, { definition: { entity: 'time_entries', metrics: [{ fn: 'count' }] } });
  assert.equal(time.data.data[0].count, 0);
});

test('gespeicherte Auswertungen: CRUD, Ausführen, fremde Firma → 404', opts, async () => {
  const definition = { entity: 'expenses', group_by: ['category'], metrics: [{ fn: 'sum', field: 'amount' }] };
  const bad = await a.post('/api/reports/saved', { name: '', definition });
  assert.equal(bad.status, 400);
  const badDef = await a.post('/api/reports/saved', { name: 'Kaputt', definition: { entity: 'nope' } });
  assert.equal(badDef.status, 400);

  const created = await a.post('/api/reports/saved', { name: 'Ausgaben je Kategorie', definition });
  assert.equal(created.status, 201);
  const id = created.data.data.id;
  assert.equal(created.data.data.definition.entity, 'expenses');
  assert.equal((await a.post('/api/reports/saved', { name: 'Ausgaben je Kategorie', definition })).status, 409, 'Name je Firma eindeutig');
  // gleicher Name in Firma B ist erlaubt
  assert.equal((await b.post('/api/reports/saved', { name: 'Ausgaben je Kategorie', definition })).status, 201);

  const list = await a.get('/api/reports/saved');
  assert.equal(list.data.data.length, 1);
  assert.equal(list.data.total, 1);

  const run = await a.post(`/api/reports/saved/${id}/run`);
  assert.equal(run.status, 200);
  assert.equal(run.data.totals.sum_amount, 125);

  const upd = await a.put(`/api/reports/saved/${id}`, { name: 'Ausgaben', definition: { ...definition, from: '2026-02-01' } });
  assert.equal(upd.status, 200);
  assert.equal((await a.post(`/api/reports/saved/${id}/run`)).data.totals.sum_amount, 25);

  // Firma B: weder lesen/ausführen noch ändern/löschen
  assert.equal((await b.post(`/api/reports/saved/${id}/run`)).status, 404);
  assert.equal((await b.put(`/api/reports/saved/${id}`, { name: 'Geklaut' })).status, 404);
  assert.equal((await b.del(`/api/reports/saved/${id}`)).status, 404);
  assert.ok(!(await b.get('/api/reports/saved')).data.data.some((r) => r.id === id));

  assert.equal((await a.del(`/api/reports/saved/${id}`)).status, 200);
  assert.equal((await a.post(`/api/reports/saved/${id}/run`)).status, 404);
});

test('Injection-Versuche → 400, ohne Wirkung', opts, async () => {
  const attempts = [
    { entity: 'invoices', filters: [{ field: 'id; DROP TABLE invoices; --', op: 'eq', value: 1 }] },
    { entity: 'invoices', filters: [{ field: 'total', op: "eq' OR '1'='1", value: 1 }] },
    { entity: 'invoices', filters: [{ field: 'total', op: 'gt', value: '1; DROP TABLE invoices' }] },
    { entity: 'invoices; DROP TABLE invoices', metrics: [{ fn: 'count' }] },
    { entity: 'invoices', group_by: ['status) UNION SELECT password_hash FROM users --'] },
    { entity: 'invoices', metrics: [{ fn: 'sum(total)); DROP TABLE invoices;--', field: 'total' }] },
    { entity: 'invoices', group_by: ['status'], sort: { field: '1; DROP TABLE invoices', dir: 'asc' } },
    { entity: 'invoices', group_by: ['status'], sort: { field: 'status', dir: 'asc; DROP TABLE invoices' } },
    { entity: 'invoices', date_field: 'invoice_date; DROP TABLE invoices' },
    { entity: 'invoices', from: "2026-01-01'; DROP TABLE invoices; --" },
    { entity: 'invoices', limit: '5; DROP TABLE invoices' },
  ];
  for (const definition of attempts) {
    const res = await a.post(RUN, { definition });
    assert.equal(res.status, 400, JSON.stringify(definition));
    assert.ok(res.data.error);
    assert.equal((await a.post('/api/reports/saved', { name: 'x', definition })).status, 400);
  }
  // Werte mit SQL-Zeichen sind erlaubt, werden aber nur als Parameter gebunden → keine Treffer, keine Wirkung
  const safe = await a.post(RUN, { definition: { entity: 'invoices', filters: [{ field: 'number', op: 'eq', value: "x'; DROP TABLE invoices; --" }], metrics: [{ fn: 'count' }] } });
  assert.equal(safe.status, 200);
  assert.equal(safe.data.data[0].count, 0);
  const still = await a.post(RUN, { definition: { entity: 'invoices', metrics: [{ fn: 'count' }] } });
  assert.equal(still.data.data[0].count, 4, 'Tabelle unverändert (ohne Entwurf)');
  // Limit-Grenzen
  assert.equal((await a.post(RUN, { definition: { entity: 'invoices', limit: 5001 } })).status, 400);
  assert.equal((await a.post(RUN, { definition: { entity: 'invoices', group_by: ['status', 'currency', 'client_name', 'invoice_type'] } })).status, 400);
});

test('Englisch: Metadaten, Spalten und CSV in der Sprache des Benutzers', opts, async () => {
  assert.equal((await a.put('/api/settings/profile', { locale: 'en' })).status, 200);
  try {
    const meta = (await a.get('/api/reports/builder/meta')).data.data;
    assert.equal(meta.entities.expenses.label, 'Expenses');
    assert.equal(meta.entities.expenses.fields.find((f) => f.key === 'category').label, 'Category');
    const def = { entity: 'expenses', group_by: ['category'], metrics: [{ fn: 'sum', field: 'amount' }] };
    const run = (await a.post(RUN, { definition: def })).data;
    assert.deepEqual(run.columns.map((c) => c.label), ['Category', 'Sum Amount']);
    const csv = (await a.post(`${RUN}?format=csv`, { definition: def })).data.replace(/^\ufeff/, '').trim().split('\r\n');
    assert.equal(csv[0], 'Category;Sum Amount');
    assert.equal(csv[csv.length - 1].split(';')[0], 'Total');
  } finally {
    await a.put('/api/settings/profile', { locale: 'de' });
  }
});

test('CSV-Export', opts, async () => {
  const res = await a.post(`${RUN}?format=csv`, { definition: { entity: 'expenses', group_by: ['category'], metrics: [{ fn: 'sum', field: 'amount' }] } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="auswertung-expenses\.csv"/);
  const lines = res.data.replace(/^\ufeff/, '').trim().split('\r\n');
  assert.deepEqual(lines, ['Kategorie;Summe Betrag', 'Büro;100', 'Reise;25', 'Gesamt;125']);

  // Formeln in Textfeldern werden entschärft
  await a.post('/api/expenses', { vendor: '=HYPERLINK("http://x")', category: 'Test', amount: 1, expense_date: '2026-03-01' });
  const inj = await a.post(`${RUN}?format=csv`, { definition: { entity: 'expenses', columns: ['vendor'], filters: [{ field: 'category', op: 'eq', value: 'Test' }] } });
  assert.ok(inj.data.includes("'=HYPERLINK"));
  assert.equal((await a.post(`${RUN}?format=csv`, { definition: { entity: 'nope' } })).status, 400);
});

test('Rollen: viewer/accountant führen aus, speichern nur mit Schreibrecht; reports:none → 403', opts, async () => {
  const definition = { entity: 'expenses', metrics: [{ fn: 'sum', field: 'amount' }] };
  const saved = (await a.post('/api/reports/saved', { name: 'Für Rollen', definition })).data.data;

  const v = app.client();
  await v.login('viewer@test.de');
  assert.equal((await v.get('/api/reports/builder/meta')).status, 200);
  assert.equal((await v.get('/api/reports/saved')).status, 200);
  assert.equal((await v.post(RUN, { definition })).status, 200);
  assert.equal((await v.post(`${RUN}?format=csv`, { definition })).status, 200);
  assert.equal((await v.post(`/api/reports/saved/${saved.id}/run`)).status, 200);
  assert.equal((await v.post('/api/reports/saved', { name: 'Nein', definition })).status, 403);
  assert.equal((await v.put(`/api/reports/saved/${saved.id}`, { name: 'Nein' })).status, 403);
  assert.equal((await v.del(`/api/reports/saved/${saved.id}`)).status, 403);

  // Buchhaltung: Preset „reports: read“ → ausführen ja, speichern nein; mit Override „write“ auch speichern
  const acc = app.client();
  await acc.login('acc@test.de');
  assert.equal((await acc.post(RUN, { definition })).status, 200);
  assert.equal((await acc.post('/api/reports/saved', { name: 'Buchhaltung', definition })).status, 403);
  const { db } = require('../helpers/testDb');
  await db.run(`UPDATE company_users SET permissions='{"reports":"write"}'::jsonb WHERE company_id=? AND user_id=(SELECT id FROM users WHERE email='acc@test.de')`, companyA.id);
  const own = await acc.post('/api/reports/saved', { name: 'Buchhaltung', definition });
  assert.equal(own.status, 201);
  assert.equal((await acc.put(`/api/reports/saved/${own.data.data.id}`, { name: 'Buchhaltung 2' })).status, 200);
  assert.equal((await acc.del(`/api/reports/saved/${own.data.data.id}`)).status, 200);

  const none = app.client();
  await none.login('none@test.de');
  for (const [m, url, body] of [
    ['GET', '/api/reports/builder/meta'],
    ['GET', '/api/reports/saved'],
    ['POST', RUN, { definition }],
    ['POST', `/api/reports/saved/${saved.id}/run`, {}],
    ['POST', '/api/reports/saved', { name: 'x', definition }],
    ['DELETE', `/api/reports/saved/${saved.id}`],
  ]) {
    assert.equal((await none.request(m, url, { body })).status, 403, `${m} ${url}`);
  }
  assert.equal((await a.get('/api/reports/saved')).data.data.some((r) => r.id === saved.id), true, 'nichts wurde gelöscht');
});
