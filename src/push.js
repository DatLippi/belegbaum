'use strict';

/**
 * Push-Benachrichtigungen für die Mobile App über Firebase Cloud Messaging, HTTP v1 (ADR-0012).
 *
 * - Ohne `BELEGBAUM_FCM_CREDENTIALS` ist Push abgeschaltet: alle Funktionen sind dann stille No-ops, nichts schlägt fehl.
 * - Ziele sind fest verdrahtet (`oauth2.googleapis.com`, `fcm.googleapis.com`), keine benutzerdefinierten URLs; deshalb kein
 *   `netGuard`. Die Adresse für das OAuth-Token wird NICHT aus der Zugangsdatei übernommen.
 * - Empfänger bestimmt der Versand selbst: aktive App-Sitzung + aktuelle Mitgliedschaft der Firma + Leserecht auf das Modul
 *   des Ereignisses + das Ereignis ist am Gerät eingeschaltet. Mehr Entscheidungen hat der Aufrufer nicht zu treffen.
 * - Die Nachricht enthält nur ein allgemeines Ereignis und IDs, nie Beträge oder Kundennamen (Sperrbildschirm). Die App lädt
 *   die Einzelheiten nach dem Tippen selbst – mit den Rechten des angemeldeten Benutzers.
 * - Der Versand blockiert nie den Geschäftsvorgang: `notifyAsync()` fängt jeden Fehler ab und meldet ihn nur ans Monitoring.
 */
const crypto = require('crypto');
const fs = require('fs');
const db = require('./db');
const permissions = require('./permissions');
const monitoring = require('./monitoring');
const { businessToday } = require('./utils');
const { MAX_AGE_DAYS } = require('./appSessions');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_HOST = 'fcm.googleapis.com';
const ALLOWED_HOSTS = new Set([FCM_HOST, 'oauth2.googleapis.com']);
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const REQUEST_TIMEOUT_MS = 10000;
/** Zugriffs-Token der Google-API gelten eine Stunde; früher erneuern, damit keines mitten im Versand abläuft. */
const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;
/** Mehr Geräte je Ereignis und Firma werden nicht bedient (Schutz vor einer Flut bei fehlerhaften Registrierungen). */
const MAX_DEVICES_PER_EVENT = 200;
/** Gleichzeitige Anfragen an FCM je Ereignis. */
const SEND_CONCURRENCY = 10;
/** Nach so vielen Übertragungsfehlern in einem Ereignis bricht der Versand ab (FCM gestört: nicht 200 Zeitlimits abwarten). */
const MAX_FAILURES_PER_EVENT = 5;
/** Höchstens so viele überfällige Rechnungen je Firma und Lauf werden zum Entdoppeln beansprucht. */
const OVERDUE_BATCH = 500;
/** Einträge in `push_sent` älter als das (Tage) werden entfernt – spätestens dann ist die Rechnung längst abgeschlossen. */
const SENT_RETENTION_DAYS = 400;

/** Ereignis → Modul, dessen Leserecht Empfänger haben müssen, und Texte je Sprache (ohne Namen/Beträge). */
const EVENTS = {
  payment_received: {
    module: 'payments',
    text: { de: ['Zahlung eingegangen', 'Eine Zahlung wurde gebucht.'], en: ['Payment received', 'A payment has been booked.'] },
  },
  quote_accepted: {
    module: 'quotes',
    text: { de: ['Angebot angenommen', 'Ein Angebot wurde angenommen.'], en: ['Quote accepted', 'A quote has been accepted.'] },
  },
  invoice_overdue: {
    module: 'invoices',
    text: { de: ['Rechnung überfällig', 'Eine Rechnung ist überfällig.'], en: ['Invoice overdue', 'An invoice is overdue.'] },
  },
  einvoice_received: {
    module: 'expenses',
    text: { de: ['E-Rechnung empfangen', 'Eine E-Rechnung wurde erfasst.'], en: ['E-invoice received', 'An e-invoice has been recorded.'] },
  },
};
const EVENT_IDS = Object.keys(EVENTS);
const ENTITIES = ['invoice', 'invoices', 'quote', 'expense'];

/* ------------------------------------------------------------------ Zugangsdaten */

/**
 * Service-Account aus `BELEGBAUM_FCM_CREDENTIALS` (JSON-Text oder Pfad zu einer JSON-Datei, vom Betreiber gesetzt).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ credentials: { project_id: string, client_email: string, private_key: string } | null, problem: string | null }}
 */
