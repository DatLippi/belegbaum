'use strict';

/**
 * Monitoring & Fehler-Tracking ohne externe Abhängigkeiten.
 *
 *  - `captureError()` gruppiert Serverfehler per Fingerprint in `error_events`
 *    (Zähler, zuletzt gesehen, Request-ID), schreibt eine strukturierte Logzeile und
 *    leitet optional an Sentry weiter (`SENTRY_DSN`). Wirft nie – Monitoring darf nie
 *    selbst zum Ausfall führen.
 *  - Metriken (HTTP, Fehler, Scheduler, Backup, Prozess, DB-Pool) liegen im Speicher –
 *    wie Rate-Limits pro Prozess – und werden unter /api/metrics im Prometheus-Textformat
 *    ausgeliefert (Bearer `BELEGBAUM_METRICS_TOKEN`).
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

const httpCounts = new Map(); // "METHOD|route|status" → Anzahl
const httpDurations = new Map(); // "METHOD|route" → { buckets[], sum, count }
const errorCounts = new Map(); // source → Anzahl
const scheduler = { runs: 0, errors: 0, last_run_at: null, last_duration_ms: null, last_error_count: 0 };
const backups = { last_success_at: null, last_failure_at: null, last_error: null };
const startedAt = new Date();

/* ------------------------------------------------------------------ *
 * Fehler
 * ------------------------------------------------------------------ */

