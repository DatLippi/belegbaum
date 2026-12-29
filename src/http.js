'use strict';

const crypto = require('crypto');
const { readEnv } = require('./envAliases');

/**
 * Determines the client IP.
 * Uses only `req.ip`: the value is derived from `X-Forwarded-For` only if `trust proxy` is explicitly
 * configured in `src/server.js` (BELEGBAUM_TRUST_PROXY). Otherwise a header set by the client itself is
 * ignored – rate limiting and the login throttle cannot be bypassed by X-Forwarded-For spoofing.
 */
function clientIp(req) {
  return (req.ip || (req.socket && req.socket.remoteAddress) || 'unknown').replace(/^::ffff:/, '');
}

/**
 * Key for rate limits and login locks: IPv4 as is, IPv6 shortened to the /64 prefix – a connection usually gets a whole
 * /64, and single addresses from it would defeat every limit.
 */
function limitKeyIp(req) {
  const ip = clientIp(req);
  if (!ip.includes(':')) return ip;
  const full = ipv6Groups(ip);
  return `${full.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}

/** Splits an IPv6 address into its eight groups (`::` filled in). */
function ipv6Groups(ip) {
  const [head, tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  return [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
}

/**
 * IP address for the request log, controlled by `BELEGBAUM_LOG_IP`:
 * `short` (default) shortens IPv4 to /24 (last part 0) and IPv6 to /48, so that the log contains no complete IP
 * address (data protection) and network and clustering remain recognisable; `full` writes the whole address,
 * `off` omits the field (returns `undefined`). Rate limits and the login lock still use the full address, but only in
 * memory or as a hash.
 * @param {import('express').Request} req
 * @param {NodeJS.ProcessEnv} [env]
 */
function logIp(req, env = process.env) {
  const mode = (readEnv('BELEGBAUM_LOG_IP', env) || 'short').trim().toLowerCase();
  if (mode === 'off' || mode === '0') return undefined;
  const ip = clientIp(req);
  if (mode === 'full') return ip;
  if (ip.includes(':')) {
    return `${ipv6Groups(ip).slice(0, 3).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/48`;
  }
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.0/24` : 'unknown';
}

/**
 * In-memory rate limiter with fixed windows.
 * The actual logic is encapsulated in a class and therefore testable.
 */
class RateLimiter {
  constructor({ windowMs = 60000, max = 60 } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map();
  }

  check(key, now = Date.now()) {
    let e = this.hits.get(key);
    if (!e || now >= e.resetAt) {
      e = { count: 1, resetAt: now + this.windowMs };
      this.hits.set(key, e);
      this.cleanup(now);
      return { allowed: true, remaining: this.max - 1, retryAfter: 0 };
    }
    e.count += 1;
    if (e.count > this.max) {
      return { allowed: false, remaining: 0, retryAfter: Math.max(1, Math.ceil((e.resetAt - now) / 1000)) };
    }
    return { allowed: true, remaining: this.max - e.count, retryAfter: 0 };
  }

  reset(key) {
    this.hits.delete(key);
  }

  cleanup(now = Date.now()) {
    if (this.hits.size < 5000) return;
    for (const [k, v] of this.hits) if (now >= v.resetAt) this.hits.delete(k);
  }
}

/** Express middleware for rate limiting. */
function rateLimit({ windowMs = 60000, max = 60, prefix = '', keyFn = undefined } = {}) {
  const limiter = new RateLimiter({ windowMs, max });
  const middleware = (req, res, next) => {
    const key = (prefix ? prefix + ':' : '') + (keyFn ? keyFn(req) : limitKeyIp(req));
    const result = limiter.check(key);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, result.remaining)));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfter));
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }
    next();
  };
  middleware.limiter = limiter;
  return middleware;
}

/**
 * Locks a key (e.g. email+IP) after too many failed attempts. Kept internally only as the SHA-256 of the key.
 * With `store` (src/throttleStore.js) every change is also stored permanently: `restore()` loads locks back after a
 * restart, `isLockedShared()` also sees the locks of other instances.
 */
