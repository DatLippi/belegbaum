'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');
const totp = require('./totp');
const { openText } = require('./secretBox');
const permissions = require('./permissions');
const { normalizeEmail } = require('./utils');
const { setCookie, readCookie } = require('./sessionCookies');
const demoMode = require('./demoMode');
const { withoutClientRecord } = require('./redact');

const JWT_SECRET = process.env.BELEGBAUM_SECRET || 'belegbaum-dev-secret-change-me';
const COOKIE = 'belegbaum_token';
const COMPANY_COOKIE = 'belegbaum_company';
const TOKEN_TTL = '30d';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
/** Minimum length for passwords of users and portal clients (the same for both). */
const MIN_PASSWORD = 8;
const COMMON_PASSWORDS = new Set(require('./commonPasswords'));

/**
 * Reject passwords that are easy to guess – in addition to the minimum length, which every route checks itself with
 * its own message: common passwords (`src/commonPasswords.js`), a single repeated character and the user's own email
 * address or its name part. Returns the error message or `null`.
 * @param {any} password
 * @param {{ email?: string }} [opts]
 */
function weakPassword(password, { email = '' } = {}) {
  const pw = String(password || '');
  // bcrypt only evaluates the first 72 bytes – longer passwords would be cut off unnoticed
  if (Buffer.byteLength(pw, 'utf8') > 72) return 'The password is too long (at most 72 bytes).';
  const lower = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(pw)) {
    return 'This password is too common and easy to guess – please choose a different one.';
  }
  const mail = String(email || '').trim().toLowerCase();
  if (mail && (lower === mail || lower === mail.split('@')[0])) return 'The password must not match the email address.';
  return null;
}
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

// Cheap only in the integration test run (own test database): otherwise bcrypt costs ~110 ms per hash.
// In addition only against a test database (name ends in _test or _test_N) – so a variable set by accident does not
// weaken any real password hashes.
const BCRYPT_ROUNDS =
  process.env.BELEGBAUM_TEST_DB === '1' && process.env.NODE_ENV !== 'production' && /_test(_\d+)?$/.test(process.env.PGDATABASE || '') ? 4 : 10;

// Password hashing (bcrypt in pure JS) is expensive: asynchronous, so that the event loop stays free in between, and at
// most HASH_CONCURRENCY at the same time; if more than HASH_QUEUE checks are waiting, there is a 429 instead of a
// paralysed instance (flood of sign-ins).
const HASH_CONCURRENCY = 4;
const HASH_QUEUE = 100;
let hashActive = 0;
/** @type {Array<() => void>} */
const hashWaiting = [];

/**
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withHashSlot(fn) {
  if (hashActive < HASH_CONCURRENCY) hashActive++;
  else {
    if (hashWaiting.length >= HASH_QUEUE) {
      throw Object.assign(new Error('Too many simultaneous sign-in attempts – please wait a moment.'), { status: 429 });
    }
    await new Promise((resolve) => hashWaiting.push(() => resolve(undefined))); // the slot is handed over directly
  }
  try {
    return await fn();
  } finally {
    const next = hashWaiting.shift();
    if (next) next();
    else hashActive--;
  }
}

/** @param {string} pw @returns {Promise<string>} */
function hashPassword(pw) {
  return withHashSlot(() => bcrypt.hash(pw, BCRYPT_ROUNDS));
}
/** @param {string} pw @param {string} hash @returns {Promise<boolean>} */
function verifyPassword(pw, hash) {
  return withHashSlot(() => bcrypt.compare(pw, hash));
}
/** Login JWT; `tv` (token version) allows all sessions of a user to be revoked (as in the portal). */
function signToken(user) {
  return jwt.sign({ uid: user.id, email: user.email, tv: Number(user.token_version) || 0 }, JWT_SECRET, {
    expiresIn: TOKEN_TTL,
    jwtid: require('./sessions').newJti(),
  });
}

/**
 * Raise the token version (ends all sessions of the user, including those of the mobile app); returns the updated
 * user.
 */
async function bumpTokenVersion(userId, q = db) {
  const user = await q.get('UPDATE users SET token_version = token_version + 1 WHERE id=? RETURNING id, email, name, token_version', userId);
  await require('./appSessions').revokeAllForUser(userId, q);
  return user;
}

