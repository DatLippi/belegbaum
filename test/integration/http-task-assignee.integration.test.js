'use strict';

/**
 * E2E: assign tasks – only members of the company, filters (mine/not assigned/person/status),
 * overall list with the project name, removal from the team releases the assignment, no email addresses.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let member;
let viewer;
let memberId;
let foreignId;
let project;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  db = testDb.db;
  await testDb.reset();
  const { company } = await seedUser({ email: 'as-owner@test.de', name: 'Olga Owner', companyName: 'Assign GmbH' });
  memberId = (await seedUser({ email: 'as-member@test.de', name: 'Mia Member', companyId: company.id, role: 'member' })).user.id;
  await seedUser({ email: 'as-viewer@test.de', name: 'Vic Viewer', companyId: company.id, role: 'viewer' });
  foreignId = (await seedUser({ email: 'as-foreign@test.de', companyName: 'Fremd AG' })).user.id;
  owner = app.client();
  await owner.login('as-owner@test.de');
  member = app.client();
  await member.login('as-member@test.de');
  viewer = app.client();
  await viewer.login('as-viewer@test.de');
  project = (await owner.post('/api/projects', { name: 'Relaunch' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('assigning: only members, name in the response, undo with null', opts, async () => {
  const t = await owner.post('/api/tasks', { project_id: project.id, description: 'Konzept', assigned_user_id: memberId });
  assert.equal(t.status, 201);
  assert.equal(t.data.data.assigned_user_id, memberId);
  assert.equal(t.data.data.assigned_name, 'Mia Member');

  const foreign = await owner.post('/api/tasks', { project_id: project.id, description: 'X', assigned_user_id: foreignId });
  assert.equal(foreign.status, 400, 'user of another company');
  assert.match(foreign.data.error, /Teammitglied nicht gefunden/);
  assert.equal((await owner.put(`/api/tasks/${t.data.data.id}`, { assigned_user_id: foreignId })).status, 400);

  const cleared = await owner.put(`/api/tasks/${t.data.data.id}`, { assigned_user_id: null });
  assert.equal(cleared.data.data.assigned_user_id, null);
  const again = await owner.put(`/api/tasks/${t.data.data.id}`, { assigned_user_id: memberId, status: 'in_progress' });
  assert.equal(again.data.data.assigned_user_id, memberId);
  // The project detail delivers the person responsible too
  const detail = (await owner.get(`/api/projects/${project.id}`)).data.data.tasks;
  assert.equal(detail.find((x) => x.id === t.data.data.id).assigned_name, 'Mia Member');
});

test('filter: mine, not assigned, person, status; project name in the overall board', opts, async () => {
  await owner.post('/api/tasks', { project_id: project.id, description: 'Offen, niemand' });
  const other = (await owner.post('/api/projects', { name: 'Anderes Projekt' })).data.data;
  await owner.post('/api/tasks', { project_id: other.id, description: 'Mia im anderen Projekt', assigned_user_id: memberId });

  const mine = (await member.get('/api/tasks?assigned=me')).data.data;
  assert.deepEqual(mine.map((x) => x.description).sort(), ['Konzept', 'Mia im anderen Projekt']);
  assert.ok(mine.every((x) => x.project_name), 'project name for the overall board');
  assert.deepEqual((await owner.get('/api/tasks?assigned=none')).data.data.map((x) => x.description), ['Offen, niemand']);
  assert.equal((await owner.get(`/api/tasks?assigned=${memberId}`)).data.data.length, 2);
  assert.deepEqual((await owner.get(`/api/tasks?assigned=${memberId}&status=in_progress`)).data.data.map((x) => x.description), ['Konzept']);
  assert.equal((await owner.get('/api/tasks?assigned=jemand')).status, 400);
  assert.equal((await owner.get('/api/tasks?status=kaputt')).status, 400);
});

test('privacy: no email address without a name; the viewer reads but does not assign', opts, async () => {
  await db.run("UPDATE users SET name='' WHERE id=?", memberId);
  const list = (await viewer.get('/api/tasks')).data.data;
  assert.ok(list.length >= 3);
  assert.ok(!JSON.stringify(list).includes('as-member@test.de'), 'no email address of the responsible person');
  const t = list.find((x) => x.assigned_user_id === memberId);
  assert.equal((await viewer.put(`/api/tasks/${t.id}`, { assigned_user_id: null })).status, 403);
  await db.run("UPDATE users SET name='Mia Member' WHERE id=?", memberId);
});

test('removing somebody from the team cancels the assignment', opts, async () => {
  assert.equal((await owner.del(`/api/companies/users/${memberId}`)).status, 200);
  const rows = await db.all('SELECT assigned_user_id FROM tasks WHERE assigned_user_id=?', memberId);
  assert.equal(rows.length, 0);
});
