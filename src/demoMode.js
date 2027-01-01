'use strict';

/**
 * Demo mode (`BELEGBAUM_DEMO_MODE=1`, off by default): a public installation with the sample company that anyone may look at
 * without signing in. Nobody can change anything, not even an account with more rights.
 *
 * - `guard()` rejects every writing API request before its body is read. New routes are covered without further work;
 *   exceptions are listed in `READING_POSTS`. A GET handler must therefore never write (http-demo-mode.integration.test.js).
 * - `prepare()` creates the sample company in an empty database. Its two accounts have no password, so nobody can sign in to
 *   them, in demo mode or after it. On any other database the server does not start: real data never becomes public.
 * - `GET /demo` gives the browser a short session as a visitor (role "viewer"). Language and look are part of this session,
 *   because all visitors share the account.
 * - Registration, feedback, password reset, scheduler, outbound connections and instance administration are off; the modules
 *   concerned ask `enabled()`.
 *
 * Modules from `src/` are loaded late: `src/offline.js` needs this file before everything else.
 */

const OWNER_EMAIL = 'inhaber@mustermann-it.example';
const VISITOR_EMAIL = 'besuch@mustermann-it.example';
const VISITOR_NAME = { de: 'Besuch', en: 'Visitor' };
/** Not a bcrypt hash: no password ever matches it. */
const NO_PASSWORD = '!';
const SESSION_MS = 4 * 60 * 60 * 1000;
const LOCALES = ['de', 'en'];
const LOOKS = ['leitsystem', 'klassisch'];
const BLOCKED_TEXT = 'Switched off in the demo. It works in your own installation.';

/** @param {NodeJS.ProcessEnv} [env] */
function enabled(env = process.env) {
  return ['1', 'true', 'yes', 'on'].includes(String(env.BELEGBAUM_DEMO_MODE || '').trim().toLowerCase());
}

/* ---------- Read only ---------- */

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
/** POST requests that write nothing to the database (paths below `/api`). */
const READING_POSTS = [/^\/reports\/builder\/run\/?$/i, /^\/reports\/saved\/\d+\/run\/?$/i, /^\/demo\/preferences\/?$/i];

/** Middleware for `/api`, before the body parsers: rejects everything that could change something. */
function guard() {
  return (req, res, next) => {
    if (SAFE_METHODS.includes(req.method)) {
      // Returning from a payment provider is a GET request that may book a payment
      if (!/^\/pay(\/|$)/i.test(req.path)) return next();
    } else if (req.method === 'POST' && READING_POSTS.some((re) => re.test(req.path))) return next();
    res.status(403).json({ error: BLOCKED_TEXT, offline: true, demo: true });
  };
}

/** Requests that cost much computing time: PDF, e-invoice, exports, integrity check, report builder. */
const EXPENSIVE = /\/(pdf|pdf-preview|xrechnung|verfahrensdokumentation|verify|export|run)\/?$|^\/exports\/|^\/search/i;

/** Tighter limit per address for expensive requests: here anyone may make them, without an account. */
function expensiveLimit() {
  const limit = require('./http').rateLimit({ windowMs: 60000, max: 40, prefix: 'demo-expensive' });
  return (req, res, next) => (EXPENSIVE.test(req.path) ? limit(req, res, next) : next());
}

/** Sample documents must not turn up in search engines as real ones. */
function noIndex() {
  return (_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  };
}

/* ---------- Sample company ---------- */

/** Creates the sample company in an empty database and refuses every database that is not a demo. */
async function prepare() {
  if (!enabled()) return;
  const db = require('./db');
  const users = await db.all('SELECT email, password_hash FROM users ORDER BY id');
  const { n: companies } = await db.get('SELECT count(*)::int AS n FROM companies');
  if (!users.length && !companies) {
    await createSampleCompany();
    return;
  }
  const known = users.every((u) => [OWNER_EMAIL, VISITOR_EMAIL].includes(u.email) && u.password_hash === NO_PASSWORD);
  if (!known || companies !== 1) {
    throw new Error('BELEGBAUM_DEMO_MODE makes everything public, but this database contains other accounts or companies. Use a new, empty database for the demo.');
  }
  // The visitor is created last: without that account, creating the sample data was interrupted
  if (users.length !== 2) throw new Error('The sample data of the demo is incomplete. Start again with a new, empty database.');
}

async function createSampleCompany() {
  const db = require('./db');
  const auth = require('./auth');
  // The random password is thrown away at once; `register` only needs one
  const owner = await auth.register(OWNER_EMAIL, require('crypto').randomBytes(32).toString('base64url'), 'Max Mustermann');
  await db.run('UPDATE users SET password_hash=? WHERE id=?', NO_PASSWORD, owner.id);
  const company = await require('./seed').createDemoCompany(owner);
  await db.run('UPDATE companies SET girocode=false WHERE id=?', company.id);
  await db.tx(async (t) => {
    const visitor = await t.run('INSERT INTO users (email, password_hash, name, email_verified_at) VALUES (?,?,?,now())', VISITOR_EMAIL, NO_PASSWORD, VISITOR_NAME.de);
    await t.run('INSERT INTO company_users (company_id, user_id, role) VALUES (?,?,?)', company.id, visitor.lastInsertRowid, 'viewer');
  });
  console.log('  Demo mode: sample company created.');
}

