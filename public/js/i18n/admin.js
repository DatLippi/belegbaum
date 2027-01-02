// Admin translation (P3 "D1"): infrastructure for the multilingual administration interface.
//
// Scope: `public/js/i18n.js` stays the dictionary of the CUSTOMER interfaces (portal, public document
// links; language from `companies.locale`). This module belongs to the ADMIN interface; the language is
// a property of the user (`users.locale`, `GET /api/auth/me`, `PUT /api/settings/profile`).
// German (default) and English are supported. RTL languages (ar, he, fa, ur) are only prepared as
// infrastructure (`lang`/`dir` on the <html> element, logical CSS properties) and are not offered in
// the switch.
//
// ── Conventions for the extraction slices ───────────────────────────────────────────────────────
//  1. Every view gets its OWN dictionary: `public/js/i18n/locales/<view>.js`. Namespace =
//     file name of the view (`views/clients.js` → `clients`; the app shell is called `app`). This way
//     agents working in parallel never write to the same file. Shared texts (save, cancel …)
//     belong in `locales/common.js` (namespace `common`) – only add, rename nothing.
//  2. Keys are called `area.element` (e.g. `list.title`, `form.name`, `toast.saved`);
//     so in full `clients.list.title`. Lower case, dots as separators.
//  3. Do not assemble sentence fragments (`at('a') + ' ' + at('b')`): word order depends on the language.
//     Store whole sentences with placeholders `{name}` instead: 'Kunde „{name}" löschen?'.
//  4. Plural: variants `key.one` / `key.other` (further categories of the language are possible) and the
//     call `at('key', { n: 3 })`. `{n}` is in the text: one: '{n} Rechnung', other: '{n} Rechnungen'.
//     If a variant is missing, `key.other` is used, then `key`.
//  5. `at()` returns plain text (never markup in the dictionary). It gets into the HTML via the template tag
//     `html` from `ui.js`, which escapes automatically: `html`<h2>${at('clients.list.title')}</h2>``.
//     No additional `esc()` (otherwise escaped twice), do not escape placeholder values with user data
//     beforehand. Links in sentences: text and link text as keys of their own (see `auth.switch.*`).
//  6. Numbers, dates, amounts via `fmtNumber`/`fmtMoney`/`fmtDate` (or the helpers in `ui.js`).
//  7. Server-side error messages (`err.message` of the API) already arrive in the displayed language
//     (`X-UI-Locale`, src/errorMessages.js) – show them as they are.
//
// ── Procedure per view ──────────────────────────────────────────────────────────────────────────
//  a) Create `locales/<view>.js` and enter all visible texts of the view as `de` AND `en`.
//  b) In the view `import { at } from '../i18n/admin.js'` and `import '../i18n/locales/<view>.js'`
//     (the import registers the dictionary), replace literals with `at('<view>.…')`.
//  c) After a language change the view is redrawn – so get texts via `at()` on every rendering,
//     never cache them in constants when the module starts (exception: store keys and
//     resolve them when rendering, see `labelKey` in `NAV`).
//  d) Run `node scripts/i18n-check.mjs`: DE/EN parity, same placeholders, unused keys.
//
// ── Example ─────────────────────────────────────────────────────────────────────────────────────
//   // public/js/i18n/locales/clients.js
//   import { registerMessages } from '../admin.js';
//   registerMessages('clients', {
//     de: { 'list.title': 'Kunden', 'count.one': '{n} Kunde', 'count.other': '{n} Kunden',
//           'confirm.delete': 'Kunde „{name}" wirklich löschen?' },
//     en: { 'list.title': 'Clients', 'count.one': '{n} client', 'count.other': '{n} clients',
//           'confirm.delete': 'Really delete client "{name}"?' },
//   });
//
//   // public/js/views/clients.js
//   import { at } from '../i18n/admin.js';
//   import '../i18n/locales/clients.js';
//   html`<h2>${at('clients.list.title')}</h2> <span>${at('clients.count', { n: rows.length })}</span>`
//
// The module can be imported without a DOM (tests, tool `scripts/i18n-check.mjs`).

export const DEFAULT_LOCALE = 'de';
/** Languages offered in the switch (with their display name in the language itself). */
export const SUPPORTED_LOCALES = ['de', 'en'];
export const LOCALE_NAMES = { de: 'Deutsch', en: 'English' };
/** Right-to-left languages: only `dir` infrastructure, no translation yet. */
export const RTL_LOCALES = ['ar', 'he', 'fa', 'ur'];

/** BCP 47 tags for `Intl` per interface language. */
const INTL_TAG = { de: 'de-DE', en: 'en-GB' };

let current = DEFAULT_LOCALE;
/** @type {Record<string, Record<string, string>>} language → complete key → text */
const messages = { de: {}, en: {} };
const warned = new Set();
const listeners = new Set();

