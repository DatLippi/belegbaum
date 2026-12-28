'use strict';

/**
 * Roles and rights per module.
 *
 * Every membership (`company_users`) has a role (preset) and optionally
 * individual overrides (`company_users.permissions`, JSONB: module → 'none'|'read'|'write').
 * `NULL` means: only the role preset applies.
 *
 * Rules:
 * - `owner`/`admin` always have all rights including the module `admin`; overrides have no effect there.
 * - The module `admin` (company settings, API tokens, webhooks, email, payment providers,
 *   custom fields) is tied to the role and cannot be granted by an override.
 * - `viewer` stays a read-only role: overrides can hide modules (`none`),
 *   but cannot grant a write right.
 * - Unknown roles (old data with free text) are treated like `member`.
 * - API tokens act with the current role and the overrides of their creator (see `attachRole` in `src/auth.js`).
 */

const LEVELS = ['none', 'read', 'write'];
const RANK = { none: 0, read: 1, write: 2 };

/** Modules with their German label (order = display in the rights matrix). */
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
/** Module names in error messages; src/locales/errors.de.js has the German ones. */
const MODULE_NAME = {
  invoices: 'Invoices',
  quotes: 'Quotes',
  clients: 'Clients',
  products: 'Products',
  payments: 'Payments',
  expenses: 'Expenses',
  projects: 'Projects',
  reports: 'Reports',
  exports: 'Export & import',
  audit: 'Archive & GoBD',
  admin: 'Administration',
};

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

/** Role presets. */
const PRESETS = {
  owner: all('write'),
  admin: all('write'),
  member: { ...all('write'), audit: 'read', admin: 'none' },
  // Accounting: edit documents/payments/expenses/export; clients, products and
  // projects/times read only (follow billable times, do not change master data).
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
 * Checks overrides from a request. Returns `{ value }` (normalised object or `null`)
 * or `{ error }` with a message.
 */
function validateOverrides(input) {
  if (input === null || input === undefined || input === '') return { value: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Rights must be an object module → level.' };
  const out = {};
  for (const [mod, level] of Object.entries(input)) {
    if (!MODULE_IDS.includes(mod)) return { error: `Unknown module: ${mod}` };
    if (mod === 'admin') return { error: 'The “Administration” module is tied to the owner/administrator role.' };
    if (level === 'preset' || level === null || level === undefined || level === '') continue;
    if (!LEVELS.includes(level)) return { error: `Invalid level for ${mod}: ${level} (allowed: none, read, write)` };
    out[mod] = level;
  }
  return { value: Object.keys(out).length ? out : null };
}

/** Token preset "read only": read all modules, not the administration. */
const READ_ONLY_SCOPES = Object.freeze(Object.fromEntries(MODULE_IDS.map((m) => [m, m === 'admin' ? 'none' : 'read'])));

/**
 * Check the rights of an API token: empty/`full` = like the creator (null), `read` = read only,
 * otherwise an object module → level (missing modules = none).
 * @returns {{ value?: Record<string,string>|null, error?: string }}
 */
function validateScopes(input) {
  if (input === null || input === undefined || input === '' || input === 'full') return { value: null };
  if (input === 'read') return { value: { ...READ_ONLY_SCOPES } };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Token rights: “full”, “read” or an object module → level.' };
  const out = Object.fromEntries(MODULE_IDS.map((m) => [m, 'none']));
  for (const [mod, level] of Object.entries(input)) {
    if (!MODULE_IDS.includes(mod)) return { error: `Unknown module: ${mod}` };
    if (!LEVELS.includes(level)) return { error: `Invalid level for ${mod}: ${level} (allowed: none, read, write)` };
    out[mod] = level;
  }
  return { value: out };
}

/** Limit rights to those of a token (the minimum per module; modules not named = none). */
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
 * Effective rights: preset of the role, overlaid by valid overrides.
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
    // viewer stays read-only: at most 'read'
    perms[mod] = r === 'viewer' && level === 'write' ? 'read' : level;
  }
  return perms;
}

/**
 * @param {Record<string,string>} perms effective rights
 * @param {string} mod module
 * @param {string} action 'read' or 'write'
 */
function can(perms, mod, action = 'read') {
  if (!perms) return false;
  return (RANK[perms[mod]] || 0) >= (RANK[action] || 2);
}

/** Action from the HTTP method: GET/HEAD/OPTIONS = read, otherwise write. */
const actionFor = (method) => (['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase()) ? 'read' : 'write');

function forbidden(mod, action) {
  const what = action === 'write' ? 'write access' : 'read access';
  return Object.assign(new Error(`Not permitted: ${what} for “${MODULE_NAME[mod] || mod}” required.`), { status: 403 });
}

/**
 * Throws 403 if the request does not have the module right – for endpoints that write to or read from modules
 * beyond their own (e.g. invoice from times, quote → invoice).
 * @param {{ can?: (mod: string, action?: string) => boolean }} req
 * @param {string} mod
 * @param {'read'|'write'} [action]
 */
function assertCan(req, mod, action = 'write') {
  if (typeof req.can !== 'function' || !req.can(mod, action)) throw forbidden(mod, action);
}

/**
 * Express middleware: requires the read right (GET/HEAD) or write right for the module.
 * Precondition: `attachRole` has set `req.can`.
 * @param {string} mod
 * @param {'read'|'write'} [fixedAction] fixed action instead of one derived from the method
 */
function requireModule(mod, fixedAction) {
  if (!MODULE_IDS.includes(mod)) throw new Error(`Unknown module: ${mod}`);
  return function requireModuleMw(req, res, next) {
    const action = fixedAction || actionFor(req.method);
    if (typeof req.can === 'function' && req.can(mod, action)) return next();
    const err = forbidden(mod, action);
    return res.status(403).json({ error: err.message, module: mod, required: action });
  };
}

/**
 * Like `requireModule`, but reading is free for everyone signed in; only writing requires
 * the module right (e.g. custom field definitions, which every form needs for rendering).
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
