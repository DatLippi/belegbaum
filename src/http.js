'use strict';

const crypto = require('crypto');

/**
 * Ermittelt die Client-IP.
 * Benutzt ausschließlich `req.ip`: Der Wert wird nur dann aus `X-Forwarded-For` erzeugt, wenn
 * `trust proxy` in `src/server.js` explizit konfiguriert ist (BELEGBAUM_TRUST_PROXY). Ein vom
 * Client selbst gesetzter Header wird sonst ignoriert – Rate-Limiting und Login-Throttle
 * lassen sich nicht durch X-Forwarded-For-Spoofing umgehen.
 */
function clientIp(req) {
  return (req.ip || (req.socket && req.socket.remoteAddress) || 'unknown').replace(/^::ffff:/, '');
}

/**
 * Schlüssel für Rate-Limits und Login-Sperren: IPv4 wie gehabt, IPv6 auf das /64-Präfix gekürzt – ein Anschluss bekommt
 * meist ein ganzes /64, einzelne Adressen daraus würden jede Grenze aushebeln.
 */
function limitKeyIp(req) {
  const ip = clientIp(req);
  if (!ip.includes(':')) return ip;
  const full = ipv6Groups(ip);
  return `${full.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}

/** Zerlegt eine IPv6-Adresse in ihre acht Gruppen (`::` aufgefüllt). */
function ipv6Groups(ip) {
  const [head, tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  return [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
}

/**
 * IP-Adresse für das Anfrage-Protokoll, gesteuert über `BELEGBAUM_LOG_IP`:
 * `gekuerzt` (Standard) kürzt IPv4 auf /24 (letzte Stelle 0) und IPv6 auf /48, damit das Protokoll keine vollständige
 * IP-Adresse enthält (Datenschutz) und trotzdem Netz und Häufung erkennbar bleiben; `voll` schreibt die ganze Adresse,
 * `aus` lässt das Feld weg (Rückgabe `undefined`). Rate-Limits und Login-Sperre nutzen weiter die volle Adresse, aber
 * nur im Speicher bzw. als Hash.
 * @param {import('express').Request} req
 * @param {NodeJS.ProcessEnv} [env]
 */
function logIp(req, env = process.env) {
  const mode = String(env.BELEGBAUM_LOG_IP || 'gekuerzt').trim().toLowerCase();
  if (mode === 'aus' || mode === 'off' || mode === '0') return undefined;
  const ip = clientIp(req);
  if (mode === 'voll' || mode === 'full') return ip;
  if (ip.includes(':')) {
    return `${ipv6Groups(ip).slice(0, 3).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/48`;
  }
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.0/24` : 'unknown';
}

/**
 * In-Memory-Rate-Limiter mit festen Fenstern.
 * Die eigentliche Logik ist als Klasse kapselt und damit testbar.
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

/** Express-Middleware für Rate-Limiting. */
function rateLimit({ windowMs = 60000, max = 60, prefix = '', keyFn = undefined } = {}) {
  const limiter = new RateLimiter({ windowMs, max });
  const middleware = (req, res, next) => {
    const key = (prefix ? prefix + ':' : '') + (keyFn ? keyFn(req) : limitKeyIp(req));
    const result = limiter.check(key);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, result.remaining)));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfter));
      return res.status(429).json({ error: 'Zu viele Anfragen. Bitte später erneut versuchen.' });
    }
    next();
  };
  middleware.limiter = limiter;
  return middleware;
}

