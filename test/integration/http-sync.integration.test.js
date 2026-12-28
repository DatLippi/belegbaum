'use strict';

/**
 * E2E for delta sync and conflict check of the mobile app (ADR-0011):
 * `updated_since` on the lists, trigger for `updated_at`, `If-Match` / `expected_updated_at` with 409, deletion notes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

const PAST = '2000-01-01T00:00:00Z';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let app;
let c; // owner of company A
let clientId;
let projectId;

const items = [{ description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 }];

/** Per resource: create, change and the list in which it appears (`PUT` body only with the necessary fields). */
const RESOURCES = {
  clients: { base: '/api/clients', create: () => c.post('/api/clients', { name: `Kunde ${Math.random()}` }), update: () => ({ name: 'Geändert' }) },
  invoices: {
    base: '/api/invoices',
    create: () => c.post('/api/invoices', { client_id: clientId, items }),
    update: () => ({ client_id: clientId, items: [{ ...items[0], description: 'Geändert' }] }),
  },
  quotes: {
    base: '/api/quotes',
    create: () => c.post('/api/quotes', { client_id: clientId, items }),
    update: () => ({ client_id: clientId, items: [{ ...items[0], description: 'Geändert' }] }),
  },
  expenses: { base: '/api/expenses', create: () => c.post('/api/expenses', { vendor: 'Lieferant', amount: 10, expense_date: '2026-10-01' }), update: () => ({ amount: 20 }) },
  time: { base: '/api/time', create: () => c.post('/api/time', { project_id: projectId, minutes: 30 }), update: () => ({ minutes: 45 }) },
  tasks: { base: '/api/tasks', create: () => c.post('/api/tasks', { project_id: projectId, description: 'Aufgabe' }), update: () => ({ description: 'Geändert' }) },
  projects: { base: '/api/projects', create: () => c.post('/api/projects', { name: 'Projekt' }), update: () => ({ name: 'Geändert' }) },
  products: { base: '/api/products', create: () => c.post('/api/products', { name: 'Produkt', price: 5 }), update: () => ({ name: 'Geändert' }) },
};

