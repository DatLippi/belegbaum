'use strict';

/**
 * HTTP-Sicherheitsschicht – ohne zusätzliche Abhängigkeit:
 *
 * - `securityHeaders()`: Content-Security-Policy, Clickjacking-Schutz, `nosniff`, Referrer-Policy und – in
 *   Produktion über HTTPS – HSTS. Die SPA kommt ohne Inline-Skripte aus (Klicks über `data-href`, docs.html
 *   mit ausgelagertem Skript); Inline-Styles (`style="…"`) bleiben erlaubt.
 *   `BELEGBAUM_CSP=report-only` meldet Verstöße nur (Konsole), `BELEGBAUM_CSP=off` schaltet die CSP ab.
 * - `sameOriginGuard()`: CSRF-Schutz für schreibende API-Anfragen mit Cookie-Anmeldung. Browser senden
 *   `Sec-Fetch-Site`; stammt eine Anfrage von einer fremden Website (`cross-site`/`same-site`), wird sie
 *   abgelehnt. Ohne diesen Header (ältere Browser) prüft der Schutz `Origin` gegen `BELEGBAUM_PUBLIC_URL`,
 *   sofern gesetzt. Anfragen mit `Authorization`/`X-Api-Token` sind nicht betroffen (sendet kein Browser von
 *   selbst). Notausgang: `BELEGBAUM_CSRF=off`.
 */

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
].join('; ');

/** CSP-Modus: enforce (Standard), report-only oder off. */
function cspMode(env = process.env) {
  const v = String(env.BELEGBAUM_CSP || '').trim().toLowerCase();
  return v === 'off' || v === 'report-only' ? v : 'enforce';
}

function securityHeaders() {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    // Browser-Funktionen, die die Anwendung nie braucht, abschalten; Fenster/Ressourcen nicht mit fremden Seiten teilen
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=(), interest-cohort=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Das Zähl-Pixel wird von Mail-Programmen (auch Webmail) fremder Herkunft geladen
    res.setHeader('Cross-Origin-Resource-Policy', req.path.startsWith('/api/public/track/') ? 'cross-origin' : 'same-origin');
    const mode = cspMode();
    if (mode === 'enforce') res.setHeader('Content-Security-Policy', CSP);
    else if (mode === 'report-only') res.setHeader('Content-Security-Policy-Report-Only', CSP);
    // HSTS nur, wenn die Verbindung wirklich HTTPS ist (hinter Proxy: BELEGBAUM_TRUST_PROXY + X-Forwarded-Proto)
    if (process.env.NODE_ENV === 'production' && req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Origin aus BELEGBAUM_PUBLIC_URL (oder ''). */
function configuredOrigin(env = process.env) {
  try {
    return env.BELEGBAUM_PUBLIC_URL ? new URL(env.BELEGBAUM_PUBLIC_URL).origin : '';
  } catch (_) {
    return '';
  }
}

/** true, wenn die Anfrage als seitenübergreifend (CSRF-verdächtig) abzulehnen ist. */
function isCrossSiteRequest(req, env = process.env) {
  if (SAFE_METHODS.has(req.method) || String(env.BELEGBAUM_CSRF || '').trim().toLowerCase() === 'off') return false;
  if (req.headers.authorization || req.headers['x-api-token']) return false;
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site) return site === 'cross-site' || site === 'same-site';
  const origin = req.headers.origin;
  const allowed = configuredOrigin(env);
  return !!(origin && allowed && origin !== allowed);
}

function sameOriginGuard() {
  return (req, res, next) => {
    if (isCrossSiteRequest(req)) {
      return res.status(403).json({ error: 'Anfrage von einer fremden Website abgelehnt (CSRF-Schutz).' });
    }
    next();
  };
}

const BODY_TYPES = ['application/json', 'multipart/form-data'];

/**
 * Schreibende API-Anfragen nur mit JSON- oder Multipart-Körper. Formulare fremder Websites
 * (`text/plain`, `application/x-www-form-urlencoded` – ohne CORS-Vorabprüfung möglich) laufen sonst mit leerem Körper
 * weiter; sie werden mit 415 abgelehnt. Anfragen ganz ohne Körper bleiben erlaubt. Ausnahme: Zahlungs-Webhooks, deren
 * Format der Anbieter bestimmt (`/api/pay/webhook/…`, `express.raw`).
 */
function contentTypeGuard() {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method) || req.path.startsWith('/pay/webhook/')) return next();
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || !!req.headers['transfer-encoding'];
    if (type ? BODY_TYPES.includes(type) : !hasBody) return next();
    res.status(415).json({ error: 'Nicht unterstütztes Format – bitte JSON (application/json) oder multipart/form-data senden.' });
  };
}

/**
 * API-Spezifikation öffentlich? `BELEGBAUM_PUBLIC_API_DOCS=1|0` erzwingt; sonst nur außerhalb der Produktion
 * (erschwert das Ausspähen der Endpunkte, CI/Entwicklung bleiben unverändert).
 */
function apiDocsPublic(env = process.env) {
  if (env.BELEGBAUM_PUBLIC_API_DOCS === '1') return true;
  if (env.BELEGBAUM_PUBLIC_API_DOCS === '0') return false;
  return env.NODE_ENV !== 'production';
}

module.exports = { securityHeaders, sameOriginGuard, contentTypeGuard, isCrossSiteRequest, cspMode, apiDocsPublic, CSP };