class LoginThrottle {
  constructor({ maxAttempts = 5, lockMs = 15 * 60 * 1000, maxEntries = 50000, store = null } = {}) {
    this.maxAttempts = maxAttempts;
    this.lockMs = lockMs;
    this.maxEntries = maxEntries;
    this.store = store;
    this.state = new Map();
    this.pending = new Set();
  }

  static hash(key) {
    return crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 40);
  }

  /** Track a write to the store (for `flush()`); the store catches errors itself. */
  track(promise) {
    const p = Promise.resolve(promise).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Waits for all pending writes (tests, orderly shutdown). */
  async flush() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  /** Remove expired entries; on overflow the oldest (insertion order) – memory stays limited. */
  prune(now = Date.now()) {
    for (const [key, e] of this.state) {
      if (e.lockedUntil <= now && now - e.lastSeen > this.lockMs) this.state.delete(key);
    }
    while (this.state.size > this.maxEntries) this.state.delete(this.state.keys().next().value);
  }

  isLocked(key, now = Date.now()) {
    const e = this.state.get(LoginThrottle.hash(key));
    return !!(e && e.lockedUntil > now);
  }

  /**
   * Like `isLocked`, but also asks the store (lock of another instance or from before a restart) and
   * takes its state over into memory.
   */
  async isLockedShared(key, now = Date.now()) {
    if (this.isLocked(key, now)) return true;
    if (!this.store) return false;
    const h = LoginThrottle.hash(key);
    const stored = await this.store.get(h);
    if (!stored) return false;
    const mem = this.state.get(h);
    if (!mem || stored.lockedUntil > mem.lockedUntil || stored.lastSeen > mem.lastSeen) this.state.set(h, stored);
    return stored.lockedUntil > now;
  }

  retryAfter(key, now = Date.now()) {
    const e = this.state.get(LoginThrottle.hash(key));
    return e && e.lockedUntil > now ? Math.max(1, Math.ceil((e.lockedUntil - now) / 1000)) : 0;
  }

  fail(key, now = Date.now()) {
    const h = LoginThrottle.hash(key);
    const e = this.state.get(h) || { count: 0, lockedUntil: 0, lastSeen: now };
    if (e.lockedUntil && now >= e.lockedUntil) {
      e.count = 0;
      e.lockedUntil = 0;
    }
    // Counters expire after the lock period without further failed attempts
    if (!e.lockedUntil && now - e.lastSeen > this.lockMs) e.count = 0;
    e.lastSeen = now;
    e.count += 1;
    if (e.count >= this.maxAttempts) {
      e.lockedUntil = now + this.lockMs;
      e.count = 0;
    }
    this.state.delete(h);
    this.state.set(h, e);
    if (this.store) this.track(this.store.save(h, { ...e }));
    if (this.state.size > this.maxEntries || this.state.size % 1000 === 0) {
      this.prune(now);
      if (this.store) this.track(this.store.prune(now - this.lockMs));
    }
    return e;
  }

  reset(key) {
    const h = LoginThrottle.hash(key);
    this.state.delete(h);
    if (this.store) this.track(this.store.remove(h));
  }

  /** On start: load locks still running and recent counters from the store. */
  async restore(now = Date.now()) {
    if (!this.store) return 0;
    const rows = await this.store.load(now - this.lockMs, this.maxEntries);
    for (const r of rows.reverse()) {
      this.state.set(r.keyHash, { count: r.count, lockedUntil: r.lockedUntil, lastSeen: r.lastSeen });
    }
    return rows.length;
  }
}

/**
 * Remove tokens and secret webhook URL keys before logs, monitoring and Sentry – also the access tokens
 * of public document links and of the tracking pixel (whoever knows them sees the invoice or quote).
 */