/**
 * After raising the token version, continue the user's own session with a new cookie. Not for requests from the mobile
 * app: its app session has ended with `bumpTokenVersion`; a cookie would be a 30-day session outside the device list
 * (native HTTP clients often store cookies silently) – the app signs in again instead.
 */
function renewSession(res, user) {
  const req = /** @type {any} */ (res).req;
  if (req && req.appSessionId != null) return;
  setCookie(res, COOKIE, signToken(user), SESSION_MAX_AGE);
}

function readToken(req) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.slice(7);
  }
  if (req.headers['x-api-token']) return String(req.headers['x-api-token']);
  return readCookie(req, COOKIE);
}

/**
 * Companies without any `company_users` row date from before team management; there `companies.user_id` counts as the
 * owner. If the company has members, only the membership counts
 * (so a removed creator does not get access back).
 */
async function isLegacyOwner(company, userId) {
  if (!company || company.user_id !== userId) return false;
  return !(await db.get('SELECT 1 AS x FROM company_users WHERE company_id=? LIMIT 1', company.id));
}

async function hasMembership(company, userId) {
  const row = await db.get('SELECT 1 AS x FROM company_users WHERE company_id=? AND user_id=?', company.id, userId);
  return !!row || isLegacyOwner(company, userId);
}

async function resolveCompany(userId, requested) {
  if (requested) {
    const c = await db.get(
      `SELECT c.* FROM companies c JOIN company_users cu ON cu.company_id=c.id WHERE c.id=? AND cu.user_id=?`,
      requested,
      userId
    );
    if (c) return c;
  }
  // Without a selection: the oldest membership (usually the user's own company). Not the smallest company ID –
  // otherwise someone else's company created earlier would silently become the active one after the user was added to
  // it.
  const c = await db.get(
    `SELECT c.* FROM companies c JOIN company_users cu ON cu.company_id=c.id WHERE cu.user_id=? ORDER BY cu.id LIMIT 1`,
    userId
  );
  if (c) return c;
  // Fallback for existing data without a company_users entry (only companies with no members at all)
  const legacy = await db.get('SELECT * FROM companies WHERE user_id=? ORDER BY id LIMIT 1', userId);
  return (await isLegacyOwner(legacy, userId)) ? legacy : null;
}

/**
 * User for a session JWT (throws if the signature is invalid). Revoked (password or email changed, 2FA on/off, signed
 * out everywhere) if `tv` does not match; old tokens without `tv` count as 0.
 * @param {string} t
 * @returns {Promise<{ user?: any, error?: string, appSessionId?: number | null }>}
 */
async function sessionUser(t) {
  const payload = /** @type {any} */ (jwt.verify(t, JWT_SECRET, { algorithms: ['HS256'] }));
  if (!demoMode.sessionFits(payload)) return { error: 'Session expired' };
  const row = await db.get('SELECT id, email, name, locale, look, totp_enabled, created_at, token_version FROM users WHERE id = ?', payload.uid);
  if (!row) return { error: 'User not found' };
  const { token_version: tokenVersion, ...user } = row;
  if ((Number(payload.tv) || 0) !== (Number(tokenVersion) || 0)) return { error: 'Session expired' };
  // Signed-out session (server-side logout)
  if (await require('./sessions').isRevoked(payload.jti)) return { error: 'Session expired' };
  // Access token of the mobile app: the matching app session must still be active (device signed out/blocked)
  if (payload.sid != null && !(await require('./appSessions').isActive(payload.sid, user.id))) return { error: 'Session expired' };
  return { user: demoMode.asVisitor(user, payload), appSessionId: payload.sid != null ? Number(payload.sid) : null };
}

/**
 * Middleware: user signed in through a browser session, company optional (`req.company` may be null) – for actions
 * that must be possible even without any membership (accepting a team invitation). Never via API token.
 */
async function requireSession(req, res, next) {
  const t = readToken(req);
  if (!t) return res.status(401).json({ error: 'Not signed in' });
  if (t.startsWith('blb_')) {
    return res.status(403).json({ error: 'This action is not allowed with an API token. Please sign in in the browser.' });
  }
  try {
    const session = await sessionUser(t);
    if (session.error) return res.status(401).json({ error: session.error });
    req.user = session.user;
    req.company = await resolveCompany(session.user.id, req.headers['x-company-id'] || readCookie(req, COMPANY_COOKIE));
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Session expired' });
  }
}

