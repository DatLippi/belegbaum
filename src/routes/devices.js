'use strict';

const express = require('express');
const db = require('../db');
const { denyApiToken } = require('../auth');
const { EVENT_IDS } = require('../push');
const router = express.Router();

/**
 * Geräte für Push-Benachrichtigungen (ADR-0012). Nur mit App-Sitzung (ADR-0010) und nie per API-Token: Ein Gerät gehört zu
 * genau einer Sitzung und fällt mit ihr weg (Abmelden, Widerruf, Passwortwechsel). Das Gerätetoken wird nie ausgeliefert.
 */

const MAX_DEVICES_PER_USER = 10;
const PLATFORMS = ['android', 'ios'];
const LOCALES = ['de', 'en'];
/** Gerätetoken von FCM: Buchstaben, Ziffern und `_ - : .`; die Länge ist großzügig begrenzt. */
const TOKEN_RE = /^[A-Za-z0-9_:.-]{20,4096}$/;
const COLUMNS = 'id, platform, locale, events, created_at, last_seen_at';

const { httpError } = require('../errorHandler');

/** Nur Aufrufe aus einer App-Sitzung (Zugriffs-JWT mit `sid`) dürfen Geräte verwalten. */
function requireAppSession(req, res, next) {
  if (req.appSessionId == null) return next(httpError(403, 'Push-Benachrichtigungen gibt es nur in der App-Sitzung.'));
  next();
}
router.use(denyApiToken, requireAppSession);

/** Eingeschaltete Ereignisse: Liste bekannter Ereignisse; fehlt sie, gelten alle. */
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

/** Das Gerät dieser Sitzung (falls registriert) – ohne Token. */
router.get('/', async (req, res) => {
  const rows = await db.all(`SELECT ${COLUMNS} FROM push_devices WHERE user_id=? AND app_session_id=? ORDER BY id`, req.user.id, req.appSessionId);
  res.json({ data: rows });
});

/**
 * Gerät registrieren oder das Token erneuern. Eine Sitzung hat höchstens ein Token (FCM wechselt es gelegentlich); ein Token
 * gehört immer nur einer Zeile: Meldet sich dasselbe Gerät mit einem anderen Konto an, wechselt die Zeile den Besitzer.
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
    // Neues Token der Sitzung ersetzt das alte; zu viele Geräte eines Kontos: die am längsten ungenutzten gehen zuerst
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

/** Ereignisse und Sprache des eigenen Geräts ändern. */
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

/** Gerät abmelden (z. B. wenn der Benutzer Benachrichtigungen ausschaltet). */
router.delete('/:id', async (req, res) => {
  const r = await db.run('DELETE FROM push_devices WHERE id=? AND user_id=? AND app_session_id=?', req.params.id, req.user.id, req.appSessionId);
  if (!r.changes) throw httpError(404, 'Gerät nicht gefunden');
  res.json({ ok: true });
});

module.exports = router;
