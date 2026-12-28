'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const monitoring = require('../src/monitoring');

const fakePool = { totalCount: 3, idleCount: 2, waitingCount: 0 };

test('monitoring: messages are normalised for grouping', () => {
  assert.equal(monitoring.normalizeMessage('Rechnung 123 von Firma 7 fehlt'), 'Rechnung # von Firma # fehlt');
  assert.equal(monitoring.normalizeMessage('Sitzung 3f2b8c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e abgelaufen'), 'Sitzung <uuid> abgelaufen');
  assert.equal(monitoring.normalizeMessage('x'.repeat(500)).length, 300);
});

test('monitoring: the fingerprint is stable and distinguishes causes', () => {
  const make = (msg) => new Error(msg); // same place in the code
  const a = monitoring.fingerprint(make('Rechnung 1 fehlt'), 'http');
  const b = monitoring.fingerprint(make('Rechnung 2 fehlt'), 'http');
  assert.equal(a, b, 'only the IDs differ ⇒ same fingerprint');
  assert.notEqual(a, monitoring.fingerprint(make('Kunde fehlt'), 'http'));
  assert.notEqual(a, monitoring.fingerprint(make('Rechnung 1 fehlt'), 'scheduler'));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('monitoring: stack frames only from own code, without line numbers', () => {
  const frames = monitoring.appFrames(new Error('x').stack);
  assert.ok(frames.length >= 1);
  assert.ok(frames[0].startsWith('test/monitoring.test.js:'), frames[0]);
  assert.ok(frames.every((f) => !/node_modules|node:internal/.test(f)));
  assert.ok(frames.every((f) => !/:\d+:\d+$/.test(f)));
});

test('monitoring: the route label uses the pattern instead of the concrete URL', () => {
  assert.equal(monitoring.routeLabel({ baseUrl: '/api/invoices', route: { path: '/:id' } }), '/api/invoices/:id');
  assert.equal(monitoring.routeLabel({ baseUrl: '/api/clients', route: { path: '/' } }), '/api/clients');
  assert.equal(monitoring.routeLabel({ baseUrl: '', route: { path: '/api/health' } }), '/api/health');
  assert.equal(monitoring.routeLabel({ route: { path: /^(?!\/api\/).*/ } }), 'spa');
  assert.equal(monitoring.routeLabel({ originalUrl: '/api/gibtsnicht' }), 'unmatched');
  assert.equal(monitoring.routeLabel({ originalUrl: '/css/app.css' }), 'static');
});

test('monitoring: Prometheus output with counters, histogram and pool', () => {
  monitoring.resetMetrics();
  monitoring.observeHttp('GET', '/api/invoices/:id', 200, 0.02);
  monitoring.observeHttp('GET', '/api/invoices/:id', 200, 0.2);
  monitoring.observeHttp('POST', '/api/"quote"', 500, 0.001);
  monitoring.recordSchedulerRun({ duration_ms: 12, errors: ['a', 'b'] });
  const text = monitoring.renderPrometheus({ pool: fakePool, maintenanceActive: false });
  assert.match(text, /# TYPE belegbaum_http_requests_total counter/);
  assert.match(text, /belegbaum_http_requests_total\{method="GET",route="\/api\/invoices\/:id",status="200"\} 2/);
  assert.match(text, /belegbaum_http_request_duration_seconds_bucket\{method="GET",route="\/api\/invoices\/:id",le="0\.01"\} 0/);
  assert.match(text, /belegbaum_http_request_duration_seconds_bucket\{method="GET",route="\/api\/invoices\/:id",le="0\.025"\} 1/);
  assert.match(text, /belegbaum_http_request_duration_seconds_bucket\{method="GET",route="\/api\/invoices\/:id",le="\+Inf"\} 2/);
  assert.match(text, /belegbaum_http_request_duration_seconds_count\{method="GET",route="\/api\/invoices\/:id"\} 2/);
  assert.ok(text.includes('route="/api/\\"quote\\""'), 'quotation marks are escaped');
  assert.match(text, /belegbaum_scheduler_runs_total 1/);
  assert.match(text, /belegbaum_scheduler_job_errors_total 2/);
  assert.match(text, /belegbaum_db_pool_connections\{state="idle"\} 2/);
  assert.match(text, /belegbaum_maintenance_active 0/);
  assert.ok(text.endsWith('\n'));

  const snap = monitoring.snapshot();
  assert.equal(snap.requests_total, 3);
  assert.equal(snap.requests_5xx, 1);
  assert.equal(snap.scheduler.last_error_count, 2);
});

test('monitoring: the times of backups are recorded', () => {
  monitoring.resetMetrics();
  monitoring.recordBackup(true);
  monitoring.recordBackup(false, new Error('pg_dump fehlt'));
  const snap = monitoring.snapshot();
  assert.ok(snap.backup.last_success_at);
  assert.equal(snap.backup.last_error, 'pg_dump fehlt');
  assert.doesNotMatch(monitoring.renderPrometheus({ pool: fakePool, maintenanceActive: true }), /belegbaum_backup_last_success_timestamp_seconds 0\n/);
});

test('monitoring: the metrics token is accepted exactly and only as Bearer', () => {
  const tok = 'geheim-metrik-token-123';
  assert.equal(monitoring.checkMetricsToken(`Bearer ${tok}`, tok), true);
  assert.equal(monitoring.checkMetricsToken('Bearer falsch', tok), false);
  assert.equal(monitoring.checkMetricsToken(tok, tok), false);
  assert.equal(monitoring.checkMetricsToken(undefined, tok), false);
  assert.equal(monitoring.checkMetricsToken('Bearer geheim', 'geheim'), false, 'a token that is too short does not count');
  assert.equal(monitoring.checkMetricsToken('Bearer ', ''), false, 'never valid without a configured token');
});
