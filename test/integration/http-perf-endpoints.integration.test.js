'use strict';

/**
 * E2E: Die für den Lasttest umgeschriebenen Abfragen liefern dieselben Werte wie vorher –
 * Projektliste (Minuten/offen abrechenbar), Zeiterfassung (Seiten + Summen über alle), Altersstruktur (Stufen, Kürzung).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let project;
let clientId;
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'perf-a@test.de', companyName: 'Perf A' });
  await seedUser({ email: 'perf-b@test.de', companyName: 'Perf B' });
  a = app.client();
  await a.login('perf-a@test.de');
  b = app.client();
  await b.login('perf-b@test.de');
  clientId = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
  project = (await a.post('/api/projects', { name: 'P1', client_id: clientId, hourly_rate: 60 })).data.data;
  await a.post('/api/projects', { name: 'Leer' });
  for (const [minutes, billable] of [[60, true], [30, true], [45, false]]) {
    await a.post('/api/time', { project_id: project.id, minutes, billable, hourly_rate: 60, description: `${minutes}` });
  }
  await a.post('/api/time', { minutes: 15, description: 'ohne Projekt', hourly_rate: 60 });
  // Firma B: darf die Summen von A nicht beeinflussen
  const pb = (await b.post('/api/projects', { name: 'B' })).data.data;
  await b.post('/api/time', { project_id: pb.id, minutes: 999, hourly_rate: 100 });
});

test.after(async () => {
  if (app) await app.close();
});

test('Projektliste: Minuten und offen abrechenbarer Betrag je Projekt, leere Projekte 0', opts, async () => {
  const list = (await a.get('/api/projects')).data.data;
  const p1 = list.find((p) => p.id === project.id);
  assert.equal(Number(p1.minutes), 135);
  assert.equal(Number(p1.unbilled), 90, '90 min abrechenbar × 60 €/h');
  const empty = list.find((p) => p.name === 'Leer');
  assert.equal(Number(empty.minutes), 0);
  assert.equal(Number(empty.unbilled), 0);
});

test('Zeiterfassung: Seiten mit total, Summen über alle Treffer; ohne limit alle (abwärtskompatibel)', opts, async () => {
  const page = (await a.get('/api/time?limit=2&offset=0')).data;
  assert.equal(page.data.length, 2);
  assert.equal(page.total, 4);
  assert.equal(page.total_minutes, 150);
  assert.equal(page.unbilled, 105, '(60 + 30 + 15) min × 60 €/h');
  const second = (await a.get('/api/time?limit=2&offset=2')).data;
  assert.equal(second.data.length, 2);
  assert.ok(second.data.every((t) => !page.data.some((x) => x.id === t.id)), 'keine Überschneidung');
  const all = (await a.get('/api/time')).data;
  assert.equal(all.data.length, 4);
  assert.equal((await a.get(`/api/time?project_id=${project.id}`)).data.total_minutes, 135);
});

test('Altersstruktur: Summen über alle offenen Posten, Liste gekürzt mit count/truncated', opts, async () => {
  const mk = (due, net) =>
    a.post('/api/invoices', { client_id: clientId, invoice_date: daysAgo(200), due_date: due, status: 'sent', items: [{ description: 'X', quantity: 1, unit_price: net, tax_rate: 0 }] });
  await mk(daysAgo(-5), 100); // noch nicht fällig
  await mk(daysAgo(10), 200); // 1–30
  await mk(daysAgo(45), 300); // 31–60
  await mk(daysAgo(120), 400); // > 90
  const full = (await a.get('/api/reports/aged-receivables')).data.data;
  assert.deepEqual(full.buckets, { current: 100, d1_30: 200, d31_60: 300, d61_90: 0, over90: 400 });
  assert.equal(full.total, 1000);
  assert.equal(full.count, 4);
  assert.equal(full.truncated, false);
  assert.equal(full.rows[0].bucket, 'over90', 'älteste zuerst');

  const cut = (await a.get('/api/reports/aged-receivables?limit=2')).data.data;
  assert.equal(cut.rows.length, 2);
  assert.equal(cut.truncated, true);
  assert.equal(cut.total, 1000, 'Summe trotzdem über alle');
  assert.equal((await b.get('/api/reports/aged-receivables')).data.data.count, 0, 'Mandantentrennung');
});
