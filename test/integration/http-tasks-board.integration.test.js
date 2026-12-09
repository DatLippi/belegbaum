'use strict';

/**
 * E2E: Aufgaben-Board (Kanban) – Statusvalidierung, Sortierung, Reorder, Mandantentrennung, Rollen.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let viewer;
let projectA;
let projectA2;
let projectB;
let taskB;

const mk = async (description, status, project = projectA) => {
  const res = await a.post('/api/tasks', { project_id: project.id, description, ...(status ? { status } : {}) });
  assert.equal(res.status, 201, description);
  return res.data.data;
};
const board = async (project = projectA) => (await a.get(`/api/projects/${project.id}`)).data.data.tasks;
const names = (tasks, status) => tasks.filter((t) => t.status === status).map((t) => t.description);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  const companyA = (await seedUser({ email: 'board-a@test.de', companyName: 'Board A' })).company;
  await seedUser({ email: 'board-b@test.de', companyName: 'Board B' });
  await seedUser({ email: 'board-viewer@test.de', companyId: companyA.id, role: 'viewer' });
  a = app.client();
  await a.login('board-a@test.de');
  b = app.client();
  await b.login('board-b@test.de');
  viewer = app.client();
  await viewer.login('board-viewer@test.de');
  projectA = (await a.post('/api/projects', { name: 'Projekt A' })).data.data;
  projectA2 = (await a.post('/api/projects', { name: 'Projekt A2' })).data.data;
  projectB = (await b.post('/api/projects', { name: 'Projekt B' })).data.data;
  taskB = (await b.post('/api/tasks', { project_id: projectB.id, description: 'Fremde Aufgabe' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('Status: ungültiger Wert wird abgelehnt, Standard ist open', opts, async () => {
  assert.equal((await a.post('/api/tasks', { project_id: projectA.id, description: 'X', status: 'blocked' })).status, 400);
  const t = await mk('Standardstatus');
  assert.equal(t.status, 'open');
  assert.equal((await a.put(`/api/tasks/${t.id}`, { status: 'blocked' })).status, 400);
  assert.equal((await a.put(`/api/tasks/${t.id}`, { status: null })).status, 400);
  assert.equal((await a.get(`/api/tasks?project_id=${projectA.id}`)).data.data.find((x) => x.id === t.id).status, 'open');
  await a.del(`/api/tasks/${t.id}`);
});

test('Anlegen: neue Aufgaben landen am Ende ihrer Spalte', opts, async () => {
  const t1 = await mk('Erste', 'open');
  const t2 = await mk('Zweite', 'open');
  const t3 = await mk('Dritte', 'open');
  const w1 = await mk('Arbeit 1', 'in_progress');
  assert.deepEqual([t1.sort_order, t2.sort_order, t3.sort_order, w1.sort_order], [0, 1, 2, 0]);
  const other = await mk('Anderes Projekt', 'open', projectA2);
  assert.equal(other.sort_order, 0, 'Sortierung gilt je Projekt');
  assert.deepEqual(names(await board(), 'open'), ['Erste', 'Zweite', 'Dritte']);
  const list = (await a.get(`/api/tasks?project_id=${projectA.id}`)).data.data;
  assert.deepEqual(names(list, 'open'), ['Erste', 'Zweite', 'Dritte']);
});

test('Reorder: Reihenfolge innerhalb einer Spalte', opts, async () => {
  const open = (await board()).filter((t) => t.status === 'open');
  const [t1, t2, t3] = open;
  const res = await a.put('/api/tasks/reorder', { project_id: projectA.id, status: 'open', ids: [t3.id, t1.id, t2.id] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.data.map((t) => t.description), ['Dritte', 'Erste', 'Zweite']);
  assert.deepEqual(res.data.data.map((t) => t.sort_order), [0, 1, 2]);
  assert.deepEqual(names(await board(), 'open'), ['Dritte', 'Erste', 'Zweite']);
});

test('Reorder: Spaltenwechsel ändert Status und Reihenfolge in beiden Spalten', opts, async () => {
  const tasks = await board();
  const byName = (n) => tasks.find((t) => t.description === n);
  // "Erste" wandert zwischen "Arbeit 1" und ans Ende der Spalte "In Arbeit"
  const w = byName('Arbeit 1');
  const moved = byName('Erste');
  const res = await a.put('/api/tasks/reorder', { project_id: projectA.id, status: 'in_progress', ids: [moved.id, w.id] });
  assert.equal(res.status, 200);
  assert.ok(res.data.data.every((t) => t.status === 'in_progress'));
  await a.put('/api/tasks/reorder', { project_id: projectA.id, status: 'open', ids: [byName('Dritte').id, byName('Zweite').id] });
  const after = await board();
  assert.deepEqual(names(after, 'in_progress'), ['Erste', 'Arbeit 1']);
  assert.deepEqual(names(after, 'open'), ['Dritte', 'Zweite']);
  // In "Erledigt" verschieben, leere Liste ist erlaubt
  assert.equal((await a.put('/api/tasks/reorder', { project_id: projectA.id, status: 'done', ids: [w.id] })).status, 200);
  assert.equal((await a.put('/api/tasks/reorder', { project_id: projectA.id, status: 'open', ids: [] })).status, 200);
  assert.deepEqual(names(await board(), 'done'), ['Arbeit 1']);
});

test('Reorder: ungültige Eingaben ergeben 400 und ändern nichts', opts, async () => {
  const before = await board();
  const [t] = before;
  const bad = [
    { project_id: projectA.id, status: 'blocked', ids: [t.id] },
    { project_id: projectA.id, status: 'open', ids: 'x' },
    { project_id: projectA.id, status: 'open', ids: [t.id, t.id] },
    { project_id: projectA.id, status: 'open', ids: [t.id, 999999] },
    { project_id: projectA.id, status: 'open', ids: [-1] },
    { status: 'open', ids: [t.id] },
  ];
  for (const body of bad) {
    const res = await a.put('/api/tasks/reorder', body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await board(), before);
});

test('Reorder: Aufgabe aus anderem Projekt derselben Firma wird abgelehnt (atomar)', opts, async () => {
  const before = await board();
  const foreignProject = (await a.get(`/api/projects/${projectA2.id}`)).data.data.tasks[0];
  const res = await a.put('/api/tasks/reorder', { project_id: projectA.id, status: 'done', ids: [before[0].id, foreignProject.id] });
  assert.equal(res.status, 400);
  assert.deepEqual(await board(), before, 'Transaktion wurde zurückgerollt');
  assert.equal((await a.get(`/api/projects/${projectA2.id}`)).data.data.tasks[0].status, 'open');
});

test('Mandantentrennung: fremde Aufgabe/Projekt im Reorder ergibt 400 ohne Änderung an Firma B', opts, async () => {
  const beforeB = (await b.get(`/api/projects/${projectB.id}`)).data.data.tasks;
  const own = (await board())[0];
  // Fremde Aufgabe im eigenen Projekt
  let res = await a.put('/api/tasks/reorder', { project_id: projectA.id, status: 'done', ids: [own.id, taskB.id] });
  assert.equal(res.status, 400);
  // Fremdes Projekt
  res = await a.put('/api/tasks/reorder', { project_id: projectB.id, status: 'done', ids: [taskB.id] });
  assert.equal(res.status, 400);
  res = await a.put('/api/tasks/reorder', { project_id: projectB.id, status: 'done', ids: [] });
  assert.equal(res.status, 400);
  // Firma B sieht die Aufgabe unverändert; Firma A keine fremden Aufgaben
  assert.deepEqual((await b.get(`/api/projects/${projectB.id}`)).data.data.tasks, beforeB);
  assert.equal(beforeB[0].status, 'open');
  assert.equal((await a.get(`/api/projects/${projectB.id}`)).status, 404);
  // Anlegen im fremden Projekt
  assert.equal((await a.post('/api/tasks', { project_id: projectB.id, description: 'Nein' })).status, 400);
});

test('PUT /tasks/:id: sort_order aus dem Body wird ignoriert, Spaltenwechsel hängt ans Ende', opts, async () => {
  const tasks = await board();
  const t = tasks.find((x) => x.description === 'Zweite');
  const ignored = await a.put(`/api/tasks/${t.id}`, { description: 'Zweite (neu)', sort_order: 99 });
  assert.equal(ignored.status, 200);
  assert.equal(ignored.data.data.sort_order, t.sort_order, 'sort_order bleibt');
  assert.equal(ignored.data.data.description, 'Zweite (neu)');
  // Statuswechsel per Bearbeiten: ans Ende der Zielspalte
  const doneBefore = names(await board(), 'done');
  const moved = await a.put(`/api/tasks/${t.id}`, { status: 'done', sort_order: 0 });
  assert.equal(moved.status, 200);
  assert.deepEqual(names(await board(), 'done'), [...doneBefore, 'Zweite (neu)']);
});

test('Viewer: darf das Board lesen, aber nicht ändern', opts, async () => {
  const tasks = await board();
  assert.equal((await viewer.get(`/api/projects/${projectA.id}`)).status, 200);
  assert.equal((await viewer.put('/api/tasks/reorder', { project_id: projectA.id, status: 'done', ids: [tasks[0].id] })).status, 403);
  assert.equal((await viewer.post('/api/tasks', { project_id: projectA.id, description: 'Nein' })).status, 403);
  assert.deepEqual(await board(), tasks);
});
