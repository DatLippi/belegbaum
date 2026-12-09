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

const JWT_SECRET = process.env.BELEGBAUM_SECRET || 'belegbaum-dev-secret-change-me';
const COOKIE = 'belegbaum_token';
const COMPANY_COOKIE = 'belegbaum_company';
const TOKEN_TTL = '30d';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
/** Mindestlänge für Passwörter von Benutzern und Portal-Kunden (einheitlich). */
const MIN_PASSWORD = 8;
const COMMON_PASSWORDS = new Set(require('./commonPasswords'));

/**
 * Leicht zu erratende Passwörter ablehnen – ergänzend zur Mindestlänge, die jede Route selbst
 * mit eigener Meldung prüft: verbreitete Passwörter (`src/commonPasswords.js`), ein einziges wiederholtes Zeichen und
 * die eigene E-Mail-Adresse bzw. deren Namensteil. Liefert die Fehlermeldung oder `null`.
 * @param {any} password
 * @param {{ email?: string }} [opts]
 */
function weakPassword(password, { email = '' } = {}) {
  const pw = String(password || '');
  // bcrypt wertet nur die ersten 72 Byte aus – längere Passwörter wären unbemerkt gekürzt
  if (Buffer.byteLength(pw, 'utf8') > 72) return 'Das Passwort ist zu lang (höchstens 72 Byte).';
  const lower = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(pw)) {
    return 'Dieses Passwort ist zu verbreitet und leicht zu erraten – bitte ein anderes wählen.';
  }
  const mail = String(email || '').trim().toLowerCase();
  if (mail && (lower === mail || lower === mail.split('@')[0])) return 'Das Passwort darf nicht der E-Mail-Adresse entsprechen.';
  return null;
}
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

// Nur im Integrationstest-Lauf (eigene Test-DB) billig: bcrypt kostet sonst ~110 ms je Hash.
// Zusätzlich nur gegen eine Test-Datenbank (Name endet auf _test bzw. _test_N) – eine versehentlich gesetzte Variable
// schwächt so keine echten Passwort-Hashes.
const BCRYPT_ROUNDS =
  process.env.BELEGBAUM_TEST_DB === '1' && process.env.NODE_ENV !== 'production' && /_test(_\d+)?$/.test(process.env.PGDATABASE || '') ? 4 : 10;

// Passwort-Hashing (bcrypt in reinem JS) ist teuer: asynchron, damit die Event-Loop zwischendurch frei bleibt, und
// höchstens HASH_CONCURRENCY gleichzeitig; stehen mehr als HASH_QUEUE Prüfungen an, gibt es 429 statt einer
// lahmgelegten Instanz (Anmelde-Flut).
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
      throw Object.assign(new Error('Zu viele Anmeldeversuche gleichzeitig – bitte kurz warten.'), { status: 429 });
    }
    await new Promise((resolve) => hashWaiting.push(() => resolve(undefined))); // Platz wird direkt übergeben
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
/** Login-JWT; `tv` (Token-Version) erlaubt den Widerruf aller Sitzungen eines Benutzers (wie im Portal). */
function signToken(user) {
  return jwt.sign({ uid: user.id, email: user.email, tv: Number(user.token_version) || 0 }, JWT_SECRET, {
    expiresIn: TOKEN_TTL,
    jwtid: require('./sessions').newJti(),
  });
}

/**
 * Token-Version erhöhen (beendet alle Sitzungen des Benutzers, auch die der Mobile App); liefert den aktualisierten
 * Benutzer.
 */
async function bumpTokenVersion(userId, q = db) {
  const user = await q.get('UPDATE users SET token_version = token_version + 1 WHERE id=? RETURNING id, email, name, token_version', userId);
  await require('./appSessions').revokeAllForUser(userId, q);
  return user;
}

