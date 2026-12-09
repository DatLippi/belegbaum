'use strict';

/**
 * Rollen und Rechte pro Modul.
 *
 * Jede Mitgliedschaft (`company_users`) hat eine Rolle (Preset) und optional
 * Einzel-Overrides (`company_users.permissions`, JSONB: Modul → 'none'|'read'|'write').
 * `NULL` bedeutet: nur das Rollen-Preset gilt.
 *
 * Regeln:
 * - `owner`/`admin` haben immer alle Rechte inkl. Modul `admin`; Overrides wirken dort nicht.
 * - Das Modul `admin` (Firmeneinstellungen, API-Tokens, Webhooks, E-Mail, Zahlungsanbieter,
 *   Zusatzfelder) ist an die Rolle gebunden und per Override nicht vergebbar.
 * - `viewer` bleibt eine Nur-Lese-Rolle: Overrides können Module ausblenden (`none`),
 *   aber kein Schreibrecht verleihen.
 * - Unbekannte Rollen (Altdaten mit freiem Text) werden wie `member` behandelt.
 * - API-Tokens handeln mit der aktuellen Rolle und den Overrides ihres Erstellers (siehe `attachRole` in `src/auth.js`).
 */

const LEVELS = ['none', 'read', 'write'];
const RANK = { none: 0, read: 1, write: 2 };

/** Module mit deutscher Bezeichnung (Reihenfolge = Anzeige in der Rechte-Matrix). */
const MODULES = [
  { id: 'invoices', label: 'Rechnungen', hint: 'Rechnungen, Mahnwesen, wiederkehrende Rechnungen' },
  { id: 'quotes', label: 'Angebote', hint: 'Angebote, wiederkehrende Angebote' },
  { id: 'clients', label: 'Kunden', hint: 'Kunden, Kundengruppen' },
  { id: 'products', label: 'Produkte', hint: 'Produkte und Lager' },
  { id: 'payments', label: 'Zahlungen', hint: 'Zahlungen, Bankabgleich' },
  { id: 'expenses', label: 'Ausgaben', hint: 'Ausgaben, wiederkehrende Ausgaben, Lieferanten' },
  { id: 'projects', label: 'Projekte', hint: 'Projekte, Aufgaben, Zeiterfassung' },
  { id: 'reports', label: 'Berichte', hint: 'Auswertungen und Dashboard-Diagramme' },
  { id: 'exports', label: 'Export & Import', hint: 'CSV/DATEV-Export, CSV-Import' },
  { id: 'audit', label: 'Archiv & GoBD', hint: 'Protokoll, Hash-Kette, Belegarchiv' },
  { id: 'admin', label: 'Verwaltung', hint: 'Firmeneinstellungen, Team, API, Webhooks, E-Mail, Zahlungsanbieter' },
];
const MODULE_IDS = MODULES.map((m) => m.id);
const MODULE_LABEL = Object.fromEntries(MODULES.map((m) => [m.id, m.label]));

const ROLES = ['owner', 'admin', 'member', 'accountant', 'viewer'];
const ROLE_LABEL = {
  owner: 'Eigentümer',
  admin: 'Administrator',
  member: 'Mitarbeiter',
  accountant: 'Buchhaltung',
  viewer: 'Nur Lesen',
};
const ROLE_HINT = {
  owner: 'Voller Zugriff, verwaltet Team und Eigentümer.',
  admin: 'Voller Zugriff inkl. Einstellungen und Team (keine Eigentümer).',
  member: 'Alle Fachbereiche bearbeiten, keine Verwaltung.',
  accountant: 'Belege, Zahlungen, Ausgaben, Berichte und Export; Kunden/Produkte/Projekte nur lesen.',
  viewer: 'Alles lesen (außer Verwaltung), nichts ändern.',
};

const all = (level) => Object.fromEntries(MODULE_IDS.map((m) => [m, level]));

/** Rollen-Presets. */
const PRESETS = {
  owner: all('write'),
  admin: all('write'),
  member: { ...all('write'), audit: 'read', admin: 'none' },
  // Buchhaltung: Belege/Zahlungen/Ausgaben/Export bearbeiten; Kunden, Produkte und
  // Projekte/Zeiten nur lesen (abrechenbare Zeiten nachvollziehen, Stammdaten nicht ändern).
  accountant: {
    invoices: 'write',
    quotes: 'write',
    clients: 'read',
    products: 'read',
    payments: 'write',
    expenses: 'write',
    projects: 'read',
    reports: 'read',
    exports: 'write',
    audit: 'read',
    admin: 'none',
  },
  viewer: { ...all('read'), admin: 'none' },
};

const isFullRole = (role) => role === 'owner' || role === 'admin';
const normRole = (role) => (ROLES.includes(role) ? role : 'member');

/**
 * Prüft Overrides aus einer Anfrage. Liefert `{ value }` (normiertes Objekt oder `null`)
 * oder `{ error }` mit deutscher Meldung.
 */