function safePath(url) {
  const text = String(url || '');
  if (/^\/api\/pay\/(?:return|cancel|webhook)\//.test(text)) {
    const path = text.split('?')[0];
    return path.replace(/^(\/api\/pay\/(?:return|cancel)\/)[^/]+/, '$1[redacted]')
      .replace(/^(\/api\/pay\/webhook\/[^/]+\/)[^/]+/, '$1[redacted]');
  }
  if (/^\/api\/public\/(?:invoice|quote|track)\//.test(text)) {
    const path = text.split('?')[0];
    return path.replace(/^(\/api\/public\/(?:invoice|quote)\/)[^/]+/, '$1[redacted]')
      .replace(/^(\/api\/public\/track\/)[^/]+?(\.gif)?$/, '$1[redacted]$2');
  }
  // Keep search terms, addresses and codes from query strings out of the log (personal data)
  return text.replace(/([?&](?:q|search|email|token|code)=)[^&]*/gi, '$1[redacted]');
}

/**
 * `Content-Disposition` with a safe file name: document numbers and attachment names come from the user – `"`, `\`,
 * line breaks or non-ASCII characters must not break the header. An ASCII substitute name for old clients plus
 * `filename*` (RFC 5987/6266) with the real name.
 * @param {'attachment'|'inline'} type
 * @param {string} filename
 */
function contentDisposition(type, filename) {
  // replace control characters (line break, NUL …) with spaces
  const cleaned = Array.from(String(filename || ''), (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch));
  const name = cleaned.join('').trim() || 'download';
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Request logging as structured JSON including request ID and duration. */
function requestId() {
  return (req, res, next) => {
    // Take over foreign request IDs only in a harmless form (log/monitoring forgery, arbitrary length)
    const given = String(req.headers['x-request-id'] || '');
    req.id = /^[A-Za-z0-9._:-]{1,64}$/.test(given) ? given : crypto.randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  };
}

function requestLogger({ logger = console, skip = /^\/api\/(health|ready)$/ } = {}) {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      if (skip && skip.test(req.originalUrl)) return;
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      logger.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'info',
          type: 'http',
          id: req.id,
          method: req.method,
          path: safePath(req.originalUrl),
          status: res.statusCode,
          ms: Math.round(ms),
          ip: logIp(req),
        })
      );
    });
    next();
  };
}

// PostgreSQL does not accept single UTF-16 surrogates (without a partner) and NUL characters in TEXT/JSONB. If they got
// as far as log()/the archive, logging would only fail AFTER the actual change (change without a log entry, GoBD).
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Text for the database: single surrogates → U+FFFD, NUL removed. */
function wellFormed(text) {
  return String(text).replace(LONE_SURROGATE, '\ufffd').split('\u0000').join('');
}

/**
 * Cleans all strings (including keys) of a JSON body recursively (depth limited).
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
function sanitizeJson(value, depth = 0) {
  if (typeof value === 'string') return wellFormed(value);
  if (!value || typeof value !== 'object' || depth > 32) return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeJson(v, depth + 1));
  const out = {};
  // defineProperty instead of assignment: a key "__proto__" stays an own property (no change of the prototype)
  for (const [k, v] of Object.entries(value)) {
    Object.defineProperty(out, wellFormed(k), { value: sanitizeJson(v, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Middleware after `express.json()`: clean request bodies before all routes. */
function sanitizeBody() {
  return function sanitizeBodyMw(req, _res, next) {
    if (req.body && typeof req.body === 'object') req.body = sanitizeJson(req.body);
    next();
  };
}

/**
 * Limit expensive operations (export, import): at most one at a time per company and at most `max` across the instance;
 * otherwise 429 with `message`. The lock ends with the response (also when the connection is aborted).
 * @param {{ max: number, message: string }} opts
 */
function exclusive({ max, message }) {
  const running = new Set();
  return (req, res, next) => {
    const key = req.company && req.company.id;
    if (running.has(key) || running.size >= Math.max(1, max)) {
      res.setHeader('Retry-After', '5');
      return res.status(429).json({ error: message });
    }
    running.add(key);
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      running.delete(key);
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  };
}

/** Switch in a query or body: `true`, `1`, `true`, `ja`, `yes`. */
const truthy = (v) => v === true || ['1', 'true', 'ja', 'yes'].includes(String(v || '').toLowerCase());

module.exports = { truthy, exclusive, RateLimiter, rateLimit, LoginThrottle, requestId, requestLogger, clientIp, logIp, limitKeyIp, safePath, contentDisposition, wellFormed, sanitizeJson, sanitizeBody };
