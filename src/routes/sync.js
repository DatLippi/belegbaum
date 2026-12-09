'use strict';

const express = require('express');
const db = require('../db');
const { parseSince, serverNow, RETENTION_DAYS, SAFETY_SECONDS } = require('../sync');
const router = express.Router();

/** Art in den Löschvermerken (siehe Migration 0039) → Modul, dessen Leserecht sie sehen darf. */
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

/** Höchstens so viele Vermerke je Antwort; darüber soll die App ohnehin komplett neu laden. */
const MAX_TOMBSTONES = 10000;

/**
 * Seit `since` gelöschte Datensätze je Art (nur Arten mit Leserecht), damit die App sie aus ihrem Zwischenspeicher
 * entfernen kann. `since` ist Pflicht. Liegt es vor der Aufbewahrungszeit der Vermerke (90 Tage) oder vor einem Zurücksetzen
 * des Bestands (Restore) oder gibt es mehr als 10 000 Treffer, ist `full_resync_required` gesetzt: Die App lädt dann alles neu. `server_time` ist der Stand für den
 * nächsten Abgleich (siehe `src/sync.js`: mit `safety_seconds` Abstand davor nachfragen).
 */
router.get('/deleted', async (req, res) => {
  const since = parseSince(req.query.since);
  if (!since) return res.status(400).json({ error: 'Der Zeitpunkt `since` ist erforderlich.' });
  const serverTime = await serverNow();
  const body = { server_time: serverTime, retention_days: RETENTION_DAYS, safety_seconds: SAFETY_SECONDS };

  // Zu alt (Vermerke schon bereinigt) oder der Bestand wurde seither zurückgesetzt (Restore): alles neu laden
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