/** Sign out the current browser session on the server (logout); API tokens stay untouched. */
async function revokeSession(req) {
  const t = readToken(req);
  if (!t || t.startsWith('blb_')) return;
  try {
    const payload = /** @type {any} */ (jwt.verify(t, JWT_SECRET, { algorithms: ['HS256'] }));
    await require('./sessions').revoke(payload.jti, payload.exp);
    // Access token of the app: end the app session too, otherwise it could still be renewed
    if (payload.sid != null) await require('./appSessions').revokeById(payload.uid, payload.sid);
  } catch (_) {
    /* invalid token: nothing to block */
  }
}

/** Middleware: requires a valid login (JWT or API token), attaches req.user + req.company. */
/**
 * Checks the session or API token and sets `req.user`/`req.company`. Returns `null` on success, otherwise the error
 * message for the 401 response.
 * @returns {Promise<string|null>}
 */
async function authenticate(req) {
  const t = readToken(req);
  if (!t) return 'Not signed in';
  try {
    // API token (blb_…)
    if (t.startsWith('blb_')) {
      const row = await db.get('SELECT * FROM api_tokens WHERE token_hash=?', sha256(t));
      if (!row) return 'Invalid API token';
      // The token acts with the role and rights of its creator in the token's company (current membership, so that
      // downgrading/removing takes effect at once). Without a membership it has no effect.
      const user = row.user_id ? await db.get('SELECT id,email,name,locale,look FROM users WHERE id=?', row.user_id) : null;
      const company = await db.get('SELECT * FROM companies WHERE id=?', row.company_id);
      if (!user || !company || !(await hasMembership(company, user.id))) {
        return 'API token no longer valid: its creator is no longer a member of this company.';
      }
      await db.run('UPDATE api_tokens SET last_used_at=now() WHERE id=?', row.id);
      req.user = user;
      req.company = company;
      req.viaApiToken = true;
      req.apiTokenScopes = row.scopes || null;
      return null;
    }

    const session = await sessionUser(t);
    if (session.error) return session.error;
    const { user } = session;
    const requested = req.headers['x-company-id'] || readCookie(req, COMPANY_COOKIE);
    const company = await resolveCompany(user.id, requested);
    if (!company) return 'No company found';
    req.user = user;
    req.company = company;
    req.appSessionId = session.appSessionId;
    return null;
  } catch (_) {
    return 'Session expired';
  }
}

async function requireAuth(req, res, next) {
  const error = await authenticate(req);
  if (error) return res.status(401).json({ error });
  next();
}

/**
 * Like requireAuth, but without a valid sign-in the route answers `200 { user: null }` instead of 401.
 * For the page start: the interface asks whether someone is signed in without causing an error.
 */
async function optionalAuth(req, res, next) {
  const error = await authenticate(req);
  if (error) return res.json({ user: null });
  next();
}

/**
 * Create an account with its own company. `locale` is the interface language at registration (de/en); the company
 * (documents, client mails) keeps its own language.
 */
async function register(email, password, name, locale = 'de') {
  const addr = normalizeEmail(email);
  // Duplicates regardless of upper/lower case (also for older data with a different spelling)
  const exists = await db.get('SELECT id FROM users WHERE lower(email) = ?', addr);
  if (exists) throw Object.assign(new Error('Email is already registered'), { status: 400 });
  const passwordHash = await hashPassword(password);
  return db.tx(async (t) => {
    const info = await t.run(
      'INSERT INTO users (email, password_hash, name, locale, email_verified_at) VALUES (?,?,?,?,now())',
      addr,
      passwordHash,
      name || '',
      locale === 'en' ? 'en' : 'de'
    );
    const userId = info.lastInsertRowid;
    const cInfo = await t.run(
      `INSERT INTO companies (user_id, name, email, invoice_terms, invoice_footer, zugferd) VALUES (?,?,?,?,?,true)`,
      userId,
      name || 'Meine Firma',
      email,
      'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
      'Vielen Dank für Ihren Auftrag!'
    );
    await t.run('INSERT INTO company_users (company_id, user_id, role) VALUES (?,?,?)', cInfo.lastInsertRowid, userId, 'owner');
    return t.get('SELECT id, email, name FROM users WHERE id = ?', userId);
  });
}

