'use strict';

/**
 * Push notifications for the mobile app via Firebase Cloud Messaging, HTTP v1 (ADR-0012).
 *
 * - Without `BELEGBAUM_FCM_CREDENTIALS` push is switched off: all functions are then silent no-ops, nothing fails.
 * - Targets are hard-wired (`oauth2.googleapis.com`, `fcm.googleapis.com`), no user-defined URLs; hence no
 *   `netGuard`. The address for the OAuth token is NOT taken from the credentials file.
 * - The sending itself determines the recipients: active app session + current membership of the company + read right
 *   for
 *   the module of the event + the event is switched on at the device. The caller has no further decisions to make.
 * - The message contains only a general event and IDs, never amounts or client names (lock screen). After a tap the app
 *   loads the details itself – with the rights of the signed-in user.
 * - Sending never blocks the business operation: `notifyAsync()` catches every error and only reports it to monitoring.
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
/**
 * Access tokens of the Google API are valid for one hour; renew earlier so that none expires in the middle of sending.
 */
const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;
/** More devices per event and company are not served (protection against a flood from faulty registrations). */
const MAX_DEVICES_PER_EVENT = 200;
/** Simultaneous requests to FCM per event. */
const SEND_CONCURRENCY = 10;
/** After this many transfer errors in one event sending aborts (FCM out of order: do not wait for 200 timeouts). */
const MAX_FAILURES_PER_EVENT = 5;
/** At most this many overdue invoices per company and run are claimed for deduplication. */
const OVERDUE_BATCH = 500;
/** Entries in `push_sent` older than this (days) are removed – by then the invoice has long been settled. */
const SENT_RETENTION_DAYS = 400;

/** Event → module whose read right recipients must have, and texts per language (without names/amounts). */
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

/* ------------------------------------------------------------------ Credentials */

/**
 * Service account from `BELEGBAUM_FCM_CREDENTIALS` (JSON text or path to a JSON file, set by the operator).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ credentials: { project_id: string, client_email: string, private_key: string } | null, problem: string |
 *   null }}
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

/** Credentials are read once and then remembered (`reset()` for tests). */
let loaded = null;
const credentials = () => {
  if (!loaded) loaded = readCredentials();
  return loaded.credentials;
};

/** Is push running? (Credentials present and valid.) */
const isEnabled = () => credentials() !== null;

/** Description of a configuration problem for the start warnings (`null` if all is well or push is off on purpose). */
const configProblem = (env = process.env) => readCredentials(env).problem;

/* ------------------------------------------------------------------ Transport */

/**
 * Default transport: only the two fixed Google hosts, with a time limit.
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
/** For tests: plug in a custom transport; `null` restores the real one. */
const setTransport = (fn) => {
  transport = fn || httpTransport;
};

const base64url = (input) => Buffer.from(input).toString('base64url');

/**
 * Access token of the Google API via a signed service account JWT (RS256), remembered until shortly before it expires.
 */
let cachedToken = null;
/** If a fetch is already running, all others wait for it (ten simultaneous sendings do not fetch ten tokens). */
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

/** Has FCM rejected the device token as invalid/unregistered? (Then it is deleted.) */
function isDeadToken(status, json) {
  const error = json && json.error;
  if (!error) return false;
  const codes = Array.isArray(error.details) ? error.details.map((d) => d && d.errorCode) : [];
  // Only an explicit "unregistered": a 404 for another reason (wrong project, proxy) must not delete registrations
  if (codes.includes('UNREGISTERED')) return true;
  return status === 400 && error.status === 'INVALID_ARGUMENT' && /registration token/i.test(String(error.message || ''));
}

/**
 * One message to one device. `'ok'`, `'dead'` (delete the token) or throws on other errors.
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
    cachedToken = null; // expired or revoked: retry once with a new token
    res = await send();
  }
  if (res.status >= 200 && res.status < 300) return 'ok';
  if (isDeadToken(res.status, res.json)) return 'dead';
  throw new Error(`Push: FCM antwortete mit HTTP ${res.status}`);
}

/* ------------------------------------------------------------------ Recipients and sending */

/**
 * Devices that may receive this event of this company: active session, current membership (or legacy owner),
 * read right for the module, event switched on at the device.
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

/** Message for a device: only event, company and a reference (all strings, as FCM requires). */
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
 * Send an event to all entitled devices of the company. Does not throw because of single devices; dead tokens are
 * deleted.
 * @param {number} companyId
 * @param {string} event key from `EVENTS`
 * @param {{ entity?: string, id?: number }} [ref] what the event refers to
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
          // Delete only if the token has not been registered again in the meantime (same row, same token)
          await db.run('DELETE FROM push_devices WHERE id=? AND fcm_token=?', device.id, device.fcm_token);
          result.removed += 1;
        } catch (e) {
          result.failed += 1;
          firstError = firstError || e;
        }
      })
    );
  }
  // One error event per sending instead of one per device
  if (firstError) await monitoring.captureError(firstError, { source: 'push', event, failed: result.failed });
  return result;
}

/** Running sendings, so that tests and the shutdown can wait for them. */
const pending = new Set();

/**
 * Like `notify()`, but without waiting and without ever throwing: for calls within business operations, after the
 * commit.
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

/** Waits until all running sendings are finished. */
const idle = () => Promise.all([...pending]);

/**
 * Daily run: report overdue invoices of a company that have never been reported in ONE message. `push_sent` takes care
 * of deduplication (claimed before sending, at most once per invoice even with parallel runs).
 * @param {{ id: number }} company
 * @returns {Promise<number>} number of newly reported invoices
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
  // Claimed is claimed: if FCM is down, this message is lost (better than repeating the same one every day).
  // Sending runs in the background, so that a slow FCM response does not hold up the scheduler.
  notifyAsync(company.id, 'invoice_overdue', claimed.length === 1 ? { entity: 'invoice', id: claimed[0].entity_id } : { entity: 'invoices' });
  return claimed.length;
}

/** Remove old deduplication entries (scheduler, across companies). */
async function purgeSent() {
  const res = await db.run(`DELETE FROM push_sent WHERE sent_at < now() - (?::int * interval '1 day')`, SENT_RETENTION_DAYS);
  return res.changes;
}

/** For tests: discard remembered credentials and access tokens (and read the environment again). */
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