/** Variable Anteile (IDs, Zahlen, UUIDs) ersetzen, damit gleiche Fehler gruppiert werden. */
function normalizeMessage(message) {
  return String(message || '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\d+/g, '#')
    .slice(0, 300);
}

/** Stackframes aus dem eigenen Code (ohne node_modules), ohne Zeilennummern. */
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

/** Stabiler Fingerprint: Quelle + Typ + normalisierte Meldung + erste drei App-Frames. */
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
 * Erfasst einen Fehler. `ctx`: { source, req, status }.
 * @returns {Promise<string|null>} Fingerprint oder null, wenn die Erfassung selbst scheiterte.
 */
async function captureError(value, ctx = {}) {
  const err = toError(value);
  // Jeder Fehler wird nur einmal erfasst (z. B. im Backup-Modul und danach im Fehlerhandler).
  if (err[CAPTURED]) return null;
  try {
    Object.defineProperty(err, CAPTURED, { value: true });
  } catch {
    /* eingefrorenes Fehlerobjekt – dann eben ohne Markierung */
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
    // Das Wartungs-CLI (scripts/wartung.js) meldet Fehler selbst in Klartext; die JSON-Zeile bliebe dort unlesbar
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
    sentry.client().send(err, { ...info, source, fingerprint: fp }); // fire-and-forget, wirft nie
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
    console.error('Monitoring: Fehler konnte nicht gespeichert werden:', inner.message, '| ursprünglich:', err.message);
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * Metriken
 * ------------------------------------------------------------------ */

/** Routenmuster statt konkreter URL – begrenzt die Zahl der Label-Kombinationen. */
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

/** Kurzfassung für die Admin-Oberfläche. */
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

/** Prometheus-Textformat 0.0.4. */
function renderPrometheus({ pool = db.pool, maintenanceActive = require('./maintenance').active() } = {}) {
  const out = [];
  const metric = (name, type, help) => out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);

  metric('belegbaum_info', 'gauge', 'Version der Anwendung');
  out.push(`belegbaum_info${labels({ version: pkg.version, node: process.version })} 1`);

  metric('belegbaum_http_requests_total', 'counter', 'HTTP-Anfragen nach Methode, Route und Status');
  for (const [key, n] of httpCounts) {
    const [method, route, status] = key.split('|');
    out.push(`belegbaum_http_requests_total${labels({ method, route, status })} ${n}`);
  }

  metric('belegbaum_http_request_duration_seconds', 'histogram', 'Antwortzeit nach Methode und Route');
  for (const [key, d] of httpDurations) {
    const [method, route] = key.split('|');
    BUCKETS.forEach((b, i) => out.push(`belegbaum_http_request_duration_seconds_bucket${labels({ method, route, le: b })} ${d.buckets[i]}`));
    out.push(`belegbaum_http_request_duration_seconds_bucket${labels({ method, route, le: '+Inf' })} ${d.count}`);
    out.push(`belegbaum_http_request_duration_seconds_sum${labels({ method, route })} ${d.sum.toFixed(6)}`);
    out.push(`belegbaum_http_request_duration_seconds_count${labels({ method, route })} ${d.count}`);
  }

  metric('belegbaum_errors_total', 'counter', 'Erfasste Fehler nach Quelle');
  for (const [source, n] of errorCounts) out.push(`belegbaum_errors_total${labels({ source })} ${n}`);

  metric('belegbaum_scheduler_runs_total', 'counter', 'Scheduler-Läufe');
  out.push(`belegbaum_scheduler_runs_total ${scheduler.runs}`);
  metric('belegbaum_scheduler_job_errors_total', 'counter', 'Fehlgeschlagene Scheduler-Jobs');
  out.push(`belegbaum_scheduler_job_errors_total ${scheduler.errors}`);
  metric('belegbaum_scheduler_last_run_timestamp_seconds', 'gauge', 'Zeitpunkt des letzten Scheduler-Laufs');
  out.push(`belegbaum_scheduler_last_run_timestamp_seconds ${ts(scheduler.last_run_at)}`);

  metric('belegbaum_backup_last_success_timestamp_seconds', 'gauge', 'Zeitpunkt des letzten erfolgreichen Backups (seit Prozessstart)');
  out.push(`belegbaum_backup_last_success_timestamp_seconds ${ts(backups.last_success_at)}`);
  metric('belegbaum_backup_last_failure_timestamp_seconds', 'gauge', 'Zeitpunkt des letzten fehlgeschlagenen Backups');
  out.push(`belegbaum_backup_last_failure_timestamp_seconds ${ts(backups.last_failure_at)}`);

  const mem = process.memoryUsage();
  metric('belegbaum_process_uptime_seconds', 'gauge', 'Laufzeit des Prozesses');
  out.push(`belegbaum_process_uptime_seconds ${Math.round(process.uptime())}`);
  metric('belegbaum_process_resident_memory_bytes', 'gauge', 'Belegter Arbeitsspeicher (RSS)');
  out.push(`belegbaum_process_resident_memory_bytes ${mem.rss}`);
  metric('belegbaum_process_heap_used_bytes', 'gauge', 'Belegter Heap');
  out.push(`belegbaum_process_heap_used_bytes ${mem.heapUsed}`);

  metric('belegbaum_db_pool_connections', 'gauge', 'Verbindungen im PostgreSQL-Pool');
  out.push(`belegbaum_db_pool_connections${labels({ state: 'total' })} ${pool.totalCount}`);
  out.push(`belegbaum_db_pool_connections${labels({ state: 'idle' })} ${pool.idleCount}`);
  out.push(`belegbaum_db_pool_connections${labels({ state: 'waiting' })} ${pool.waitingCount}`);

  metric('belegbaum_maintenance_active', 'gauge', '1 während einer Wiederherstellung');
  out.push(`belegbaum_maintenance_active ${maintenanceActive ? 1 : 0}`);

  return out.join('\n') + '\n';
}

/** Zeitkonstanter Vergleich des Metrik-Tokens. */
function checkMetricsToken(authorization, token = process.env.BELEGBAUM_METRICS_TOKEN) {
  // Zu kurze Tokens (erratbar) gelten als nicht gesetzt
  if (!token || String(token).length < 16) return false;
  const given = String(authorization || '').startsWith('Bearer ') ? String(authorization).slice(7) : '';
  const h = (v) => crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(h(given), h(token));
}

/** Nur für Tests: Metriken zurücksetzen. */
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