/** Checks a TOTP code (without using it up). Use `consumeTotp` for sign-ins and confirmations. */
function verifyTotp(user, code) {
  const secret = openText(user.totp_secret);
  return !!secret && totp.verify(secret, code);
}

/**
 * Checks a user's TOTP code and uses up the time step atomically: the same (or an older) code is rejected
 * afterwards – even with simultaneous requests. `user` needs `id` and `totp_secret`.
 */
async function consumeTotp(user, code) {
  const secret = user ? openText(user.totp_secret) : '';
  const step = secret ? totp.verifyStep(secret, code) : -1;
  if (step < 0) return false;
  const row = await db.get(
    'UPDATE users SET totp_last_step=? WHERE id=? AND (totp_last_step IS NULL OR totp_last_step < ?) RETURNING id',
    step,
    user.id,
    step
  );
  return !!row;
}

/**
 * Determines the role and effective module rights in the current company (once per request):
 * `req.companyRole`, `req.permissions` (module → none/read/write) and `req.can(modul, aktion)`.
 *
 * - API tokens act with the role and overrides of their creator (current membership in the token's company;
 *   `requireAuth` rejects tokens without a membership). Granting owner via a token is blocked in
 *   `routes/companies.js`, instance functions by `requireInstanceAdmin`.
 * - If the membership row is missing, `owner` applies only to old data without any member (`isLegacyOwner`), otherwise
 *   403.
 * - Enforcement per module is done by `requireModule()` from `src/permissions.js`
 *   (in `src/server.js` per mount); `viewer` has read rights only by preset.
 */
async function attachRole(req, res, next) {
  try {
    const row = await db.get('SELECT role, permissions FROM company_users WHERE company_id=? AND user_id=?', req.company.id, req.user.id);
    // Without a membership row only legacy owners count as owner; otherwise the membership has just been removed
    // (time window between requireAuth and here) → no rights instead of owner across the board.
    if (!row && !(await isLegacyOwner(req.company, req.user.id))) {
      return res.status(403).json({ error: 'Not a member of this company' });
    }
    const role = row ? row.role : 'owner';
    const overrides = row ? row.permissions : null;
    req.companyRole = role;
    req.permissionOverrides = overrides;
    // Restricted API token: at most its own rights
    req.permissions = permissions.restrict(permissions.resolve(role, overrides), req.apiTokenScopes);
    req.can = (mod, action = 'read') => permissions.can(req.permissions, mod, action);
    if (!req.can('clients')) {
      const json = res.json.bind(res);
      res.json = (body) => json(withoutClientRecord(body));
    }
    next();
  } catch (e) {
    next(e);
  }
}

/** Address of the demo account from `npm run seed` – the password is publicly known. */
const DEMO_EMAILS = ['demo@example.org'];

