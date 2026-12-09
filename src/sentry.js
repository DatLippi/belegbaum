'use strict';

/**
 * Minimaler Sentry-Client ohne SDK: schickt Fehler als Envelope an die in `SENTRY_DSN`
 * konfigurierte Instanz (sentry.io oder selbst gehostet).
 *
 * Datensparsam (DSGVO): übertragen werden nur Fehlertyp, Meldung, Stack (relative Pfade),
 * Methode + Pfad ohne Query, Request-ID, Status sowie User-/Firmen-ID – keine Bodies,
 * Header, Cookies oder E-Mail-Adressen. Sendungen sind je Fingerprint gedrosselt und
 * blockieren nie die Anwendung (Fire-and-forget mit Timeout).
 */

const crypto = require('crypto');
const path = require('path');
const pkg = require('../package.json');

const APP_ROOT = path.join(__dirname, '..');

/** `https://<key>@<host>[/<pfad>]/<projekt>` → Ziel-URL und Schlüssel. */
function parseDsn(dsn) {
  if (!dsn) return null;
  let u;
  try {
    u = new URL(dsn);
  } catch {
    return null;
  }
  const parts = u.pathname.split('/').filter(Boolean);
  const projectId = parts.pop();
  if (!u.username || !projectId || !/^https?:$/.test(u.protocol)) return null;
  const prefix = parts.length ? '/' + parts.join('/') : '';
  return {
    publicKey: decodeURIComponent(u.username),
    projectId,
    envelopeUrl: `${u.protocol}//${u.host}${prefix}/api/${projectId}/envelope/`,
  };
}

/** Stack-Zeilen → Sentry-Frames (älteste zuerst), Pfade relativ zur Anwendung. */
function parseFrames(stack) {
  const frames = [];
  for (const line of String(stack || '').split('\n')) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const file = m[2].replace(/^file:\/\//, '');
    const inApp = file.startsWith(APP_ROOT) && !file.includes('node_modules');
    frames.push({
      function: m[1] || '<anonym>',
      filename: file.startsWith(APP_ROOT) ? path.relative(APP_ROOT, file) : file,
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: inApp,
    });
  }
  return frames.reverse();
}

/** Baut das Sentry-Event (ohne personenbezogene Daten außer IDs). */
function buildEvent(err, ctx = {}, { environment = process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'production' } = {}) {
  const tags = { source: ctx.source || 'app' };
  if (ctx.requestId) tags.request_id = String(ctx.requestId);
  if (ctx.status) tags.status = String(ctx.status);
  if (ctx.companyId) tags.company_id = String(ctx.companyId);
  const event = {
    event_id: crypto.randomUUID().replace(/-/g, ''),
    timestamp: Date.now() / 1000,
    platform: 'node',
    level: 'error',
    logger: tags.source,
    release: `belegbaum@${pkg.version}`,
    environment,
    exception: { values: [{ type: err.name || 'Error', value: String(err.message || ''), stacktrace: { frames: parseFrames(err.stack) } }] },
    tags,
  };
  if (ctx.fingerprint) event.fingerprint = [ctx.fingerprint];
  if (ctx.userId) event.user = { id: String(ctx.userId) };
  if (ctx.method && ctx.path) event.request = { method: ctx.method, url: String(ctx.path).split('?')[0] };
  return event;
}

function buildEnvelope(event, dsn) {
  const header = { event_id: event.event_id, sent_at: new Date().toISOString(), dsn };
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;
}

/**
 * Erzeugt einen Client. `transport` ist austauschbar (Tests); Standard ist `fetch`.
 * @param {{ dsn?: string, transport?: (url: string, init: any) => Promise<any>, throttleMs?: number, now?: () => number }} [opts]
 */
function createClient({ dsn = process.env.SENTRY_DSN, transport = (url, init) => fetch(url, init), throttleMs = 60000, now = Date.now } = {}) {
  const target = parseDsn(dsn);
  const lastSent = new Map();
  return {
    enabled: !!target,
    /** Sendet einen Fehler; liefert true, wenn tatsächlich gesendet wurde. Wirft nie. */
    async send(err, ctx = {}) {
      if (!target) return false;
      const key = ctx.fingerprint || `${err.name}:${err.message}`;
      const t = now();
      if (lastSent.has(key) && t - lastSent.get(key) < throttleMs) return false;
      lastSent.set(key, t);
      if (lastSent.size > 1000) lastSent.delete(lastSent.keys().next().value);
      try {
        const event = buildEvent(err, ctx);
        await transport(target.envelopeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-sentry-envelope',
            'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${target.publicKey}, sentry_client=belegbaum/${pkg.version}`,
          },
          body: buildEnvelope(event, dsn),
          signal: AbortSignal.timeout(3000),
        });
        return true;
      } catch (e) {
        console.error('Sentry: Übertragung fehlgeschlagen:', e.message);
        return false;
      }
    },
  };
}

let defaultClient = null;
/** Client aus der Umgebung (SENTRY_DSN), beim ersten Zugriff erzeugt. */
function client() {
  if (!defaultClient) defaultClient = createClient();
  return defaultClient;
}

module.exports = { parseDsn, parseFrames, buildEvent, buildEnvelope, createClient, client };