/**
 * Sperrt einen Schlüssel (z. B. E-Mail+IP) nach zu vielen Fehlversuchen. Intern nur als SHA-256 des Schlüssels geführt.
 * Mit `store` (src/throttleStore.js) wird jede Änderung zusätzlich dauerhaft abgelegt: `restore()` lädt Sperren nach
 * einem Neustart zurück, `isLockedShared()` sieht auch Sperren anderer Instanzen.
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

  /** Schreibvorgang der Ablage verfolgen (für `flush()`); Fehler fängt die Ablage selbst ab. */
  track(promise) {
    const p = Promise.resolve(promise).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Wartet auf alle ausstehenden Schreibvorgänge (Tests, geordnetes Herunterfahren). */
  async flush() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  /** Abgelaufene Einträge entfernen; bei Überlauf die ältesten (Einfügereihenfolge) – Speicher bleibt begrenzt. */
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
   * Wie `isLocked`, fragt aber zusätzlich die Ablage (Sperre einer anderen Instanz bzw. vor einem Neustart) und
   * übernimmt deren Stand in den Speicher.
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
    // Zähler verfallen nach der Sperrdauer ohne weitere Fehlversuche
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

  /** Beim Start: noch laufende Sperren und frische Zähler aus der Ablage laden. */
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
 * Token und geheime Webhook-URL-Schlüssel vor Logs, Monitoring und Sentry entfernen – auch die Zugangs-Token
 * öffentlicher Beleglinks und des Zähl-Pixels (wer sie kennt, sieht Rechnung bzw. Angebot).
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
  // Suchbegriffe, Adressen und Codes aus Query-Strings nicht ins Log (personenbezogene Daten)
  return text.replace(/([?&](?:q|search|email|token|code)=)[^&]*/gi, '$1[redacted]');
}

/**
 * `Content-Disposition` mit sicherem Dateinamen: Belegnummern und Anhangnamen kommen vom
 * Benutzer – `"`, `\`, Zeilenumbrüche oder Nicht-ASCII-Zeichen dürfen den Header nicht brechen. ASCII-Ersatzname für alte
 * Clients plus `filename*` (RFC 5987/6266) mit dem echten Namen.
 * @param {'attachment'|'inline'} type
 * @param {string} filename
 */
function contentDisposition(type, filename) {
  // Steuerzeichen (Zeilenumbruch, NUL …) durch Leerzeichen ersetzen
  const cleaned = Array.from(String(filename || ''), (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch));
  const name = cleaned.join('').trim() || 'download';
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Request-Logging als strukturiertes JSON inkl. Request-ID und Dauer. */
function requestId() {
  return (req, res, next) => {
    // Fremde Request-IDs nur in harmloser Form übernehmen (Log-/Monitoring-Fälschung, beliebige Länge)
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

// Einzelne UTF-16-Surrogate (ohne Partner) und NUL-Zeichen nimmt PostgreSQL in TEXT/JSONB nicht an. Kämen sie bis
// in log()/das Archiv, scheiterte das Protokoll erst NACH der fachlichen Änderung (Änderung ohne Protokoll, GoBD).
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Text für die Datenbank: einzelne Surrogate → U+FFFD, NUL entfernt. */
function wellFormed(text) {
  return String(text).replace(LONE_SURROGATE, '\ufffd').split('\u0000').join('');
}

/**
 * Bereinigt alle Zeichenketten (auch Schlüssel) eines JSON-Körpers rekursiv (Tiefe begrenzt).
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
function sanitizeJson(value, depth = 0) {
  if (typeof value === 'string') return wellFormed(value);
  if (!value || typeof value !== 'object' || depth > 32) return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeJson(v, depth + 1));
  const out = {};
  // defineProperty statt Zuweisung: ein Schlüssel „__proto__“ bleibt eigene Eigenschaft (keine Prototyp-Änderung)
  for (const [k, v] of Object.entries(value)) {
    Object.defineProperty(out, wellFormed(k), { value: sanitizeJson(v, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Middleware nach `express.json()`: Anfragekörper vor allen Routen bereinigen. */
function sanitizeBody() {
  return function sanitizeBodyMw(req, _res, next) {
    if (req.body && typeof req.body === 'object') req.body = sanitizeJson(req.body);
    next();
  };
}

/**
 * Teure Vorgänge (Export, Import) begrenzen: je Firma höchstens einer gleichzeitig und instanzweit höchstens `max`;
 * sonst 429 mit `message`. Die Sperre endet mit der Antwort (auch bei Abbruch der Verbindung).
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

module.exports = { exclusive, RateLimiter, rateLimit, LoginThrottle, requestId, requestLogger, clientIp, logIp, limitKeyIp, safePath, contentDisposition, wellFormed, sanitizeJson, sanitizeBody };