/** Email addresses of the instance administrators from BELEGBAUM_ADMIN_EMAILS (comma-separated). */
function instanceAdminEmails() {
  return String(process.env.BELEGBAUM_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Is self-registration allowed? Can be switched off with `BELEGBAUM_REGISTRATION=closed`; default: open (as before).
 */
function registrationOpen() {
  if (demoMode.enabled()) return false;
  return !['closed', '0', 'false', 'off'].includes(String(process.env.BELEGBAUM_REGISTRATION || '').trim().toLowerCase());
}

/**
 * First setup with registration closed: as long as there is no account yet, exactly one person may register – with the
 * setup code from `BELEGBAUM_SETUP_CODE` (created by `deploy/belegbaum-host`). Without BELEGBAUM_ADMIN_EMAILS this
 * first account is the instance admin. Without a code, registration stays closed.
 */
function setupCode() {
  return String(process.env.BELEGBAUM_SETUP_CODE || '').trim();
}

/** true if the instance is still empty and can be set up with a setup code. */
/**
 * Does the demo account from `npm run seed` exist? Only then does the sign-in form on localhost show its credentials.
 */
async function demoAccountExists() {
  return !!(await db.get('SELECT id FROM users WHERE email = ? LIMIT 1', DEMO_EMAILS[0]));
}

async function setupPending() {
  if (demoMode.enabled() || registrationOpen() || !setupCode()) return false;
  return !(await db.get('SELECT id FROM users LIMIT 1'));
}

/** true if anybody may register and nobody has yet: the sign-in page then starts with creating the account. */
async function awaitsFirstAccount() {
  if (demoMode.enabled() || !registrationOpen()) return false;
  return !(await db.get('SELECT id FROM users LIMIT 1'));
}

/** Compares the entered setup code in constant time. */
function setupCodeMatches(input) {
  const want = Buffer.from(setupCode());
  const got = Buffer.from(String(input || '').trim());
  return want.length > 0 && got.length === want.length && require('crypto').timingSafeEqual(got, want);
}

/** true if the address is in BELEGBAUM_ADMIN_EMAILS (such accounts are only created by registration). */
function isAdminEmail(email) {
  return instanceAdminEmails().includes(normalizeEmail(email));
}

/**
 * Instance admin (backups, monitoring – affects all tenants): set by BELEGBAUM_ADMIN_EMAILS;
 * if the variable is empty, the user who registered first counts.
 * The comparison is strictly with the stored (normalised) address – a variant in different
 * upper/lower case does not count.
 */
async function isInstanceAdmin(user) {
  // Backups contain the whole database: nobody gets at them in the public demo
  if (!user || !user.id || demoMode.enabled()) return false;
  const emails = instanceAdminEmails();
  if (emails.length) return emails.includes(String(user.email || ''));
  const first = await db.get('SELECT id, email FROM users ORDER BY id LIMIT 1');
  // In production the demo account (password publicly known) is never instance admin by fallback
  if (first && process.env.NODE_ENV === 'production' && DEMO_EMAILS.includes(first.email)) return false;
  return !!first && first.id === user.id;
}

/**
 * Addresses of the instance admins for mails about the operation (src/failureAlerts.js), with the language of their account. The same people as in
 * `isInstanceAdmin`; an address from BELEGBAUM_ADMIN_EMAILS counts without an account too, because the operator entered it. An address that
 * somebody typed in at registration and never confirmed gets nothing.
 * @returns {Promise<{ email: string, locale: string }[]>}
 */
async function instanceAdminContacts() {
  if (demoMode.enabled()) return [];
  const emails = [...new Set(instanceAdminEmails())].filter((e) => /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(e));
  if (instanceAdminEmails().length) {
    const known = await db.all('SELECT email, locale FROM users WHERE email = ANY(?)', [emails]);
    return emails.map((email) => ({ email, locale: known.find((u) => u.email === email)?.locale || 'de' }));
  }
  const first = await db.get('SELECT id, email, locale, email_verified_at FROM users ORDER BY id LIMIT 1');
  if (!first || !(await isInstanceAdmin(first))) return [];
  if (!first.email_verified_at && require('./accountVerify').verificationRequired()) return [];
  return [{ email: first.email, locale: first.locale || 'de' }];
}

/** Middleware: account actions (password, email, 2FA, new API tokens) only with a real session, never via API token. */
function denyApiToken(req, res, next) {
  if (req.viaApiToken) {
    return res.status(403).json({ error: 'This action is not allowed with an API token. Please sign in in the browser.' });
  }
  next();
}

/** Middleware: only instance admins with a real session (no API tokens). */
async function requireInstanceAdmin(req, res, next) {
  try {
    if (req.viaApiToken || !(await isInstanceAdmin(req.user))) {
      return res.status(403).json({ error: 'Only for instance administrators.' });
    }
    next();
  } catch (e) {
    next(e);
  }
}

module.exports = {
  requireAuth,
  sessionUser,
  optionalAuth,
  revokeSession,
  requireSession,
  attachRole,
  isInstanceAdmin,
  isAdminEmail,
  instanceAdminEmails,
  instanceAdminContacts,
  registrationOpen,
  setupPending,
  awaitsFirstAccount,
  demoAccountExists,
  setupCodeMatches,
  DEMO_EMAILS,
  requireInstanceAdmin,
  denyApiToken,
  register,
  verifyPassword,
  signToken,
  bumpTokenVersion,
  renewSession,
  BCRYPT_ROUNDS,
  hashPassword,
  resolveCompany,
  verifyTotp,
  consumeTotp,
  sha256,
  COOKIE,
  COMPANY_COOKIE,
  JWT_SECRET,
  SESSION_MAX_AGE,
  MIN_PASSWORD,
  weakPassword,
};
