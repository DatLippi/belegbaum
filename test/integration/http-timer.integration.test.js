'use strict';

/**
 * E2E: Live-Zeit-Timer (Start/Stop/Verwerfen, Mandantentrennung, Rollen).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let projectA;
let taskA;
let projectB;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  const companyA = (await seedUser({ email: 'timer-a@test.de', companyName: 'Timer A' })).company;
  await seedUser({ email: 'timer-b@test.de', companyName: 'Timer B' });
  await seedUser({ email: 'timer-member@test.de', companyId: companyA.id, role: 'member' });
  await seedUser({ email: 'timer-viewer@test.de', companyId: companyA.id, role: 'viewer' });
  a = app.client();
  await a.login('timer-a@test.de');
  b = app.client();
  await b.login('timer-b@test.de');
  projectA = (await a.post('/api/projects', { name: 'Projekt A', hourly_rate: 90 })).data.data;
  taskA = (await a.post('/api/tasks', { project_id: projectA.id, description: 'Konzept', hourly_rate: 120 })).data.data;
  projectB = (await b.post('/api/projects', { name: 'Projekt B' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('Timer: ohne laufenden Timer ist data null, Stop liefert 404', opts, async () => {
  const res = await a.get('/api/time/timer');
  assert.equal(res.status, 200);
  assert.equal(res.data.data, null);
  assert.equal((await a.post('/api/time/timer/stop', {})).status, 404);
});

test('Timer: fremdes Projekt/Aufgabe wird abgelehnt', opts, async () => {
  assert.equal((await a.post('/api/time/timer/start', { project_id: projectB.id })).status, 400);
  assert.equal((await b.post('/api/time/timer/start', { task_id: taskA.id })).status, 400);
  assert.equal((await a.get('/api/time/timer')).data.data, null);
});

test('Timer: Start übernimmt Satz der Aufgabe, zweiter Start ergibt 409', opts, async () => {
  const start = await a.post('/api/time/timer/start', { task_id: taskA.id, description: 'Arbeit' });
  assert.equal(start.status, 201);
  assert.equal(start.data.data.project_id, projectA.id, 'Projekt kommt aus der Aufgabe');
  assert.equal(start.data.data.hourly_rate, 120);
  assert.equal((await a.post('/api/time/timer/start', { project_id: projectA.id })).status, 409);
  const cur = await a.get('/api/time/timer');
  assert.equal(cur.data.data.description, 'Arbeit');
  assert.ok(cur.data.data.elapsed_seconds >= 0);
});

test('Timer: gehört dem Benutzer – Kollege hat einen eigenen, Firma B sieht nichts', opts, async () => {
  const member = app.client();
  await member.login('timer-member@test.de');
  assert.equal((await member.get('/api/time/timer')).data.data, null);
  assert.equal((await member.post('/api/time/timer/start', { project_id: projectA.id })).status, 201);
  assert.equal((await member.post('/api/time/timer/stop', {})).status, 201);
  assert.equal((await b.get('/api/time/timer')).data.data, null);
});

test('Timer: Stop bucht mindestens eine Minute und entfernt den Timer', opts, async () => {
  const stop = await a.post('/api/time/timer/stop', {});
  assert.equal(stop.status, 201);
  const entry = stop.data.data;
  assert.ok(entry.minutes >= 1);
  assert.equal(entry.task_id, taskA.id);
  assert.equal(entry.hourly_rate, 120);
  assert.equal(entry.billable, true);
  assert.equal((await a.get('/api/time/timer')).data.data, null);
  const list = await a.get(`/api/time?project_id=${projectA.id}`);
  assert.ok(list.data.data.some((t) => t.id === entry.id));
});

test('Timer: Verwerfen erzeugt keinen Zeiteintrag', opts, async () => {
  const before = (await a.get('/api/time')).data.data.length;
  assert.equal((await a.post('/api/time/timer/start', { project_id: projectA.id })).status, 201);
  assert.equal((await a.del('/api/time/timer')).status, 200);
  assert.equal((await a.get('/api/time/timer')).data.data, null);
  assert.equal((await a.get('/api/time')).data.data.length, before);
});

test('Timer: viewer darf nicht starten', opts, async () => {
  const v = app.client();
  await v.login('timer-viewer@test.de');
  assert.equal((await v.get('/api/time/timer')).status, 200);
  assert.equal((await v.post('/api/time/timer/start', { project_id: projectA.id })).status, 403);
});
