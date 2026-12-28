'use strict';

const express = require('express');
const db = require('../db');
const { parseSince, serverNow, RETENTION_DAYS, SAFETY_SECONDS } = require('../sync');
const router = express.Router();

/** Kind in the deletion notes (see migration 0039) → module whose read right may see them. */
const ENTITY_MODULE = {
  clients: 'clients',
  invoices: 'invoices',
  quotes: 'quotes',
  expenses: 'expenses',
  time: 'projects',
  tasks: 'projects',
  projects: 'projects',
  products: 'products',
};

/** At most this many notes per response; beyond that the app should load everything again anyway. */
const MAX_TOMBSTONES = 10000;

/**
 * Records deleted since `since`, per kind (only kinds with a read right), so that the app can remove them from its
 * cache. `since` is mandatory. If it is before the retention period of the notes (90 days) or before a reset of the
 * data (restore), or if there are more than 10 000 hits, `full_resync_required` is set: the app then loads everything
 * again. `server_time` is the state for the next sync (see `src/sync.js`: ask with a margin of `safety_seconds` before
 * it).
 */
router.get('/deleted', async (req, res) => {
  const since = parseSince(req.query.since);
  if (!since) return res.status(400).json({ error: 'Der Zeitpunkt `since` ist erforderlich.' });
  const serverTime = await serverNow();
  const body = { server_time: serverTime, retention_days: RETENTION_DAYS, safety_seconds: SAFETY_SECONDS };

  // Too old (notes already cleaned up) or the data has been reset since (restore): load everything again
  const tooOld = await db.get(
    `SELECT (?::timestamptz < now() - (?::int * interval '1 day')
             OR EXISTS (SELECT 1 FROM sync_resets WHERE reset_at > ?::timestamptz)) AS old`,
    since,
    RETENTION_DAYS,
    since
  );
  if (tooOld.old) return res.json({ data: {}, full_resync_required: true, ...body });

  const readable = Object.keys(ENTITY_MODULE).filter((entity) => req.can(ENTITY_MODULE[entity], 'read'));
  const data = Object.fromEntries(readable.map((entity) => [entity, []]));
  const rows = readable.length
    ? await db.all(
        `SELECT entity, entity_id FROM sync_tombstones
         WHERE company_id=? AND deleted_at > ?::timestamptz AND entity = ANY(?) ORDER BY id LIMIT ?`,
        req.company.id,
        since,
        readable,
        MAX_TOMBSTONES + 1
      )
    : [];
  if (rows.length > MAX_TOMBSTONES) return res.json({ data: {}, full_resync_required: true, ...body });
  for (const row of rows) data[row.entity].push(row.entity_id);
  res.json({ data, full_resync_required: false, ...body });
});

module.exports = router;
