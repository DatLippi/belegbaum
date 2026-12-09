'use strict';

/**
 * E2E: Wiederkehrende Angebote (Anlage, Ausführung, Zyklen, Periodensperre, Mandantentrennung).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

let app;
let a;
let b;
let companyA;
let clientA;
let clientB;
let productB;
const items = [{ description: 'Wartung', quantity: 2, unit_price: 50, tax_rate: 19 }];

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  companyA = (await seedUser({ email: 'rq-a@test.de', companyName: 'RQ A' })).company;
  await seedUser({ email: 'rq-b@test.de', companyName: 'RQ B' });
  await seedUser({ email: 'rq-viewer@test.de', companyId: companyA.id, role: 'viewer' });
  a = app.client();
  await a.login('rq-a@test.de');
  b = app.client();
  await b.login('rq-b@test.de');
  clientA = (await a.post('/api/clients', { name: 'Kunde A' })).data.data;
  clientB = (await b.post('/api/clients', { name: 'Kunde B' })).data.data;
  productB = (await b.post('/api/products', { name: 'Fremdprodukt', price: 1 })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('Anlegen: Pflichtfeld Kunde, fremde Kunden/Produkte abgelehnt', opts, async () => {
  assert.equal((await a.post('/api/recurring-quotes', { items })).status, 400);
  assert.equal((await a.post('/api/recurring-quotes', { client_id: clientB.id, items })).status, 400);
  assert.equal((await a.post('/api/recurring-quotes', { client_id: clientA.id, items: [{ product_id: productB.id, description: 'x', quantity: 1, unit_price: 1 }] })).status, 400);
  const ok = await a.post('/api/recurring-quotes', { client_id: clientA.id, frequency: 'monthly', items });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.data.valid_days, 30);
  assert.equal(ok.data.data.items.length, 1);
});

test('Ausführung: erzeugt Entwurf mit Gültigkeit, schreibt Vorlage fort und archiviert', opts, async () => {
  const rec = (await a.post('/api/recurring-quotes', { client_id: clientA.id, frequency: 'monthly', start_date: daysAgo(3), valid_days: 14, remaining_cycles: 2, items })).data.data;
  const run = await a.post('/api/recurring-quotes/run', {});
  assert.equal(run.status, 200);
  const made = run.data.data.created.find((c) => c.recurring_id === rec.id);
  assert.ok(made, 'Angebot wurde erzeugt');

  const quote = (await a.get(`/api/quotes/${made.quote_id}`)).data.data;
  assert.equal(quote.status, 'draft');
  assert.equal(quote.quote_date.slice(0, 10), daysAgo(3));
  assert.equal(quote.subtotal, 100);
  assert.equal(quote.items.length, 1);
  const days = (new Date(quote.valid_until).getTime() - new Date(quote.quote_date).getTime()) / 86400000;
  assert.equal(days, 14);

  const after = (await a.get(`/api/recurring-quotes/${rec.id}`)).data.data;
  assert.equal(after.generated_count, 1);
  assert.equal(after.remaining_cycles, 1);
  assert.ok(after.next_run_date.slice(0, 10) > daysAgo(3));

  // zweiter Lauf am selben Tag erzeugt nichts mehr (nächster Termin liegt in der Zukunft)
  const again = await a.post('/api/recurring-quotes/run', {});
  assert.equal(again.data.data.created.filter((c) => c.recurring_id === rec.id).length, 0);

  const audit = await a.get('/api/audit/verify?deep=1');
  assert.equal(audit.data.data.ok, true, 'GoBD-Kette bleibt gültig');
});

test('Ausführung: letzter Zyklus setzt die Vorlage auf abgeschlossen, mark_sent → versendet', opts, async () => {
  const rec = (await a.post('/api/recurring-quotes', { client_id: clientA.id, frequency: 'yearly', start_date: daysAgo(1), remaining_cycles: 1, mark_sent: true, items })).data.data;
  const run = await a.post('/api/recurring-quotes/run', {});
  const made = run.data.data.created.find((c) => c.recurring_id === rec.id);
  assert.equal((await a.get(`/api/quotes/${made.quote_id}`)).data.data.status, 'sent');
  assert.equal((await a.get(`/api/recurring-quotes/${rec.id}`)).data.data.status, 'completed');
});

test('Periodensperre: fehlerhafte Vorlage wird zurückgesetzt, andere laufen weiter', opts, async () => {
  const locked = (await a.post('/api/recurring-quotes', { client_id: clientA.id, start_date: daysAgo(40), items })).data.data;
  const fine = (await a.post('/api/recurring-quotes', { client_id: clientA.id, frequency: 'weekly', start_date: daysAgo(1), items })).data.data;
  // Sperre bis vor 10 Tagen: die alte Vorlage (Datum vor 40 Tagen) scheitert, die neue nicht
  await a.put('/api/settings/company', { lock_date: daysAgo(10) });

  const run = await a.post('/api/recurring-quotes/run', {});
  assert.equal(run.status, 200);
  assert.ok(run.data.data.errors.some((e) => e.recurring_id === locked.id));
  assert.ok(run.data.data.created.some((c) => c.recurring_id === fine.id), 'andere Vorlage lief weiter');

  const after = (await a.get(`/api/recurring-quotes/${locked.id}`)).data.data;
  assert.equal(after.generated_count, 0, 'Fortschreibung zurückgenommen');
  assert.equal(after.next_run_date.slice(0, 10), daysAgo(40));
  assert.equal(after.status, 'active');
  assert.match(after.last_error, /.+/);

  await a.put('/api/settings/company', { lock_date: '', lock_reason: 'Testende' });
});

test('Mandantentrennung + Rollen', opts, async () => {
  const rec = (await a.post('/api/recurring-quotes', { client_id: clientA.id, items })).data.data;
  assert.equal((await b.get(`/api/recurring-quotes/${rec.id}`)).status, 404);
  assert.equal((await b.put(`/api/recurring-quotes/${rec.id}`, { notes: 'x' })).status, 404);
  assert.equal((await b.del(`/api/recurring-quotes/${rec.id}`)).status, 404);
  assert.equal((await b.get('/api/recurring-quotes')).data.data.length, 0);
  // Firma B darf Firma A nicht auslösen
  assert.equal((await b.post('/api/recurring-quotes/run', {})).data.data.created_count, 0);

  const v = app.client();
  await v.login('rq-viewer@test.de');
  assert.equal((await v.get('/api/recurring-quotes')).status, 200);
  assert.equal((await v.post('/api/recurring-quotes', { client_id: clientA.id, items })).status, 403);

  assert.equal((await a.del(`/api/recurring-quotes/${rec.id}`)).status, 200);
});