const since = (iso) => `updated_since=${encodeURIComponent(iso)}`;
const ids = (res) => res.data.data.map((r) => r.id);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'sync@test.de', companyName: 'Sync GmbH' });
  c = app.client();
  await c.login('sync@test.de');
  clientId = (await c.post('/api/clients', { name: 'Stammkunde' })).data.data.id;
  projectId = (await c.post('/api/projects', { name: 'Stammprojekt' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('updated_since: nur seit dem Zeitpunkt geänderte Zeilen, server_time als nächster Stand (alle acht Listen)', opts, async () => {
  for (const [name, r] of Object.entries(RESOURCES)) {
    const created = await r.create();
    assert.equal(created.status, 201, `${name}: ${JSON.stringify(created.data)}`);
    const id = created.data.data.id;

    const first = await c.get(`${r.base}?${since(PAST)}`);
    assert.equal(first.status, 200, name);
    assert.ok(ids(first).includes(id), `${name}: neu angelegt erscheint seit 2000`);
    assert.match(first.data.server_time, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/, `${name}: server_time als ISO-Zeitpunkt`);

    // Without updated_since there is no server_time
    assert.equal((await c.get(r.base)).data.server_time, undefined, `${name}: ohne updated_since kein server_time`);

    // The state from the response is a valid updated_since – and after that nothing is "new" any more
    const cursor = first.data.server_time;
    await wait(15);
    assert.deepEqual(ids(await c.get(`${r.base}?${since(cursor)}`)), [], `${name}: nach dem Stand nichts Neues`);

    const updated = await c.put(`${r.base}/${id}`, r.update());
    assert.equal(updated.status, 200, `${name}: ${JSON.stringify(updated.data)}`);
    const changed = await c.get(`${r.base}?${since(cursor)}`);
    assert.deepEqual(ids(changed), [id], `${name}: nach der Änderung genau dieser Eintrag`);
    await wait(15);
    assert.deepEqual(ids(await c.get(`${r.base}?${since(changed.data.server_time)}`)), [], `${name}: danach wieder nichts`);
  }
});

test('updated_since: ungültige Zeitpunkte ergeben 400, Einschleusungsversuche erreichen die Datenbank nicht', opts, async () => {
  for (const bad of ['abc', '2026-13-01', '2026-02-31', "2026-10-07';DROP TABLE clients;--", '2026-10-07 09:00:00 00']) {
    const res = await c.get(`/api/clients?${since(bad)}`);
    assert.equal(res.status, 400, bad);
  }
  assert.equal((await c.get('/api/clients')).status, 200, 'Die Tabelle gibt es noch');
});

test('updated_at wird bei jedem Update gesetzt – auch bei Änderungen, die die Route nicht selbst vermerkt (Zahlung)', opts, async () => {
  const inv = (await c.post('/api/invoices', { client_id: clientId, items, status: 'sent' })).data.data;
  const cursor = (await c.get(`/api/invoices?${since(PAST)}`)).data.server_time;
  await wait(15);

  const pay = await c.post('/api/payments', { client_id: clientId, invoice_id: inv.id, amount: 10 });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));

  const delta = await c.get(`/api/invoices?${since(cursor)}`);
  assert.deepEqual(ids(delta), [inv.id], 'Die Zahlung ändert die Rechnung, also erscheint sie im Abgleich');
  assert.notEqual(delta.data.data[0].updated_at, inv.updated_at);
});

test('If-Match: aktueller Stand → 200 und neuer Stand; veralteter Stand → 409 mit current; nichts wird überschrieben (alle acht)', opts, async () => {
  for (const [name, r] of Object.entries(RESOURCES)) {
    const created = (await r.create()).data.data;
    const v1 = created.updated_at;
    assert.ok(v1, `${name}: updated_at wird ausgeliefert`);

    const ok = await c.put(`${r.base}/${created.id}`, r.update(), { headers: { 'If-Match': `"${v1}"` } });
    assert.equal(ok.status, 200, `${name}: ${JSON.stringify(ok.data)}`);
    const v2 = ok.data.data.updated_at;
    assert.notEqual(v2, v1, `${name}: neuer Stand`);

    const stale = await c.put(`${r.base}/${created.id}`, r.update(), { headers: { 'If-Match': `"${v1}"` } });
    assert.equal(stale.status, 409, `${name}: ${JSON.stringify(stale.data)}`);
    assert.equal(stale.data.code, 'conflict', name);
    assert.equal(stale.data.current.id, created.id, `${name}: aktueller Datensatz`);
    assert.equal(stale.data.current.updated_at, v2, `${name}: current trägt den aktuellen Stand`);
    assert.equal(typeof stale.data.error, 'string');

    // If not given, "last writer wins" applies, "*" means: any state
    assert.equal((await c.put(`${r.base}/${created.id}`, r.update())).status, 200, `${name}: ohne If-Match wie bisher`);
    assert.equal((await c.put(`${r.base}/${created.id}`, r.update(), { headers: { 'If-Match': '*' } })).status, 200, `${name}: If-Match *`);
  }
});

test('expected_updated_at im Körper wirkt wie If-Match; ungültige Angaben ergeben 400; fehlender Datensatz 404', opts, async () => {
  const created = (await RESOURCES.clients.create()).data.data;
  const v1 = created.updated_at;

  assert.equal((await c.put(`/api/clients/${created.id}`, { name: 'A', expected_updated_at: v1 })).status, 200);
  const stale = await c.put(`/api/clients/${created.id}`, { name: 'B', expected_updated_at: v1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.current.name, 'A', 'B wurde nicht gespeichert');

  for (const header of ['x', "2026-10-07';DROP TABLE clients;--", 'a'.repeat(100)]) {
    assert.equal((await c.put(`/api/clients/${created.id}`, { name: 'C' }, { headers: { 'If-Match': header } })).status, 400, header);
  }
  assert.equal((await c.put(`/api/clients/${created.id}`, { name: 'C', expected_updated_at: { $ne: 1 } })).status, 400);
  assert.equal((await c.get(`/api/clients?${since('abc')}`)).status, 400);
  assert.equal((await c.put('/api/clients/999999', { name: 'X' }, { headers: { 'If-Match': `"${v1}"` } })).status, 404);
});

test('zwei gleichzeitige Änderungen mit demselben Stand: genau eine gewinnt, die andere bekommt 409', opts, async () => {
  const created = (await RESOURCES.expenses.create()).data.data;
  const headers = { 'If-Match': `"${created.updated_at}"` };

  const results = await Promise.all([
    c.put(`/api/expenses/${created.id}`, { amount: 111 }, { headers }),
    c.put(`/api/expenses/${created.id}`, { amount: 222 }, { headers }),
  ]);

  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const winner = results.find((r) => r.status === 200).data.data.amount;
  const loser = results.find((r) => r.status === 409);
  assert.equal(loser.data.current.amount, winner, 'Der Verlierer sieht den Stand des Gewinners');
});

test('Löschvermerke: gelöschte Datensätze je Art, server_time, nichts von anderen Firmen', opts, async () => {
  const start = (await c.get('/api/sync/deleted?since=' + encodeURIComponent(PAST))).data.server_time;
  await wait(15);

  const made = {};
  for (const name of ['clients', 'invoices', 'quotes', 'expenses', 'time', 'tasks', 'projects', 'products']) {
    made[name] = (await RESOURCES[name].create()).data.data.id;
  }
  for (const [name, id] of Object.entries(made)) {
    const res = await c.del(`${RESOURCES[name].base}/${id}`);
    assert.equal(res.status, 200, `${name}: ${JSON.stringify(res.data)}`);
  }

  const deleted = await c.get('/api/sync/deleted?since=' + encodeURIComponent(start));
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.full_resync_required, false);
  for (const [name, id] of Object.entries(made)) {
    assert.ok(deleted.data.data[name].includes(id), `${name} #${id} steht in den Löschvermerken`);
  }
  assert.equal(deleted.data.retention_days, 90);
  assert.equal(deleted.data.safety_seconds, 60);

  // After the state there is nothing more to report
  await wait(15);
  const again = await c.get('/api/sync/deleted?since=' + encodeURIComponent(deleted.data.server_time));
  for (const list of Object.values(again.data.data)) assert.deepEqual(list, []);

  // Another company never sees foreign deletions
  await seedUser({ email: 'sync-b@test.de', companyName: 'Fremd GmbH' });
  const other = app.client();
  await other.login('sync-b@test.de');
  const foreign = (await other.post('/api/clients', { name: 'Fremdkunde' })).data.data.id;
  await other.del(`/api/clients/${foreign}`);
  // `start` is recent enough; a point in time more than 90 days ago (PAST) would rightly yield "load everything again"
  const theirs = await other.get('/api/sync/deleted?since=' + encodeURIComponent(start));
  assert.deepEqual(theirs.data.data.clients, [foreign], 'Die andere Firma sieht nur ihre eigene Löschung');
  assert.deepEqual(theirs.data.data.expenses, []);
  const mine = await c.get('/api/sync/deleted?since=' + encodeURIComponent(start));
  assert.equal(mine.data.data.clients.filter((id) => id === foreign && id !== made.clients).length, 0, 'Fremde Löschung nicht sichtbar');
});

test('Löschvermerke: since ist Pflicht, zu alte Stände und Fehler; Arten ohne Leserecht fehlen', opts, async () => {
  assert.equal((await c.get('/api/sync/deleted')).status, 400);
  assert.equal((await c.get('/api/sync/deleted?since=abc')).status, 400);

  // Older than the retention period (90 days): load everything again
  const old = await c.get('/api/sync/deleted?since=2020-01-01T00:00:00Z');
  assert.equal(old.data.full_resync_required, true);
  assert.deepEqual(old.data.data, {});

  // Member without a read right for expenses: deletions of expenses stay hidden, those of clients do not
  const { user } = await seedUser({ email: 'sync-member@test.de' });
  const company = (await c.get('/api/auth/me')).data.company;
  await require('../helpers/testDb').db.run(
    'INSERT INTO company_users (company_id, user_id, role, permissions) VALUES (?,?,?,?::jsonb)',
    company.id,
    user.id,
    'member',
    JSON.stringify({ expenses: 'none' })
  );
  const member = app.client();
  await member.login('sync-member@test.de');
  const switched = await member.post(`/api/companies/${company.id}/switch`);
  assert.equal(switched.status, 200, JSON.stringify(switched.data));

  const start = (await c.get('/api/sync/deleted?since=' + encodeURIComponent(PAST))).data.server_time;
  await wait(15);
  const expense = (await RESOURCES.expenses.create()).data.data.id;
  const client = (await RESOURCES.clients.create()).data.data.id;
  await c.del(`/api/expenses/${expense}`);
  await c.del(`/api/clients/${client}`);

  const seen = await member.get('/api/sync/deleted?since=' + encodeURIComponent(start));
  assert.equal(seen.status, 200, JSON.stringify(seen.data));
  assert.ok(seen.data.data.clients.includes(client), 'Kunden sind lesbar');
  assert.equal(seen.data.data.expenses, undefined, 'Ausgaben ohne Leserecht fehlen ganz');
});

test('Aufbewahrung: purgeTombstones entfernt nur Vermerke, die älter als 90 Tage sind', opts, async () => {
  const { db } = require('../helpers/testDb');
  const { purgeTombstones } = require('../../src/sync');
  await db.run(`INSERT INTO sync_tombstones (company_id, entity, entity_id, deleted_at) VALUES (999999, 'clients', 1, now() - interval '100 days')`);
  await db.run(`INSERT INTO sync_tombstones (company_id, entity, entity_id, deleted_at) VALUES (999999, 'clients', 2, now() - interval '10 days')`);

  const removed = await purgeTombstones();

  assert.ok(removed >= 1);
  const left = await db.all('SELECT entity_id FROM sync_tombstones WHERE company_id=999999 ORDER BY entity_id');
  assert.deepEqual(left.map((r) => r.entity_id), [2]);
});

test('Update ohne Änderung lässt updated_at stehen, eine echte Änderung setzt es', opts, async () => {
  const { db } = require('../helpers/testDb');
  for (const [table, column] of [['expenses', 'amount'], ['products', 'name'], ['projects', 'name'], ['tasks', 'description'], ['time_entries', 'minutes'], ['invoices', 'notes'], ['quotes', 'notes']]) {
    const row = await db.get(`SELECT id, updated_at::text AS v FROM ${table} ORDER BY id DESC LIMIT 1`);
    if (!row) continue;
    await wait(15);
    await db.run(`UPDATE ${table} SET ${column} = ${column} WHERE id = ?`, row.id);
    const same = await db.get(`SELECT updated_at::text AS v FROM ${table} WHERE id = ?`, row.id);
    assert.equal(same.v, row.v, `${table}: Ein Update ohne Änderung darf den Stand nicht ändern`);
  }
  const client = await db.get('SELECT id, name, updated_at::text AS v FROM clients ORDER BY id DESC LIMIT 1');
  await wait(15);
  await db.run('UPDATE clients SET name = name WHERE id = ?', client.id);
  assert.equal((await db.get('SELECT updated_at::text AS v FROM clients WHERE id = ?', client.id)).v, client.v);
  await db.run('UPDATE clients SET name = ? WHERE id = ?', `${client.name} neu`, client.id);
  assert.notEqual((await db.get('SELECT updated_at::text AS v FROM clients WHERE id = ?', client.id)).v, client.v);
});

test('Das Löschen klappt auch aus einer Sitzung mit anderem search_path (z. B. fremde Datenbankrolle)', opts, async () => {
  const { db } = require('../helpers/testDb');
  // Sync state just before the creation: a reset from an earlier run on the same test database lies before it
  const since = new Date(Date.now() - 1000).toISOString();
  const made = (await RESOURCES.clients.create()).data.data.id;
  const { schema } = await db.get('SELECT current_schema() AS schema');
  await db.tx(async (t) => {
    await t.query('SET LOCAL search_path = pg_catalog', []);
    await t.query(`DELETE FROM "${schema}".clients WHERE id = $1`, [made]);
  });
  const seen = await c.get('/api/sync/deleted?since=' + encodeURIComponent(since));
  assert.ok(seen.data.data.clients.includes(made), 'Der Löschvermerk wurde trotzdem geschrieben');
});

test('Zurücksetzen des Bestands (Restore, Seed-Reset): ältere Abgleichstände müssen alles neu laden', opts, async () => {
  const { markReset } = require('../../src/sync');
  const before = new Date(Date.now() - 1000).toISOString();
  assert.equal((await c.get('/api/sync/deleted?since=' + encodeURIComponent(before))).data.full_resync_required, false);
  await markReset('test');
  const stale = await c.get('/api/sync/deleted?since=' + encodeURIComponent(before));
  assert.equal(stale.data.full_resync_required, true);
  assert.deepEqual(stale.data.data, {});
  await wait(15);
  const fresh = await c.get('/api/sync/deleted?since=' + encodeURIComponent(stale.data.server_time));
  assert.equal(fresh.data.full_resync_required, false, 'Wer nach dem Zurücksetzen abgeglichen hat, lädt nicht noch einmal');
});
