'use strict';

/**
 * Monitoring & error tracking without external dependencies.
 *
 *  - `captureError()` groups server errors by fingerprint in `error_events`
 *    (counter, last seen, request ID), writes a structured log line and
 *    optionally forwards them to Sentry (`SENTRY_DSN`). Never throws – monitoring must never
 *    cause an outage itself.
 *  - Metrics (HTTP, errors, scheduler, backup, process, database pool) are held in memory –
 *    per process, like rate limits – and are delivered under /api/metrics in the Prometheus text
 *    format (bearer `BELEGBAUM_METRICS_TOKEN`).
 */

const crypto = require('crypto');
const path = require('path');
const db = require('./db');
const { safePath } = require('./http');
const sentry = require('./sentry');
const pkg = require('../package.json');

const APP_ROOT = path.join(__dirname, '..');
const CAPTURED = Symbol('belegbaum.captured');
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const httpCounts = new Map(); // "METHOD|route|status" → count
const httpDurations = new Map(); // "METHOD|route" → { buckets[], sum, count }
const errorCounts = new Map(); // source → count
const scheduler = { runs: 0, errors: 0, last_run_at: null, last_duration_ms: null, last_error_count: 0 };
const backups = { last_success_at: null, last_failure_at: null, last_error: null };
const startedAt = new Date();

/* ------------------------------------------------------------------ *
 * Errors
 * ------------------------------------------------------------------ */

/** Replace variable parts (IDs, numbers, UUIDs) so that identical errors are grouped. */
function normalizeMessage(message) {
  return String(message || '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\d+/g, '#')
    .slice(0, 300);
}

/** Stack frames from our own code (without node_modules), without line numbers. */
function appFrames(stack) {
  const frames = [];
  for (const line of String(stack || '').split('\n')) {
    const m = /^\s*at (?:(.+?) \()?(.+?):\d+:\d+\)?$/.exec(line);
    if (!m) continue;
    const file = m[2].replace(/^file:\/\//, '');
    if (!file.startsWith(APP_ROOT) || file.includes('node_modules')) continue;
    frames.push(`${path.relative(APP_ROOT, file)}:${m[1] || '<anonym>'}`);
  }
  return frames;
}

/** Stable fingerprint: source + type + normalised message + first three app frames. */
function fingerprint(err, source = 'app') {
  const parts = [source, err.name || 'Error', normalizeMessage(err.message), ...appFrames(err.stack).slice(0, 3)];
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex');
}

function toError(value) {
  if (value instanceof Error) return value;
  const e = new Error(typeof value === 'string' ? value : JSON.stringify(value));
  e.name = 'NonError';
  return e;
}

/**
 * Captures an error. `ctx`: { source, req, status }.
 * @returns {Promise<string|null>} fingerprint, or null if capturing itself failed.
 */
async function captureError(value, ctx = {}) {
  const err = toError(value);
  // Every error is captured only once (e.g. in the backup module and then in the error handler).
  if (err[CAPTURED]) return null;
  try {
    Object.defineProperty(err, CAPTURED, { value: true });
  } catch {
    /* frozen error object – then without a marker */
  }
  const source = ctx.source || 'app';
  const req = ctx.req || null;
  const info = {
    requestId: req ? req.id : null,
    method: req ? req.method : null,
    path: req && req.originalUrl ? safePath(req.originalUrl).split('?')[0] : null,
    status: ctx.status || null,
    userId: req && req.user ? req.user.id : null,
    companyId: req && req.company ? req.company.id : null,
  };
  errorCounts.set(source, (errorCounts.get(source) || 0) + 1);
  try {
    const fp = fingerprint(err, source);
    // The maintenance CLI (scripts/maintenance.js) reports errors itself in plain text; the JSON line would be unreadable
    // there
    if (!process.env.BELEGBAUM_CLI) console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        type: 'error',
        source,
        id: info.requestId,
        fingerprint: fp.slice(0, 12),
        name: err.name,
        message: err.message,
        method: info.method,
        path: info.path,
        status: info.status,
        stack: err.stack,
      })
    );
    sentry.client().send(err, { ...info, source, fingerprint: fp }); // fire-and-forget, never throws
    await db.run(
      `INSERT INTO error_events (fingerprint, source, name, message, stack, last_request_id, last_method, last_path, last_status, last_user_id, last_company_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (fingerprint) DO UPDATE SET
         count = error_events.count + 1, last_seen = now(), message = EXCLUDED.message, stack = EXCLUDED.stack,
         last_request_id = EXCLUDED.last_request_id, last_method = EXCLUDED.last_method, last_path = EXCLUDED.last_path,
         last_status = EXCLUDED.last_status, last_user_id = EXCLUDED.last_user_id, last_company_id = EXCLUDED.last_company_id,
         resolved = false`,
      fp,
      source,
      String(err.name || 'Error').slice(0, 200),
      String(err.message || '').slice(0, 2000),
      String(err.stack || '').slice(0, 8000),
      info.requestId,
      info.method,
      info.path,
      info.status,
      info.userId,
      info.companyId
    );
    return fp;
  } catch (inner) {
    console.error('Monitoring: could not store the error:', inner.message, '| original:', err.message);
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * Metrics
 * ------------------------------------------------------------------ */

/** Route pattern instead of the concrete URL – limits the number of label combinations. */
function routeLabel(req) {
  if (req.route && req.route.path !== undefined) {
    if (typeof req.route.path !== 'string') return 'spa';
    const p = req.route.path === '/' && req.baseUrl ? '' : req.route.path;
    return (req.baseUrl || '') + p;
  }
  return String(req.originalUrl || '').startsWith('/api/') ? 'unmatched' : 'static';
}

function observeHttp(method, route, status, seconds) {
  const key = `${method}|${route}|${status}`;
  httpCounts.set(key, (httpCounts.get(key) || 0) + 1);
  const dkey = `${method}|${route}`;
  let d = httpDurations.get(dkey);
  if (!d) {
    d = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    httpDurations.set(dkey, d);
  }
  BUCKETS.forEach((b, i) => {
    if (seconds <= b) d.buckets[i] += 1;
  });
  d.sum += seconds;
  d.count += 1;
}

function metricsMiddleware() {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      observeHttp(req.method, routeLabel(req), res.statusCode, Number(process.hrtime.bigint() - start) / 1e9);
    });
    next();
  };
}