/* ---------- Session of a visitor ---------- */

const pick = (value, allowed) => (allowed.includes(value) ? value : undefined);

/** Sets the session cookie; the signed token carries language and look. */
function startSession(res, user, { locale, look }) {
  const auth = require('./auth');
  const claims = { uid: user.id, tv: Number(user.token_version) || 0, demo: true, locale, look };
  const token = require('jsonwebtoken').sign(claims, auth.JWT_SECRET, { expiresIn: SESSION_MS / 1000 });
  require('./sessionCookies').setCookie(res, auth.COOKIE, token, SESSION_MS);
}

/** Does a session token belong to this kind of installation? Sessions of a demo end with the demo mode, and the other way round. */
const sessionFits = (payload) => enabled() === (payload.demo === true);

/** The visitor as the rest of the program sees it: language, look and name of this session instead of the shared account. */
function asVisitor(user, payload) {
  if (payload.demo !== true) return user;
  const locale = pick(payload.locale, LOCALES) || 'de';
  return { ...user, locale, look: pick(payload.look, LOOKS) || user.look, name: VISITOR_NAME[locale] };
}

/** Valid visitor of this request, or null. */
async function currentVisitor(req) {
  const auth = require('./auth');
  const token = require('./sessionCookies').readCookie(req, auth.COOKIE);
  if (!token) return null;
  try {
    return (await auth.sessionUser(token)).user || null;
  } catch (_) {
    return null; // expired or foreign token
  }
}

/** Pages a link may lead to; nothing else from the address is used for the redirect. */
const TARGETS = {
  dashboard: async () => '/dashboard',
  dunning: async () => '/dunning',
  // The invoice with a part payment shows most of the program
  invoice: async (db) => {
    const row = await db.get("SELECT id FROM invoices WHERE status <> 'draft' AND amount_paid > 0 AND amount_paid < total ORDER BY id DESC LIMIT 1");
    return row ? `/invoices/${row.id}` : '/invoices';
  },
};

const TOO_MANY = {
  de: 'Zu viele Aufrufe der Vorführung. Bitte versuch es in ein paar Minuten noch einmal.',
  en: 'The demo was opened too often. Please try again in a few minutes.',
};

/** `/demo?to=invoice|dashboard|dunning&lang=de|en`, and the start page for browsers without a session. */
function entrance() {
  const db = require('./db');
  const { RateLimiter, rateLimit, limitKeyIp } = require('./http');
  const pageLimit = rateLimit({ windowMs: 60000, max: 300, prefix: 'demo-page' });
  const newSessions = new RateLimiter({ windowMs: 10 * 60 * 1000, max: 30 });
  const router = require('express').Router();

  router.get('/demo', pageLimit, async (req, res) => {
    const visitor = await currentVisitor(req);
    const locale = pick(req.query.lang, LOCALES) || (visitor && visitor.locale) || req.acceptsLanguages('de', 'en') || 'en';
    res.setHeader('Cache-Control', 'no-store');
    if (!visitor || visitor.locale !== locale) {
      const { allowed, retryAfter } = newSessions.check(limitKeyIp(req));
      if (!allowed) return res.status(429).set('Retry-After', String(retryAfter)).type('text/plain').send(TOO_MANY[locale]);
      const user = await db.get('SELECT id, token_version FROM users WHERE email=? AND password_hash=?', VISITOR_EMAIL, NO_PASSWORD);
      if (!user) return res.status(503).type('text/plain').send('The demo has not been set up.');
      startSession(res, user, { locale, look: visitor ? visitor.look : undefined });
    }
    const to = pick(req.query.to, Object.keys(TARGETS)) || 'invoice';
    // `?demo` tells the start page below that the browser has just been here: without cookies it would go round in circles
    res.redirect(302, `/?demo#${await TARGETS[to](db)}`);
  });

  router.get('/', pageLimit, async (req, res, next) => {
    if (req.query.demo !== undefined || (await currentVisitor(req))) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, '/demo');
  });
  return router;
}

/** `POST /api/demo/preferences`: language and look for this session only. */
async function preferences(req, res) {
  const body = req.body || {};
  const locale = pick(body.locale, LOCALES) || req.user.locale;
  const look = pick(body.look, LOOKS) || req.user.look;
  const user = await require('./db').get('SELECT id, token_version FROM users WHERE id=?', req.user.id);
  startSession(res, user, { locale, look });
  res.json({ data: { locale, look } });
}

/** Links of the operator for the line at the bottom (a public demo in Germany needs an imprint). @param {NodeJS.ProcessEnv} [env] */
function links(env = process.env) {
  const https = (v) => (/^https:\/\/[^\s"'<>]+$/i.test(String(v || '').trim()) ? String(v).trim() : '');
  return { imprint: https(env.BELEGBAUM_DEMO_IMPRINT_URL), privacy: https(env.BELEGBAUM_DEMO_PRIVACY_URL) };
}

module.exports = {
  enabled, guard, expensiveLimit, noIndex, prepare, entrance, preferences, links, sessionFits, asVisitor,
  BLOCKED_TEXT, READING_POSTS, OWNER_EMAIL, VISITOR_EMAIL, NO_PASSWORD,
};
