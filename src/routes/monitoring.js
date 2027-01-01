'use strict';

const express = require('express');
const db = require('../db');
const monitoring = require('../monitoring');
const maintenance = require('../maintenance');
const sentry = require('../sentry');
const { requireInstanceAdmin } = require('../auth');
const { parsePagination, fetchPage } = require('../pagination');
const pkg = require('../../package.json');
const router = express.Router();

// Operating data concerns the whole instance – only for instance administrators.
router.use(requireInstanceAdmin);

/** Overview for the tab "System & errors". */
router.get('/status', async (req, res) => {
  let dbOk = true;
  try {
    await db.get('SELECT 1 AS ok');
  } catch {
    dbOk = false;
  }
  const errors = dbOk ? await db.get('SELECT COUNT(*) FILTER (WHERE NOT resolved) AS open, COUNT(*) AS total FROM error_events') : null;
  let lastBackup = null;
  try {
    const [newest] = await require('../backup').listBackups();
    if (newest) lastBackup = { name: newest.name, kind: newest.kind, created_at: newest.created_at, size: newest.size };
  } catch {
    /* backup directory not readable – show as "none" in the status */
  }
  const snap = monitoring.snapshot();
  res.json({
    data: {
      version: pkg.version,
      node: process.version,
      uptime_s: Math.round(process.uptime()),
      started_at: snap.started_at,
      db: { ok: dbOk, pool: { total: db.pool.totalCount, idle: db.pool.idleCount, waiting: db.pool.waitingCount } },
      maintenance: maintenance.status(),
      requests: { total: snap.requests_total, server_errors: snap.requests_5xx },
      errors: { open: errors ? errors.open : null, total: errors ? errors.total : null, by_source: snap.errors_by_source },
      scheduler: { enabled: process.env.BELEGBAUM_SCHEDULER !== '0', ...snap.scheduler },
      backup: {
        last: lastBackup,
        auto_interval_h: Number(process.env.BELEGBAUM_BACKUP_INTERVAL_H || 0),
        ...snap.backup,
      },
      sentry: { enabled: sentry.client().enabled },
      metrics: { enabled: !!process.env.BELEGBAUM_METRICS_TOKEN },
    },
  });
});

/** Failure alerts: state of every check, for the dashboard and the tab "System & errors". */
router.get('/alerts', async (req, res) => {
  res.json({ data: await require('../failureAlerts').overview() });
});

/** Grouped errors; `resolved=0` (default) open, `1` resolved, `all` all. */
router.get('/errors', async (req, res) => {
  const filter = req.query.resolved === '1' ? 'resolved' : req.query.resolved === 'all' ? 'TRUE' : 'NOT resolved';
  const { rows, total, limit, offset } = await fetchPage(
    `SELECT id, source, name, message, count, first_seen, last_seen, last_request_id, last_method, last_path, last_status, resolved
     FROM error_events WHERE ${filter} ORDER BY last_seen DESC, id DESC`,
    `SELECT COUNT(*) AS n FROM error_events WHERE ${filter}`,
    [],
    parsePagination(req.query)
  );
  res.json({ data: rows, total, limit, offset });
});

router.get('/errors/:id', async (req, res) => {
  const row = await db.get('SELECT * FROM error_events WHERE id=?', req.params.id);
  if (!row) return res.status(404).json({ error: 'Error entry not found' });
  res.json({ data: row });
});

router.post('/errors/:id/resolve', async (req, res) => {
  const r = await db.run('UPDATE error_events SET resolved=true WHERE id=?', req.params.id);
  if (!r.changes) return res.status(404).json({ error: 'Error entry not found' });
  res.json({ ok: true });
});

/** Tidy up resolved entries. */
router.delete('/errors', async (req, res) => {
  const r = await db.run('DELETE FROM error_events WHERE resolved=true');
  res.json({ ok: true, deleted: r.changes });
});

module.exports = router;