function recordSchedulerRun(summary) {
  scheduler.runs += 1;
  scheduler.last_run_at = new Date().toISOString();
  scheduler.last_duration_ms = summary.duration_ms ?? null;
  scheduler.last_error_count = summary.errors ? summary.errors.length : 0;
  scheduler.errors += scheduler.last_error_count;
}

function recordBackup(ok, error = null) {
  if (ok) backups.last_success_at = new Date().toISOString();
  else {
    backups.last_failure_at = new Date().toISOString();
    backups.last_error = error ? String(error.message || error) : null;
  }
}

/** Summary for the admin interface. */
function snapshot() {
  let requests = 0;
  let serverErrors = 0;
  for (const [key, n] of httpCounts) {
    requests += n;
    if (Number(key.split('|')[2]) >= 500) serverErrors += n;
  }
  return {
    started_at: startedAt.toISOString(),
    requests_total: requests,
    requests_5xx: serverErrors,
    errors_by_source: Object.fromEntries(errorCounts),
    scheduler: { ...scheduler },
    backup: { ...backups },
  };
}

const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labels = (obj) => `{${Object.entries(obj).map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}`;
const ts = (iso) => (iso ? Math.round(new Date(iso).getTime() / 1000) : 0);

/** Prometheus text format 0.0.4. */
function renderPrometheus({ pool = db.pool, maintenanceActive = require('./maintenance').active() } = {}) {
  const out = [];
  const metric = (name, type, help) => out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);

  metric('belegbaum_info', 'gauge', 'Version of the application');
  out.push(`belegbaum_info${labels({ version: pkg.version, node: process.version })} 1`);

  metric('belegbaum_http_requests_total', 'counter', 'HTTP requests by method, route and status');
  for (const [key, n] of httpCounts) {
    const [method, route, status] = key.split('|');
    out.push(`belegbaum_http_requests_total${labels({ method, route, status })} ${n}`);
  }

  metric('belegbaum_http_request_duration_seconds', 'histogram', 'Response time by method and route');
  for (const [key, d] of httpDurations) {
    const [method, route] = key.split('|');
    BUCKETS.forEach((b, i) => out.push(`belegbaum_http_request_duration_seconds_bucket${labels({ method, route, le: b })} ${d.buckets[i]}`));
    out.push(`belegbaum_http_request_duration_seconds_bucket${labels({ method, route, le: '+Inf' })} ${d.count}`);
    out.push(`belegbaum_http_request_duration_seconds_sum${labels({ method, route })} ${d.sum.toFixed(6)}`);
    out.push(`belegbaum_http_request_duration_seconds_count${labels({ method, route })} ${d.count}`);
  }

  metric('belegbaum_errors_total', 'counter', 'Recorded errors by source');
  for (const [source, n] of errorCounts) out.push(`belegbaum_errors_total${labels({ source })} ${n}`);

  metric('belegbaum_scheduler_runs_total', 'counter', 'Scheduler runs');
  out.push(`belegbaum_scheduler_runs_total ${scheduler.runs}`);
  metric('belegbaum_scheduler_job_errors_total', 'counter', 'Failed scheduler jobs');
  out.push(`belegbaum_scheduler_job_errors_total ${scheduler.errors}`);
  metric('belegbaum_scheduler_last_run_timestamp_seconds', 'gauge', 'Time of the last scheduler run');
  out.push(`belegbaum_scheduler_last_run_timestamp_seconds ${ts(scheduler.last_run_at)}`);

  metric('belegbaum_backup_last_success_timestamp_seconds', 'gauge', 'Time of the last successful backup (since the process started)');
  out.push(`belegbaum_backup_last_success_timestamp_seconds ${ts(backups.last_success_at)}`);
  metric('belegbaum_backup_last_failure_timestamp_seconds', 'gauge', 'Time of the last failed backup');
  out.push(`belegbaum_backup_last_failure_timestamp_seconds ${ts(backups.last_failure_at)}`);

  const alerts = require('./failureAlerts').snapshot();
  metric('belegbaum_failure_alert', 'gauge', '1 while a fault of this kind is open (src/failureAlerts.js)');
  for (const [kind, open] of Object.entries(alerts.faults)) out.push(`belegbaum_failure_alert${labels({ kind })} ${open ? 1 : 0}`);
  metric('belegbaum_failure_alerts_last_check_timestamp_seconds', 'gauge', 'Time of the last run of the failure alerts');
  out.push(`belegbaum_failure_alerts_last_check_timestamp_seconds ${ts(alerts.last_check_at)}`);

  const mem = process.memoryUsage();
  metric('belegbaum_process_uptime_seconds', 'gauge', 'Uptime of the process');
  out.push(`belegbaum_process_uptime_seconds ${Math.round(process.uptime())}`);
  metric('belegbaum_process_resident_memory_bytes', 'gauge', 'Memory in use (RSS)');
  out.push(`belegbaum_process_resident_memory_bytes ${mem.rss}`);
  metric('belegbaum_process_heap_used_bytes', 'gauge', 'Heap in use');
  out.push(`belegbaum_process_heap_used_bytes ${mem.heapUsed}`);

  metric('belegbaum_db_pool_connections', 'gauge', 'Connections in the PostgreSQL pool');
  out.push(`belegbaum_db_pool_connections${labels({ state: 'total' })} ${pool.totalCount}`);
  out.push(`belegbaum_db_pool_connections${labels({ state: 'idle' })} ${pool.idleCount}`);
  out.push(`belegbaum_db_pool_connections${labels({ state: 'waiting' })} ${pool.waitingCount}`);

  metric('belegbaum_maintenance_active', 'gauge', '1 during a restore');
  out.push(`belegbaum_maintenance_active ${maintenanceActive ? 1 : 0}`);

  return out.join('\n') + '\n';
}

/** Constant-time comparison of the metrics token. */
function checkMetricsToken(authorization, token = process.env.BELEGBAUM_METRICS_TOKEN) {
  // Tokens that are too short (guessable) count as not set
  if (!token || String(token).length < 16) return false;
  const given = String(authorization || '').startsWith('Bearer ') ? String(authorization).slice(7) : '';
  const h = (v) => crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(h(given), h(token));
}

/** For tests only: reset the metrics. */
function resetMetrics() {
  httpCounts.clear();
  httpDurations.clear();
  errorCounts.clear();
  Object.assign(scheduler, { runs: 0, errors: 0, last_run_at: null, last_duration_ms: null, last_error_count: 0 });
  Object.assign(backups, { last_success_at: null, last_failure_at: null, last_error: null });
}

module.exports = {
  captureError,
  fingerprint,
  normalizeMessage,
  appFrames,
  routeLabel,
  observeHttp,
  metricsMiddleware,
  recordSchedulerRun,
  recordBackup,
  snapshot,
  renderPrometheus,
  checkMetricsToken,
  resetMetrics,
};
