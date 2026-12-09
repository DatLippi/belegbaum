'use strict';

/**
 * E2E: Angebote führen Währung und Steuermodus; Umwandlung, Anzahlung und wiederkehrende Angebote übernehmen sie.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const items = [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }];

let app;
let a;
let db;
let euClient;
let deClient;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  db = testDb.db;
  await testDb.reset();
  await seedUser({ email: 'qc-a@test.de', companyName: 'QC A' });
  a = app.client();
  await a.login('qc-a@test.de');
  euClient = (await a.post('/api/clients', { name: 'EU Kunde BV', country: 'NL', vat_number: 'NL123456789B01', tax_mode: 'reverse_charge' })).data.data;
  deClient = (await a.post('/api/clients', { name: 'Kunde DE' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('Angebot: Steuermodus vom Kunden, Währung Standard = Firmenwährung, Umwandlung übernimmt beides', opts, async () => {
  const quote = (await a.post('/api/quotes', { client_id: euClient.id, items })).data.data;
  assert.equal(quote.tax_mode, 'reverse_charge');
  assert.equal(quote.currency, 'EUR');
  assert.equal(Number(quote.tax_total), 0, 'keine USt im Angebot bei Reverse Charge');
  assert.equal(Number(quote.total), 100);

  const inv = (await a.post(`/api/quotes/${quote.id}/convert`, {})).data.data;
  assert.equal(inv.tax_mode, 'reverse_charge');
  assert.equal(inv.currency, 'EUR');
  assert.equal(Number(inv.total), Number(quote.total), 'Rechnung = Angebot');
});

test('Angebot in Fremdwährung: Anzahlung und Schlussrechnung in derselben Währung', opts, async () => {
  const quote = (await a.post('/api/quotes', { client_id: deClient.id, currency: 'USD', items })).data.data;
  assert.equal(quote.currency, 'USD');
  assert.equal(quote.tax_mode, 'standard');
  assert.equal(Number(quote.total), 119);

  const dep = await a.post(`/api/quotes/${quote.id}/deposit`, { percent: 50 });
  assert.equal(dep.status, 201);
  assert.equal(dep.data.data.currency, 'USD');
  await a.post(`/api/invoices/${dep.data.data.id}/status`, { status: 'sent' });

  const inv = (await a.post(`/api/quotes/${quote.id}/convert`, {})).data.data;
  assert.equal(inv.currency, 'USD');
  assert.ok(inv.items.some((it) => it.deposit_invoice_id === dep.data.data.id), 'Anzahlung wird angerechnet (gleiche Währung)');

  // Ändern: Währung bleibt ohne Angabe erhalten, kann aber gewechselt werden
  const other = (await a.post('/api/quotes', { client_id: deClient.id, currency: 'CHF', items })).data.data;
  assert.equal((await a.put(`/api/quotes/${other.id}`, { items })).data.data.currency, 'CHF');
  assert.equal((await a.put(`/api/quotes/${other.id}`, { currency: 'GBP', items })).data.data.currency, 'GBP');
});

test('Altbestand ohne Steuermodus: Umwandlung nutzt wie bisher den Modus des Kunden, Speichern setzt ihn', opts, async () => {
  const legacy = (await a.post('/api/quotes', { client_id: euClient.id, tax_mode: 'standard', items })).data.data;
  assert.equal(Number(legacy.total), 119, 'mit USt wie früher gespeicherte Angebote');
  await db.run('UPDATE quotes SET tax_mode=NULL WHERE id=?', legacy.id);

  const inv = (await a.post(`/api/quotes/${legacy.id}/convert`, {})).data.data;
  assert.equal(inv.tax_mode, 'reverse_charge');
  assert.equal(Number(inv.tax_total), 0);

  const legacy2 = (await a.post('/api/quotes', { client_id: euClient.id, tax_mode: 'standard', items })).data.data;
  await db.run('UPDATE quotes SET tax_mode=NULL WHERE id=?', legacy2.id);
  const saved = (await a.put(`/api/quotes/${legacy2.id}`, { items })).data.data;
  assert.equal(saved.tax_mode, 'reverse_charge');
  assert.equal(Number(saved.tax_total), 0);
});

test('Wiederkehrende Angebote: Währung aus der Vorlage, Steuermodus vom Kunden', opts, async () => {
  const start = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const rec = (await a.post('/api/recurring-quotes', { client_id: euClient.id, currency: 'CHF', start_date: start, items })).data.data;
  assert.equal(rec.currency, 'CHF');
  const run = await a.post('/api/recurring-quotes/run', {});
  const made = run.data.data.created.find((c) => c.recurring_id === rec.id);
  assert.ok(made, 'Angebot erzeugt');
  const quote = (await a.get(`/api/quotes/${made.quote_id}`)).data.data;
  assert.equal(quote.currency, 'CHF');
  assert.equal(quote.tax_mode, 'reverse_charge');
  assert.equal(Number(quote.tax_total), 0);
});