/** Normalise the primary language; anything unknown falls back to German. */
export function normalizeLocale(locale) {
  const primary = String(locale || '').toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LOCALES.includes(primary) || RTL_LOCALES.includes(primary) ? primary : DEFAULT_LOCALE;
}

/** Suggestion from the browser language (only supported languages, otherwise German). */
export function detectBrowserLocale(navLang) {
  const primary = String(navLang ?? (typeof navigator !== 'undefined' ? navigator.language : '') ?? '')
    .toLowerCase()
    .split(/[-_]/)[0];
  return SUPPORTED_LOCALES.includes(primary) ? primary : DEFAULT_LOCALE;
}

export const dirFor = (locale) => (RTL_LOCALES.includes(normalizeLocale(locale)) ? 'rtl' : 'ltr');
export const getAdminLocale = () => current;
export const getAdminDir = () => dirFor(current);

function applyDocument() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.lang = current;
  document.documentElement.dir = dirFor(current);
}

/** Sets the language and `lang`/`dir` on the <html> element (if there is a DOM). */
export function initAdminI18n(locale) {
  current = normalizeLocale(locale);
  applyDocument();
  return current;
}

/** Like `initAdminI18n`, but also notifies subscribers (`onAdminLocaleChange`). */
export function setAdminLocale(locale) {
  const before = current;
  initAdminI18n(locale);
  if (before !== current) for (const fn of listeners) fn(current);
  return current;
}

export function onAdminLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Register the dictionary of a namespace (idempotent; another call overwrites).
 * @param {string} namespace  e.g. `dashboard`
 * @param {Record<string, Record<string, string>>} dicts  `{ de: {…}, en: {…} }`
 */
export function registerMessages(namespace, dicts) {
  for (const [loc, dict] of Object.entries(dicts || {})) {
    const target = (messages[loc] ||= {});
    for (const [key, text] of Object.entries(dict || {})) target[`${namespace}.${key}`] = text;
  }
}

/** Copy of all registered texts (for tools/tests). */
export function getRegisteredMessages() {
  return Object.fromEntries(Object.entries(messages).map(([l, d]) => [l, { ...d }]));
}

const isDev = () =>
  (typeof globalThis.__BELEGBAUM_I18N_DEBUG === 'boolean' && globalThis.__BELEGBAUM_I18N_DEBUG) ||
  (typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname || ''));

function warnOnce(id, text) {
  if (warned.has(id) || !isDev()) return;
  warned.add(id);
  console.warn(`[i18n] ${text}`);
}
/** For tests only: clear the "already warned" marker. */
export function resetI18nWarnings() {
  warned.clear();
}

function lookup(locale, key, n) {
  const dict = messages[locale];
  if (!dict) return undefined;
  if (typeof n === 'number' && Number.isFinite(n)) {
    let cat = 'other';
    try {
      cat = new Intl.PluralRules(INTL_TAG[locale] || locale).select(n);
    } catch (_) { /* unknown locale: other */ }
    for (const k of [`${key}.${cat}`, `${key}.other`]) if (dict[k] != null) return dict[k];
  }
  return dict[key];
}

/**
 * Text for the key: current language → German → the key itself. Placeholders `{name}`;
 * with a numeric `vars.n` the plural variants `key.one`/`key.other` are preferred.
 */
export function at(key, vars) {
  const n = vars ? vars.n : undefined;
  let text = lookup(current, key, n);
  if (text == null && current !== DEFAULT_LOCALE) {
    text = lookup(DEFAULT_LOCALE, key, n);
    if (text != null) warnOnce(`${current}:${key}`, `Übersetzung fehlt (${current}): ${key}`);
  }
  if (text == null) {
    warnOnce(`missing:${key}`, `Schlüssel fehlt: ${key}`);
    text = key;
  }
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] != null ? String(vars[name]) : m));
}

/* ---- Formatting in the user's language ---- */

const tag = () => INTL_TAG[current] || current;

/** Number with a fixed number of decimal places (default 2). */
export function fmtNumber(n, digits = 2) {
  return (Number(n) || 0).toLocaleString(tag(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Amount followed by the currency code, e.g. `1.234,50 EUR` or `1,234.50 EUR`. */
export function fmtMoney(n, currency = 'EUR') {
  return fmtNumber(n, 2) + ' ' + currency;
}

/** Unit price like an amount, but with up to six decimals: `0,125 EUR`. */
export function fmtUnitPrice(n, currency = 'EUR') {
  return `${(Number(n) || 0).toLocaleString(tag(), { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${currency}`;
}

/** Date `YYYY-MM-DD[…]` → local short format (de: `29.09.2026`, en: `29/09/2026`); empty → `–`. */
export function fmtDate(iso) {
  if (!iso) return '–';
  const s = String(iso).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  // Do not convert invalid calendar days (e.g. 31.02.), output them unchanged
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return `${m[3]}.${m[2]}.${m[1]}`;
  }
  return new Intl.DateTimeFormat(tag(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(dt);
}
