'use strict';

/**
 * HTTP security layer – without an additional dependency:
 *
 * - `securityHeaders()`: Content-Security-Policy, clickjacking protection, `nosniff`, Referrer-Policy and – in
 *   production over HTTPS – HSTS. The SPA works without inline scripts (clicks via `data-href`, docs.html
 *   with an external script); inline styles (`style="…"`) stay allowed.
 *   `BELEGBAUM_CSP=report-only` only reports violations (console), `BELEGBAUM_CSP=off` switches the CSP off.
 * - `sameOriginGuard()`: CSRF protection for writing API requests with cookie sign-in. Browsers send
 *   `Sec-Fetch-Site`; if a request comes from a foreign website (`cross-site`/`same-site`), it is
 *   rejected. Without this header (older browsers) the protection checks `Origin` against `BELEGBAUM_PUBLIC_URL`,
 *   if set. Requests with `Authorization`/`X-Api-Token` are not affected (no browser sends these by
 *   itself). Emergency exit: `BELEGBAUM_CSRF=off`.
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

/** CSP mode: enforce (default), report-only or off. */
function cspMode(env = process.env) {
  const v = String(env.BELEGBAUM_CSP || '').trim().toLowerCase();
  return v === 'off' || v === 'report-only' ? v : 'enforce';
}

function securityHeaders() {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    // Switch off browser functions that the application never needs; do not share windows/resources with foreign pages
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=(), interest-cohort=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // The tracking pixel is loaded by mail programs (also webmail) of foreign origin
    res.setHeader('Cross-Origin-Resource-Policy', req.path.startsWith('/api/public/track/') ? 'cross-origin' : 'same-origin');
    const mode = cspMode();
    if (mode === 'enforce') res.setHeader('Content-Security-Policy', CSP);
    else if (mode === 'report-only') res.setHeader('Content-Security-Policy-Report-Only', CSP);
    // HSTS only if the connection really is HTTPS (behind a proxy: BELEGBAUM_TRUST_PROXY + X-Forwarded-Proto)
    if (process.env.NODE_ENV === 'production' && req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Origin from BELEGBAUM_PUBLIC_URL (or ''). */
function configuredOrigin(env = process.env) {
  try {
    return env.BELEGBAUM_PUBLIC_URL ? new URL(env.BELEGBAUM_PUBLIC_URL).origin : '';
  } catch (_) {
    return '';
  }
}

/** true if the request must be rejected as cross-site (suspected CSRF). */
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
 * Writing API requests only with a JSON or multipart body. Forms of foreign websites
 * (`text/plain`, `application/x-www-form-urlencoded` – possible without a CORS preflight) would otherwise carry on with
 * an
 * empty body; they are rejected with 415. Requests without any body stay allowed. Exception: payment webhooks, whose
 * format the provider determines (`/api/pay/webhook/…`, `express.raw`).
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
 * Is the API specification public? `BELEGBAUM_PUBLIC_API_DOCS=1|0` forces it; otherwise only outside production
 * (makes it harder to spy out the endpoints, CI/development stay unchanged).
 */
function apiDocsPublic(env = process.env) {
  if (env.BELEGBAUM_PUBLIC_API_DOCS === '1') return true;
  if (env.BELEGBAUM_PUBLIC_API_DOCS === '0') return false;
  return env.NODE_ENV !== 'production';
}

module.exports = { securityHeaders, sameOriginGuard, contentTypeGuard, isCrossSiteRequest, cspMode, apiDocsPublic, CSP };