function readCredentials(env = process.env) {
  const raw = String(env.BELEGBAUM_FCM_CREDENTIALS || '').trim();
  if (!raw) return { credentials: null, problem: null };
  let text = raw;
  if (!raw.startsWith('{')) {
    try {
      text = fs.readFileSync(raw, 'utf8');
    } catch (_) {
      return { credentials: null, problem: 'BELEGBAUM_FCM_CREDENTIALS: Datei nicht lesbar – Push ist abgeschaltet.' };
    }
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch (_) {
    return { credentials: null, problem: 'BELEGBAUM_FCM_CREDENTIALS: kein gültiges JSON – Push ist abgeschaltet.' };
  }
  const ok = json && typeof json === 'object' && ['project_id', 'client_email', 'private_key'].every((k) => typeof json[k] === 'string' && json[k]);
  if (!ok) return { credentials: null, problem: 'BELEGBAUM_FCM_CREDENTIALS: project_id, client_email oder private_key fehlt – Push ist abgeschaltet.' };
  if (!/^[a-z0-9-]{4,64}$/.test(json.project_id)) return { credentials: null, problem: 'BELEGBAUM_FCM_CREDENTIALS: ungültige project_id – Push ist abgeschaltet.' };
  return { credentials: { project_id: json.project_id, client_email: json.client_email, private_key: json.private_key }, problem: null };
}

/** Zugangsdaten werden einmal gelesen und dann gemerkt (`reset()` für Tests). */
let loaded = null;
const credentials = () => {
  if (!loaded) loaded = readCredentials();
  return loaded.credentials;
};

/** Läuft Push? (Zugangsdaten vorhanden und gültig.) */
const isEnabled = () => credentials() !== null;

/** Beschreibung eines Konfigurationsproblems für die Startwarnungen (`null`, wenn alles stimmt oder Push bewusst aus ist). */
const configProblem = (env = process.env) => readCredentials(env).problem;

/* ------------------------------------------------------------------ Übertragung */

/**
 * Standard-Übertragung: nur die beiden festen Google-Hosts, mit Zeitlimit.
 * @param {{ url: string, method?: string, headers?: Record<string,string>, body?: string }} req
 * @returns {Promise<{ status: number, json: any }>}
 */
async function httpTransport({ url, method = 'POST', headers = {}, body }) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname)) throw new Error(`Push: Ziel ${target.hostname} nicht erlaubt`);
  const res = await fetch(target, { method, headers, body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'error' });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (_) {
    json = null;
  }
  return { status: res.status, json };
}

let transport = httpTransport;
/** Für Tests: eigene Übertragung einsetzen; `null` stellt die echte wieder her. */
const setTransport = (fn) => {
  transport = fn || httpTransport;
};

const base64url = (input) => Buffer.from(input).toString('base64url');

/** Zugriffs-Token der Google-API per signiertem Service-Account-JWT (RS256), gemerkt bis kurz vor Ablauf. */
let cachedToken = null;
/** Läuft schon ein Abruf, warten alle anderen darauf (zehn gleichzeitige Sendungen holen nicht zehn Token). */
let tokenRequest = null;
function accessToken() {
  if (cachedToken && cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) return Promise.resolve(cachedToken.token);
  if (!tokenRequest) {
    tokenRequest = fetchAccessToken().finally(() => {
      tokenRequest = null;
    });
  }
  return tokenRequest;
}

async function fetchAccessToken() {
  const now = Date.now();
  const cred = credentials();
  const iat = Math.floor(now / 1000);
  const claims = { iss: cred.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), cred.private_key).toString('base64url');
  const res = await transport({
    url: TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }).toString(),
  });
  if (res.status !== 200 || !res.json || typeof res.json.access_token !== 'string') throw new Error(`Push: Zugriffs-Token nicht erhalten (HTTP ${res.status})`);
  cachedToken = { token: res.json.access_token, expiresAt: now + (Number(res.json.expires_in) || 3600) * 1000 };
  return cachedToken.token;
}

/** Hat FCM das Gerätetoken als ungültig/abgemeldet zurückgewiesen? (Dann wird es gelöscht.) */
function isDeadToken(status, json) {
  const error = json && json.error;
  if (!error) return false;
  const codes = Array.isArray(error.details) ? error.details.map((d) => d && d.errorCode) : [];
  // Nur ausdrücklich „abgemeldet“: Ein 404 aus anderem Grund (falsches Projekt, Proxy) darf keine Registrierungen löschen
  if (codes.includes('UNREGISTERED')) return true;
  return status === 400 && error.status === 'INVALID_ARGUMENT' && /registration token/i.test(String(error.message || ''));
}

