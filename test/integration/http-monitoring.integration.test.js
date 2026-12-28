'use strict';

/**
 * E2E: monitoring & error tracking via the HTTP API (metrics, error list,
 * status, maintenance mode) against the test database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, ADMIN_EMAIL, METRICS_TOKEN } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let admin;
let owner;
let monitoring;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: ADMIN_EMAIL, companyName: 'Admin GmbH' });
  await seedUser({ email: 'owner@test.de', companyName: 'Andere GmbH' });
  monitoring = require('../../src/monitoring');
  monitoring.resetMetrics();
  admin = app.client();
  await admin.login(ADMIN_EMAIL);
  owner = app.client();
  await owner.login('owner@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

/** Waits until the (asynchronous) error capture has arrived in the database. */
async function waitForErrors(client, predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await client.get('/api/monitoring/errors?resolved=all');
    if (predicate(res.data.data) || Date.now() > deadline) return res.data.data;
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('Metriken: nur mit Token, Prometheus-Format mit Routenmustern', opts, async () => {
  const anon = app.client();
  assert.equal((await anon.get('/api/metrics')).status, 401);
  assert.equal((await anon.get('/api/metrics', { headers: { Authorization: 'Bearer falsch' } })).status, 401);
  // A session cookie does not replace the metrics token
  assert.equal((await admin.get('/api/metrics')).status, 401);

  await admin.get('/api/clients/123456'); // 404 via a route pattern
  const res = await anon.get('/api/metrics', { headers: { Authorization: `Bearer ${METRICS_TOKEN}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  assert.match(res.data, /belegbaum_http_requests_total\{method="POST",route="\/api\/auth\/login",status="200"\} \d+/);
  assert.match(res.data, /route="\/api\/clients\/:id",status="404"/);
  assert.doesNotMatch(res.data, /\/api\/clients\/123456/, 'keine konkreten IDs als Label');
  assert.match(res.data, /belegbaum_db_pool_connections\{state="total"\} \d+/);
});

test('Fehler-Tracking: echter 500 im Request wird mit Request-ID erfasst', opts, async () => {
  // Mini app with the same building blocks as server.js (requestId + central error handler)
  const express = require('express');
  const { requestId } = require('../../src/http');
  const { createErrorHandler } = require('../../src/errorHandler');
  const mini = express();
  mini.use(requestId());
  mini.get('/boom/:id', (req) => {
    throw new Error(`Rechnung ${req.params.id} ist kaputt`);
  });
  mini.use(createErrorHandler({ capture: monitoring.captureError }));
  const server = await new Promise((resolve) => {
    const s = mini.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = /** @type {import('net').AddressInfo} */ (server.address());
    const r1 = await fetch(`http://127.0.0.1:${port}/boom/1`);
    const b1 = await r1.json();
    assert.equal(r1.status, 500);
    assert.ok(b1.request_id);
    await fetch(`http://127.0.0.1:${port}/boom/2`, { headers: { 'X-Request-Id': 'req-zwei' } });

    const list = await waitForErrors(admin, (rows) => rows.some((e) => e.count === 2));
    const entry = list.find((e) => /Rechnung \d+ ist kaputt/.test(e.message));
    assert.ok(entry, 'Fehler nicht erfasst');
    assert.equal(entry.count, 2, 'gleiche Ursache mit anderer ID wird gruppiert');
    assert.equal(entry.source, 'http');
    assert.equal(entry.last_status, 500);
    assert.equal(entry.last_path, '/boom/2');
    assert.equal(entry.last_request_id, 'req-zwei');

    const detail = await admin.get(`/api/monitoring/errors/${entry.id}`);
    assert.equal(detail.status, 200);
    assert.match(detail.data.data.stack, /http-monitoring\.integration\.test\.js/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Fehler-Tracking: erledigen, erneutes Auftreten öffnet wieder, Aufräumen', opts, async () => {
  const make = (n) => new Error(`Scheduler-Job ${n} fehlgeschlagen`);
  assert.ok(await monitoring.captureError(make(1), { source: 'scheduler:test' }));
  const [entry] = (await admin.get('/api/monitoring/errors')).data.data.filter((e) => e.source === 'scheduler:test');
  assert.ok(entry);

  assert.equal((await admin.post(`/api/monitoring/errors/${entry.id}/resolve`)).status, 200);
  assert.ok(!(await admin.get('/api/monitoring/errors')).data.data.some((e) => e.id === entry.id), 'offen-Liste ohne Erledigte');
  assert.ok((await admin.get('/api/monitoring/errors?resolved=1')).data.data.some((e) => e.id === entry.id));

  await monitoring.captureError(make(2), { source: 'scheduler:test' });
  const reopened = (await admin.get(`/api/monitoring/errors/${entry.id}`)).data.data;
  assert.equal(reopened.resolved, false);
  assert.equal(reopened.count, 2);

  // The same error object is counted only once
  const once = make(3);
  await monitoring.captureError(once, { source: 'scheduler:test' });
  assert.equal(await monitoring.captureError(once, { source: 'http' }), null);
  assert.equal((await admin.get(`/api/monitoring/errors/${entry.id}`)).data.data.count, 3);

  await admin.post(`/api/monitoring/errors/${entry.id}/resolve`);
  const del = await admin.del('/api/monitoring/errors');
  assert.equal(del.status, 200);
  assert.ok(del.data.deleted >= 1);
  assert.equal((await admin.get(`/api/monitoring/errors/${entry.id}`)).status, 404);
  assert.equal((await admin.post('/api/monitoring/errors/999999/resolve')).status, 404);
});

test('Status: Übersicht für Instanz-Admins, gesperrt für andere', opts, async () => {
  assert.equal((await owner.get('/api/monitoring/status')).status, 403);
  assert.equal((await owner.get('/api/monitoring/errors')).status, 403);
  const res = await admin.get('/api/monitoring/status');
  assert.equal(res.status, 200);
  const s = res.data.data;
  assert.equal(s.db.ok, true);
  assert.equal(typeof s.errors.open, 'number');
  assert.equal(s.metrics.enabled, true);
  assert.equal(s.sentry.enabled, false);
  assert.equal(s.scheduler.enabled, false);
  assert.equal(s.maintenance.active, false);
  assert.ok(s.requests.total > 0);
});

test('Ungültige Eingaben (Datum) sind 400 und landen nicht im Fehler-Tracking', opts, async () => {
  const before = (await admin.get('/api/monitoring/errors?resolved=all')).data.total;
  const res = await admin.put('/api/settings/company', { lock_date: 'abc' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error, 'Ungültiges Datum.');
  assert.equal((await admin.get('/api/monitoring/errors?resolved=all')).data.total, before);
});

test('Wartungsmodus: API 503, Health und Metriken erreichbar', opts, async () => {
  const maintenance = require('../../src/maintenance');
  maintenance.enter('test');
  try {
    const blocked = await admin.get('/api/clients');
    assert.equal(blocked.status, 503);
    assert.equal(blocked.data.maintenance, true);
    assert.equal((await admin.get('/api/ready')).status, 503);
    assert.equal((await admin.get('/api/health')).status, 200);
    const metrics = await admin.get('/api/metrics', { headers: { Authorization: `Bearer ${METRICS_TOKEN}` } });
    assert.equal(metrics.status, 200);
    assert.match(metrics.data, /belegbaum_maintenance_active 1/);
  } finally {
    maintenance.leave();
  }
  assert.equal((await admin.get('/api/clients')).status, 200);
});