/**
 * Nach dem Erhöhen der Token-Version die eigene Sitzung mit neuem Cookie fortführen. Nicht für Anfragen der Mobile App:
 * Deren App-Sitzung ist mit `bumpTokenVersion` beendet; ein Cookie wäre eine 30-Tage-Sitzung außerhalb der Geräteliste
 * (native HTTP-Clients speichern Cookies oft still) – die App meldet sich stattdessen neu an.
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
 * Firmen ohne jede `company_users`-Zeile stammen aus der Zeit vor der Team-Verwaltung; dort gilt
 * `companies.user_id` als Eigentümer. Hat die Firma Mitglieder, zählt nur die Mitgliedschaft
 * (ein entfernter Ersteller erhält so keinen Zugriff zurück).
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
  // Ohne Auswahl: die älteste Mitgliedschaft (in der Regel die eigene Firma). Nicht die kleinste Firmen-ID –
  // sonst würde eine fremde, früher angelegte Firma nach dem Hinzufügen still zur aktiven Firma.
  const c = await db.get(
    `SELECT c.* FROM companies c JOIN company_users cu ON cu.company_id=c.id WHERE cu.user_id=? ORDER BY cu.id LIMIT 1`,
    userId
  );
  if (c) return c;
  // Fallback für Bestandsdaten ohne company_users-Eintrag (nur Firmen ganz ohne Mitglieder)
  const legacy = await db.get('SELECT * FROM companies WHERE user_id=? ORDER BY id LIMIT 1', userId);
  return (await isLegacyOwner(legacy, userId)) ? legacy : null;
}

/**
 * Benutzer zu einem Sitzungs-JWT (wirft bei ungültiger Signatur). Widerrufen (Passwort oder E-Mail geändert, 2FA an/aus,
 * überall abgemeldet), wenn `tv` nicht passt; alte Tokens ohne `tv` gelten als 0.
 * @param {string} t
 * @returns {Promise<{ user?: any, error?: string, appSessionId?: number | null }>}
 */
async function sessionUser(t) {
  const payload = /** @type {any} */ (jwt.verify(t, JWT_SECRET, { algorithms: ['HS256'] }));
  const row = await db.get('SELECT id, email, name, locale, look, totp_enabled, created_at, token_version FROM users WHERE id = ?', payload.uid);
  if (!row) return { error: 'Benutzer nicht gefunden' };
  const { token_version: tokenVersion, ...user } = row;
  if ((Number(payload.tv) || 0) !== (Number(tokenVersion) || 0)) return { error: 'Sitzung abgelaufen' };
  // Abgemeldete Sitzung (serverseitiger Logout)
  if (await require('./sessions').isRevoked(payload.jti)) return { error: 'Sitzung abgelaufen' };
  // Zugriffs-Token der Mobile App: die zugehörige App-Sitzung muss noch aktiv sein (Gerät abgemeldet/gesperrt)
  if (payload.sid != null && !(await require('./appSessions').isActive(payload.sid, user.id))) return { error: 'Sitzung abgelaufen' };
  return { user, appSessionId: payload.sid != null ? Number(payload.sid) : null };
}

/**
 * Middleware: angemeldeter Benutzer per Browser-Sitzung, Firma optional (`req.company` kann null sein) – für
 * Aktionen, die auch ohne jede Mitgliedschaft möglich sein müssen (Team-Einladung annehmen). Nie per API-Token.
 */
async function requireSession(req, res, next) {
  const t = readToken(req);
  if (!t) return res.status(401).json({ error: 'Nicht angemeldet' });
  if (t.startsWith('blb_')) {
    return res.status(403).json({ error: 'Diese Aktion ist mit einem API-Token nicht erlaubt. Bitte im Browser anmelden.' });
  }
  try {
    const session = await sessionUser(t);
    if (session.error) return res.status(401).json({ error: session.error });
    req.user = session.user;
    req.company = await resolveCompany(session.user.id, req.headers['x-company-id'] || readCookie(req, COMPANY_COOKIE));
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Sitzung abgelaufen' });
  }
}

/** Die aktuelle Browser-Sitzung serverseitig abmelden (Logout); API-Tokens bleiben unberührt. */
async function revokeSession(req) {
  const t = readToken(req);
  if (!t || t.startsWith('blb_')) return;
  try {
    const payload = /** @type {any} */ (jwt.verify(t, JWT_SECRET, { algorithms: ['HS256'] }));
    await require('./sessions').revoke(payload.jti, payload.exp);
    // Zugriffs-Token der App: auch die App-Sitzung beenden, sonst ließe sie sich weiter erneuern
    if (payload.sid != null) await require('./appSessions').revokeById(payload.uid, payload.sid);
  } catch (_) {
    /* ungültiges Token: nichts zu sperren */
  }
}

/** Middleware: verlangt gültiges Login (JWT oder API-Token), hängt req.user + req.company an. */
/**
 * Prüft Sitzung oder API-Token und setzt `req.user`/`req.company`. Liefert `null` bei Erfolg, sonst die
 * Fehlermeldung für die 401-Antwort.
 * @returns {Promise<string|null>}
 */