/**
 * Eine Nachricht an ein Gerät. `'ok'`, `'dead'` (Token löschen) oder wirft bei sonstigen Fehlern.
 * @param {string} token
 * @param {{ title: string, body: string, data: Record<string,string> }} message
 */
async function sendToToken(token, message) {
  const cred = credentials();
  const send = async () =>
    transport({
      url: `https://${FCM_HOST}/v1/projects/${cred.project_id}/messages:send`,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await accessToken()}` },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: message.title, body: message.body },
          data: message.data,
          android: { priority: 'HIGH', notification: { channel_id: 'belegbaum_events' } },
        },
      }),
    });
  let res = await send();
  if (res.status === 401) {
    cachedToken = null; // abgelaufen oder widerrufen: einmal mit neuem Token wiederholen
    res = await send();
  }
  if (res.status >= 200 && res.status < 300) return 'ok';
  if (isDeadToken(res.status, res.json)) return 'dead';
  throw new Error(`Push: FCM antwortete mit HTTP ${res.status}`);
}

/* ------------------------------------------------------------------ Empfänger und Versand */

/**
 * Geräte, die dieses Ereignis dieser Firma bekommen dürfen: aktive Sitzung, aktuelle Mitgliedschaft (oder Altdaten-Eigentümer),
 * Leserecht auf das Modul, Ereignis am Gerät eingeschaltet.
 * @param {number} companyId
 * @param {string} event
 */
async function recipients(companyId, event) {
  const rows = await db.all(
    `SELECT d.id, d.fcm_token, d.locale, d.events, cu.role, cu.permissions AS overrides
     FROM push_devices d
     JOIN app_sessions s ON s.id = d.app_session_id AND s.user_id = d.user_id AND s.revoked_at IS NULL AND s.expires_at > now()
       AND s.created_at > now() - (?::int * interval '1 day')
     JOIN users u ON u.id = d.user_id AND u.token_version = s.token_version
     JOIN companies c ON c.id = ?
     LEFT JOIN company_users cu ON cu.company_id = c.id AND cu.user_id = d.user_id
     WHERE cu.user_id IS NOT NULL
        OR (c.user_id = d.user_id AND NOT EXISTS (SELECT 1 FROM company_users x WHERE x.company_id = c.id))
     ORDER BY d.id
     LIMIT ?`,
    MAX_AGE_DAYS,
    companyId,
    MAX_DEVICES_PER_EVENT * 5
  );
  const mod = EVENTS[event].module;
  return rows
    .filter((r) => Array.isArray(r.events) && r.events.includes(event))
    .filter((r) => permissions.can(permissions.resolve(r.role || 'owner', r.overrides), mod, 'read'))
    .slice(0, MAX_DEVICES_PER_EVENT);
}

/** Nachricht für ein Gerät: nur Ereignis, Firma und ein Verweis (alles Zeichenketten, wie FCM es verlangt). */
function buildMessage(event, companyId, ref, locale) {
  const text = EVENTS[event].text[locale === 'en' ? 'en' : 'de'];
  const data = { event, company_id: String(companyId) };
  if (ref && ENTITIES.includes(ref.entity)) {
    data.entity = ref.entity;
    if (Number.isInteger(ref.id)) data.id = String(ref.id);
  }
  return { title: text[0], body: text[1], data };
}

/**
 * Ereignis an alle berechtigten Geräte der Firma senden. Wirft nicht wegen einzelner Geräte; tote Tokens werden gelöscht.
 * @param {number} companyId
 * @param {string} event Schlüssel aus `EVENTS`
 * @param {{ entity?: string, id?: number }} [ref] Worauf sich das Ereignis bezieht
 * @returns {Promise<{ sent: number, removed: number, failed: number }>}
 */
async function notify(companyId, event, ref) {
  const result = { sent: 0, removed: 0, failed: 0 };
  if (!isEnabled() || !EVENTS[event]) return result;
  const devices = await recipients(companyId, event);
  let firstError = null;
  for (let i = 0; i < devices.length; i += SEND_CONCURRENCY) {
    if (result.failed >= MAX_FAILURES_PER_EVENT) {
      result.failed += devices.length - i;
      break;
    }
    await Promise.all(
      devices.slice(i, i + SEND_CONCURRENCY).map(async (device) => {
        try {
          const outcome = await sendToToken(device.fcm_token, buildMessage(event, companyId, ref, device.locale));
          if (outcome === 'ok') {
            result.sent += 1;
            return;
          }
          // Nur löschen, wenn das Token inzwischen nicht neu registriert wurde (gleiche Zeile, gleiches Token)
          await db.run('DELETE FROM push_devices WHERE id=? AND fcm_token=?', device.id, device.fcm_token);
          result.removed += 1;
        } catch (e) {
          result.failed += 1;
          firstError = firstError || e;
        }
      })
    );
  }
  // Ein Fehlerereignis je Versand statt eines je Gerät
  if (firstError) await monitoring.captureError(firstError, { source: 'push', event, failed: result.failed });
  return result;
}

/** Laufende Versände, damit Tests und das Herunterfahren darauf warten können. */
const pending = new Set();

/**
 * Wie `notify()`, aber ohne zu warten und ohne je zu werfen: für Aufrufe mitten in Geschäftsvorgängen, nach dem Festschreiben.
 * @param {number} companyId
 * @param {string} event
 * @param {{ entity?: string, id?: number }} [ref]
 */
function notifyAsync(companyId, event, ref) {
  if (!isEnabled()) return;
  const job = notify(companyId, event, ref)
    .catch((e) => monitoring.captureError(e, { source: 'push', event }))
    .finally(() => pending.delete(job));
  pending.add(job);
}

/** Wartet, bis alle laufenden Versände fertig sind. */
const idle = () => Promise.all([...pending]);

/**
 * Täglicher Lauf: überfällige Rechnungen einer Firma, die noch nie gemeldet wurden, in EINER Nachricht melden. Das Entdoppeln
 * übernimmt `push_sent` (beansprucht vor dem Versand, auch bei parallelen Läufen höchstens einmal je Rechnung).
 * @param {{ id: number }} company
 * @returns {Promise<number>} Anzahl neu gemeldeter Rechnungen
 */
async function notifyOverdue(company) {
  if (!isEnabled()) return 0;
  const today = businessToday();
  const open = await db.all(
    `SELECT id FROM invoices
     WHERE company_id=? AND COALESCE(invoice_type,'invoice')='invoice' AND status NOT IN ('draft','cancelled','paid')
       AND balance > 0 AND due_date < ?::date
       AND NOT EXISTS (SELECT 1 FROM push_sent p WHERE p.company_id = invoices.company_id AND p.event = 'invoice_overdue' AND p.entity_id = invoices.id)
     ORDER BY id LIMIT ?`,
    company.id,
    today,
    OVERDUE_BATCH
  );
  if (!open.length) return 0;
  const claimed = await db.all(
    `INSERT INTO push_sent (company_id, event, entity_id)
     SELECT ?, 'invoice_overdue', x FROM unnest(?::int[]) AS x
     ON CONFLICT DO NOTHING RETURNING entity_id`,
    company.id,
    [open.map((r) => r.id)]
  );
  if (!claimed.length) return 0;
  // Beansprucht ist beansprucht: Fällt FCM aus, geht diese Meldung verloren (lieber das als täglich dieselbe wiederholt).
  // Der Versand läuft im Hintergrund, damit eine langsame FCM-Antwort den Scheduler nicht aufhält.
  notifyAsync(company.id, 'invoice_overdue', claimed.length === 1 ? { entity: 'invoice', id: claimed[0].entity_id } : { entity: 'invoices' });
  return claimed.length;
}

/** Alte Einträge der Entdoppelung entfernen (Scheduler, firmenübergreifend). */
async function purgeSent() {
  const res = await db.run(`DELETE FROM push_sent WHERE sent_at < now() - (?::int * interval '1 day')`, SENT_RETENTION_DAYS);
  return res.changes;
}

/** Für Tests: gemerkte Zugangsdaten und Zugriffs-Token verwerfen (und die Umgebung neu lesen). */
function reset() {
  loaded = null;
  cachedToken = null;
  tokenRequest = null;
}

module.exports = {
  EVENTS,
  EVENT_IDS,
  isEnabled,
  configProblem,
  readCredentials,
  setTransport,
  notify,
  notifyAsync,
  notifyOverdue,
  purgeSent,
  idle,
  reset,
  buildMessage,
  isDeadToken,
  sendToToken,
};