function validateOverrides(input) {
  if (input === null || input === undefined || input === '') return { value: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Rechte müssen ein Objekt Modul → Stufe sein.' };
  const out = {};
  for (const [mod, level] of Object.entries(input)) {
    if (!MODULE_IDS.includes(mod)) return { error: `Unbekanntes Modul: ${mod}` };
    if (mod === 'admin') return { error: 'Das Modul „Verwaltung“ ist an die Rolle Eigentümer/Administrator gebunden.' };
    if (level === 'preset' || level === null || level === undefined || level === '') continue;
    if (!LEVELS.includes(level)) return { error: `Ungültige Stufe für ${mod}: ${level} (erlaubt: none, read, write)` };
    out[mod] = level;
  }
  return { value: Object.keys(out).length ? out : null };
}

/** Token-Voreinstellung „nur lesen“: alle Module lesen, Verwaltung nicht. */
const READ_ONLY_SCOPES = Object.freeze(Object.fromEntries(MODULE_IDS.map((m) => [m, m === 'admin' ? 'none' : 'read'])));

/**
 * Rechte eines API-Tokens prüfen: leer/`full` = wie der Ersteller (null), `read` = nur lesen,
 * sonst Objekt Modul → Stufe (fehlende Module = none).
 * @returns {{ value?: Record<string,string>|null, error?: string }}
 */
function validateScopes(input) {
  if (input === null || input === undefined || input === '' || input === 'full') return { value: null };
  if (input === 'read') return { value: { ...READ_ONLY_SCOPES } };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Token-Rechte: „full“, „read“ oder ein Objekt Modul → Stufe.' };
  const out = Object.fromEntries(MODULE_IDS.map((m) => [m, 'none']));
  for (const [mod, level] of Object.entries(input)) {
    if (!MODULE_IDS.includes(mod)) return { error: `Unbekanntes Modul: ${mod}` };
    if (!LEVELS.includes(level)) return { error: `Ungültige Stufe für ${mod}: ${level} (erlaubt: none, read, write)` };
    out[mod] = level;
  }
  return { value: out };
}

/** Rechte auf die eines Tokens begrenzen (je Modul das Minimum; nicht genannte Module = none). */
function restrict(perms, scopes) {
  if (!scopes || typeof scopes !== 'object') return perms;
  const out = {};
  for (const mod of Object.keys(perms)) {
    const cap = LEVELS.includes(scopes[mod]) ? scopes[mod] : 'none';
    out[mod] = RANK[perms[mod]] <= RANK[cap] ? perms[mod] : cap;
  }
  return out;
}

/**
 * Effektive Rechte: Preset der Rolle, überlagert von gültigen Overrides.
 * @param {string} role
 * @param {Record<string,string>|null} [overrides]
 * @returns {Record<string,'none'|'read'|'write'>}
 */
function resolve(role, overrides) {
  const r = normRole(role);
  const perms = { ...PRESETS[r] };
  if (isFullRole(r) || !overrides || typeof overrides !== 'object') return perms;
  for (const [mod, level] of Object.entries(overrides)) {
    if (!MODULE_IDS.includes(mod) || mod === 'admin' || !LEVELS.includes(level)) continue;
    // viewer bleibt Nur-Lesen: höchstens 'read'
    perms[mod] = r === 'viewer' && level === 'write' ? 'read' : level;
  }
  return perms;
}

/**
 * @param {Record<string,string>} perms effektive Rechte
 * @param {string} mod Modul
 * @param {string} action 'read' oder 'write'
 */
function can(perms, mod, action = 'read') {
  if (!perms) return false;
  return (RANK[perms[mod]] || 0) >= (RANK[action] || 2);
}

/** Aktion aus der HTTP-Methode: GET/HEAD/OPTIONS = lesen, sonst schreiben. */
const actionFor = (method) => (['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase()) ? 'read' : 'write');

function forbidden(mod, action) {
  const what = action === 'write' ? 'Schreibrecht' : 'Leserecht';
  return Object.assign(new Error(`Keine Berechtigung: ${what} für „${MODULE_LABEL[mod] || mod}“ erforderlich.`), { status: 403 });
}

/**
 * Wirft 403, wenn die Anfrage das Modulrecht nicht hat – für Endpunkte, die über ihr eigenes Modul hinaus
 * in andere Module schreiben oder lesen (z. B. Rechnung aus Zeiten, Angebot → Rechnung).
 * @param {{ can?: (mod: string, action?: string) => boolean }} req
 * @param {string} mod
 * @param {'read'|'write'} [action]
 */
function assertCan(req, mod, action = 'write') {
  if (typeof req.can !== 'function' || !req.can(mod, action)) throw forbidden(mod, action);
}

/**
 * Express-Middleware: verlangt für das Modul Leserecht (GET/HEAD) bzw. Schreibrecht.
 * Voraussetzung: `attachRole` hat `req.can` gesetzt.
 * @param {string} mod
 * @param {'read'|'write'} [fixedAction] feste Aktion statt aus der Methode abgeleitet
 */
function requireModule(mod, fixedAction) {
  if (!MODULE_IDS.includes(mod)) throw new Error(`Unbekanntes Modul: ${mod}`);
  return function requireModuleMw(req, res, next) {
    const action = fixedAction || actionFor(req.method);
    if (typeof req.can === 'function' && req.can(mod, action)) return next();
    const err = forbidden(mod, action);
    return res.status(403).json({ error: err.message, module: mod, required: action });
  };
}

/**
 * Wie `requireModule`, aber Lesen ist für jeden Angemeldeten frei; nur Schreiben verlangt
 * das Modulrecht (z. B. Zusatzfeld-Definitionen, die jedes Formular zum Rendern braucht).
 * @param {string} mod
 */
function requireModuleWrite(mod) {
  const check = requireModule(mod, 'write');
  return function requireModuleWriteMw(req, res, next) {
    if (actionFor(req.method) === 'read') return next();
    return check(req, res, next);
  };
}

module.exports = {
  LEVELS,
  MODULES,
  MODULE_IDS,
  MODULE_LABEL,
  ROLES,
  ROLE_LABEL,
  ROLE_HINT,
  PRESETS,
  isFullRole,
  normRole,
  validateOverrides,
  READ_ONLY_SCOPES,
  validateScopes,
  restrict,
  resolve,
  can,
  actionFor,
  forbidden,
  assertCan,
  requireModule,
  requireModuleWrite,
};