async function authenticate(req) {
  const t = readToken(req);
  if (!t) return 'Nicht angemeldet';
  try {
    // API-Token (blb_…)
    if (t.startsWith('blb_')) {
      const row = await db.get('SELECT * FROM api_tokens WHERE token_hash=?', sha256(t));
      if (!row) return 'Ungültiger API-Token';
      // Der Token handelt mit Rolle und Rechten seines Erstellers in der Token-Firma (aktuelle
      // Mitgliedschaft, damit Herabstufen/Entfernen sofort wirkt). Ohne Mitgliedschaft ist er unwirksam.
      const user = row.user_id ? await db.get('SELECT id,email,name,locale,look FROM users WHERE id=?', row.user_id) : null;
      const company = await db.get('SELECT * FROM companies WHERE id=?', row.company_id);
      if (!user || !company || !(await hasMembership(company, user.id))) {
        return 'API-Token unwirksam: Der Ersteller ist kein Mitglied dieser Firma mehr.';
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
    if (!company) return 'Keine Firma gefunden';
    req.user = user;
    req.company = company;
    req.appSessionId = session.appSessionId;
    return null;
  } catch (_) {
    return 'Sitzung abgelaufen';
  }
}

async function requireAuth(req, res, next) {
  const error = await authenticate(req);
  if (error) return res.status(401).json({ error });
  next();
}

/**
 * Wie requireAuth, aber ohne gültige Anmeldung antwortet die Route mit `200 { user: null }` statt 401.
 * Für den Seitenstart: Die Oberfläche fragt, ob jemand angemeldet ist, ohne einen Fehler zu erzeugen.
 */
async function optionalAuth(req, res, next) {
  const error = await authenticate(req);
  if (error) return res.json({ user: null });
  next();
}

/**
 * Konto mit eigener Firma anlegen. `locale` ist die Oberflächensprache bei der Registrierung (de/en); die Firma
 * (Belege, Kunden-Mails) bleibt bei ihrer eigenen Sprache.
 */
async function register(email, password, name, locale = 'de') {
  const addr = normalizeEmail(email);
  // Dubletten unabhängig von Groß-/Kleinschreibung (auch für Altbestände mit abweichender Schreibweise)
  const exists = await db.get('SELECT id FROM users WHERE lower(email) = ?', addr);
  if (exists) throw Object.assign(new Error('E-Mail ist bereits registriert'), { status: 400 });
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
      `INSERT INTO companies (user_id, name, email, invoice_terms, invoice_footer) VALUES (?,?,?,?,?)`,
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

/** Prüft einen TOTP-Code (ohne ihn zu verbrauchen). Für Anmeldungen und Bestätigungen `consumeTotp` verwenden. */
function verifyTotp(user, code) {
  const secret = openText(user.totp_secret);
  return !!secret && totp.verify(secret, code);
}

/**
 * Prüft den TOTP-Code eines Benutzers und verbraucht den Zeitschritt atomar: Derselbe (oder ein älterer)
 * Code wird danach abgelehnt – auch bei gleichzeitigen Anfragen. `user` braucht `id` und `totp_secret`.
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
 * Ermittelt Rolle und effektive Modulrechte in der aktuellen Firma (einmal je Anfrage):
 * `req.companyRole`, `req.permissions` (Modul → none/read/write) und `req.can(modul, aktion)`.
 *
 * - API-Tokens handeln mit Rolle und Overrides ihres Erstellers (aktuelle Mitgliedschaft in der
 *   Token-Firma; `requireAuth` weist Tokens ohne Mitgliedschaft ab). Owner-Vergabe per Token ist
 *   in `routes/companies.js` gesperrt, Instanz-Funktionen per `requireInstanceAdmin`.
 * - Fehlt die Mitgliedschaftszeile, gilt `owner` nur für Altdaten ohne jedes Mitglied (`isLegacyOwner`), sonst 403.
 * - Die Durchsetzung je Modul übernimmt `requireModule()` aus `src/permissions.js`
 *   (in `src/server.js` je Mount); `viewer` hat per Preset nur Leserechte.
 */
async function attachRole(req, res, next) {
  try {
    const row = await db.get('SELECT role, permissions FROM company_users WHERE company_id=? AND user_id=?', req.company.id, req.user.id);
    // Ohne Mitgliedschaftszeile nur Altdaten-Eigentümer als owner; sonst wurde die Mitgliedschaft gerade
    // entfernt (Zeitfenster zwischen requireAuth und hier) → keine Rechte statt pauschal owner.
    if (!row && !(await isLegacyOwner(req.company, req.user.id))) {
      return res.status(403).json({ error: 'Kein Mitglied dieser Firma' });
    }
    const role = row ? row.role : 'owner';
    const overrides = row ? row.permissions : null;
    req.companyRole = role;
    req.permissionOverrides = overrides;
    // Eingeschränkter API-Token: höchstens seine eigenen Rechte
    req.permissions = permissions.restrict(permissions.resolve(role, overrides), req.apiTokenScopes);
    req.can = (mod, action = 'read') => permissions.can(req.permissions, mod, action);
    next();
  } catch (e) {
    next(e);
  }
}

/** Adresse des Demo-Kontos aus `npm run seed` – Passwort öffentlich bekannt. */
const DEMO_EMAILS = ['demo@example.org'];

/** E-Mail-Adressen der Instanz-Administratoren aus BELEGBAUM_ADMIN_EMAILS (kommagetrennt). */
function instanceAdminEmails() {
  return String(process.env.BELEGBAUM_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/** Selbstregistrierung erlaubt? Abschaltbar mit `BELEGBAUM_REGISTRATION=closed`; Standard: offen (wie bisher). */
function registrationOpen() {
  return !['closed', '0', 'false', 'off'].includes(String(process.env.BELEGBAUM_REGISTRATION || '').trim().toLowerCase());
}

/**
 * Ersteinrichtung bei geschlossener Registrierung: Solange es noch kein Konto gibt, darf genau eine Person
 * registrieren – mit dem Einrichtungscode aus `BELEGBAUM_SETUP_CODE` (legt `deploy/belegbaum-host` an). Dieses
 * erste Konto ist ohne BELEGBAUM_ADMIN_EMAILS der Instanz-Admin. Ohne Code bleibt die Registrierung zu.
 */
function setupCode() {
  return String(process.env.BELEGBAUM_SETUP_CODE || '').trim();
}

/** true, wenn die Instanz noch leer ist und per Einrichtungscode eingerichtet werden kann. */
/** Gibt es das Demo-Konto aus `npm run seed`? Nur dann zeigt die Anmeldemaske auf localhost seine Zugangsdaten. */
async function demoAccountExists() {
  return !!(await db.get('SELECT id FROM users WHERE email = ? LIMIT 1', DEMO_EMAILS[0]));
}

async function setupPending() {
  if (registrationOpen() || !setupCode()) return false;
  return !(await db.get('SELECT id FROM users LIMIT 1'));
}

/** Vergleicht den eingegebenen Einrichtungscode in konstanter Zeit. */
function setupCodeMatches(input) {
  const want = Buffer.from(setupCode());
  const got = Buffer.from(String(input || '').trim());
  return want.length > 0 && got.length === want.length && require('crypto').timingSafeEqual(got, want);
}

/** true, wenn die Adresse in BELEGBAUM_ADMIN_EMAILS steht (solche Konten entstehen nur per Registrierung). */
function isAdminEmail(email) {
  return instanceAdminEmails().includes(normalizeEmail(email));
}

/**
 * Instanz-Admin (Backups, Monitoring – betrifft alle Mandanten): per BELEGBAUM_ADMIN_EMAILS
 * festgelegt; ist die Variable leer, gilt der zuerst registrierte Benutzer.
 * Verglichen wird strikt mit der gespeicherten (normalisierten) Adresse – eine Variante in anderer
 * Groß-/Kleinschreibung zählt nicht.
 */
async function isInstanceAdmin(user) {
  if (!user || !user.id) return false;
  const emails = instanceAdminEmails();
  if (emails.length) return emails.includes(String(user.email || ''));
  const first = await db.get('SELECT id, email FROM users ORDER BY id LIMIT 1');
  // Das Demo-Konto (Passwort öffentlich bekannt) ist in Produktion nie per Fallback Instanz-Admin
  if (first && process.env.NODE_ENV === 'production' && DEMO_EMAILS.includes(first.email)) return false;
  return !!first && first.id === user.id;
}

/** Middleware: Konto-Aktionen (Passwort, E-Mail, 2FA, neue API-Tokens) nur mit echter Sitzung, nie per API-Token. */
function denyApiToken(req, res, next) {
  if (req.viaApiToken) {
    return res.status(403).json({ error: 'Diese Aktion ist mit einem API-Token nicht erlaubt. Bitte im Browser anmelden.' });
  }
  next();
}

/** Middleware: nur Instanz-Admins mit echter Sitzung (keine API-Tokens). */
async function requireInstanceAdmin(req, res, next) {
  try {
    if (req.viaApiToken || !(await isInstanceAdmin(req.user))) {
      return res.status(403).json({ error: 'Nur für Instanz-Administratoren.' });
    }
    next();
  } catch (e) {
    next(e);
  }
}

module.exports = {
  requireAuth,
  optionalAuth,
  revokeSession,
  requireSession,
  attachRole,
  isInstanceAdmin,
  isAdminEmail,
  instanceAdminEmails,
  registrationOpen,
  setupPending,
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
