'use strict';

const express = require('express');
const db = require('../db');
const { denyApiToken } = require('../auth');
const { EVENT_IDS } = require('../push');
const router = express.Router();

/**
 * Devices for push notifications (ADR-0012). Only with an app session (ADR-0010) and never via an API token: a device
 * belongs to exactly one session and goes away with it (sign-out, revocation, password change). The device token is
 * never delivered.
 */

const MAX_DEVICES_PER_USER = 10;
const PLATFORMS = ['android', 'ios'];
const LOCALES = ['de', 'en'];
/** Device token of FCM: letters, digits and `_ - : .`; the length is limited generously. */
const TOKEN_RE = /^[A-Za-z0-9_:.-]{20,4096}$/;
const COLUMNS = 'id, platform, locale, events, created_at, last_seen_at';

const { httpError } = require('../errorHandler');

/** Only calls from an app session (access JWT with `sid`) may manage devices. */
function requireAppSession(req, res, next) {
  if (req.appSessionId == null) return next(httpError(403, 'Push-Benachrichtigungen gibt es nur in der App-Sitzung.'));
  next();
}
router.use(denyApiToken, requireAppSession);

/** Events switched on: list of known events; if it is missing, all apply. */
function parseEvents(value) {
  if (value === undefined || value === null) return EVENT_IDS;
  if (!Array.isArray(value) || value.some((e) => typeof e !== 'string')) throw httpError(400, 'Ereignisse müssen eine Liste von Namen sein.');
  const unknown = value.filter((e) => !EVENT_IDS.includes(e));
  if (unknown.length) throw httpError(400, 'Unbekanntes Ereignis');
  return [...new Set(value)];
}

function parseLocale(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (!LOCALES.includes(value)) throw httpError(400, 'Unbekannte Sprache.');
  return value;
}

/** The device of this session (if registered) – without the token. */
router.get('/', async (req, res) => {
  const rows = await db.all(`SELECT ${COLUMNS} FROM push_devices WHERE user_id=? AND app_session_id=? ORDER BY id`, req.user.id, req.appSessionId);
  res.json({ data: rows });
});

/**
 * Register a device or renew the token. A session has at most one token (FCM changes it occasionally); a token
 * always belongs to only one row: if the same device signs in with a different account, the row changes owner.
 */
router.post('/', async (req, res) => {
  const b = req.body || {};
  if (typeof b.fcm_token !== 'string' || !TOKEN_RE.test(b.fcm_token)) throw httpError(400, 'Ungültiges Gerätetoken.');
  const platform = b.platform === undefined ? 'android' : b.platform;
  if (!PLATFORMS.includes(platform)) throw httpError(400, 'Unbekannte Plattform.');
  const events = parseEvents(b.events);
  const locale = parseLocale(b.locale, req.user.locale === 'en' ? 'en' : 'de');

  const device = await db.tx(async (t) => {
    const row = await t.get(
      `INSERT INTO push_devices (user_id, app_session_id, fcm_token, platform, locale, events)
       VALUES (?,?,?,?,?,?::jsonb)
       ON CONFLICT (fcm_token) DO UPDATE SET user_id=EXCLUDED.user_id, app_session_id=EXCLUDED.app_session_id,
         platform=EXCLUDED.platform, locale=EXCLUDED.locale, events=EXCLUDED.events, last_seen_at=now()
       RETURNING ${COLUMNS}`,
      req.user.id,
      req.appSessionId,
      b.fcm_token,
      platform,
      locale,
      JSON.stringify(events)
    );
    // A new token of the session replaces the old one; too many devices of an account: those unused the longest go
    // first
    await t.run('DELETE FROM push_devices WHERE app_session_id=? AND id<>?', req.appSessionId, row.id);
    await t.run(
      `DELETE FROM push_devices WHERE user_id=? AND id NOT IN
         (SELECT id FROM push_devices WHERE user_id=? ORDER BY last_seen_at DESC, id DESC LIMIT ?)`,
      req.user.id,
      req.user.id,
      MAX_DEVICES_PER_USER
    );
    return row;
  });
  res.status(201).json({ data: device });
});

/** Change events and language of one's own device. */
router.put('/:id', async (req, res) => {
  const b = req.body || {};
  const cur = await db.get('SELECT id, locale, events FROM push_devices WHERE id=? AND user_id=? AND app_session_id=?', req.params.id, req.user.id, req.appSessionId);
  if (!cur) throw httpError(404, 'Gerät nicht gefunden');
  const events = b.events === undefined ? cur.events : parseEvents(b.events);
  const locale = parseLocale(b.locale, cur.locale);
  const row = await db.get(
    `UPDATE push_devices SET events=?::jsonb, locale=?, last_seen_at=now() WHERE id=? AND user_id=? AND app_session_id=? RETURNING ${COLUMNS}`,
    JSON.stringify(events),
    locale,
    cur.id,
    req.user.id,
    req.appSessionId
  );
  res.json({ data: row });
});

/** Unregister a device (e.g. when the user switches notifications off). */
router.delete('/:id', async (req, res) => {
  const r = await db.run('DELETE FROM push_devices WHERE id=? AND user_id=? AND app_session_id=?', req.params.id, req.user.id, req.appSessionId);
  if (!r.changes) throw httpError(404, 'Gerät nicht gefunden');
  res.json({ ok: true });
});

module.exports = router;
