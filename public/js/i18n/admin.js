// Admin-Übersetzung (P3 „D1"): Infrastruktur für die mehrsprachige Verwaltungsoberfläche.
//
// Abgrenzung: `public/js/i18n.js` bleibt das Wörterbuch der KUNDEN-Oberflächen (Portal, öffentliche
// Beleglinks; Sprache aus `companies.locale`). Dieses Modul gehört der ADMIN-Oberfläche; die Sprache
// ist eine Eigenschaft des Benutzers (`users.locale`, `GET /api/auth/me`, `PUT /api/settings/profile`).
// Unterstützt sind Deutsch (Standard) und Englisch. RTL-Sprachen (ar, he, fa, ur) sind nur als
// Infrastruktur vorbereitet (`lang`/`dir` am <html>-Element, logische CSS-Eigenschaften) und werden im
// Umschalter nicht angeboten.
//
// ── Konventionen für die Extraktions-Scheiben ───────────────────────────────────────────────────
//  1. Jede View bekommt ihr EIGENES Wörterbuch: `public/js/i18n/locales/<view>.js`. Namespace =
//     Dateiname der View (`views/clients.js` → `clients`; die App-Shell heißt `app`). So schreiben
//     parallel arbeitende Agenten nie in dieselbe Datei. Gemeinsame Texte (Speichern, Abbrechen …)
//     gehören in `locales/common.js` (Namespace `common`) – nur ergänzen, nichts umbenennen.
//  2. Schlüssel heißen `bereich.element` (z. B. `list.title`, `form.name`, `toast.saved`);
//     vollständig also `clients.list.title`. Kleinschreibung, Punkte als Trenner.
//  3. Keine Satzbausteine zusammensetzen (`at('a') + ' ' + at('b')`): Wortstellung ist sprachabhängig.
//     Stattdessen ganze Sätze mit Platzhaltern `{name}` ablegen: 'Kunde „{name}" löschen?'.
//  4. Plural: Varianten `key.one` / `key.other` (weitere Kategorien der Sprache sind möglich) und der
//     Aufruf `at('key', { n: 3 })`. `{n}` steht im Text: one: '{n} Rechnung', other: '{n} Rechnungen'.
//     Fehlt eine Variante, wird `key.other`, dann `key` verwendet.
//  5. `at()` liefert reinen Text (nie Markup im Wörterbuch). Ins HTML kommt er über das Template-Tag
//     `html` aus `ui.js`, das automatisch maskiert: `html`<h2>${at('clients.list.title')}</h2>``.
//     Kein zusätzliches `esc()` (sonst doppelt maskiert), Platzhalterwerte mit Nutzerdaten nicht
//     vorab maskieren. Links in Sätzen: Text und Linktext als eigene Schlüssel (siehe `auth.switch.*`).
//  6. Zahlen, Daten, Beträge über `fmtNumber`/`fmtMoney`/`fmtDate` (bzw. die Helfer in `ui.js`).
//  7. Serverseitige Fehlermeldungen (`err.message` der API) bleiben vorerst deutsch.
//
// ── Vorgehen je View ────────────────────────────────────────────────────────────────────────────
//  a) `locales/<view>.js` anlegen und alle sichtbaren Texte der View als `de` UND `en` eintragen.
//  b) In der View `import { at } from '../i18n/admin.js'` und `import '../i18n/locales/<view>.js'`
//     (der Import registriert das Wörterbuch), Literale durch `at('<view>.…')` ersetzen.
//  c) Nach einem Sprachwechsel wird die Ansicht neu gezeichnet – Texte deshalb bei jedem Rendern
//     über `at()` holen, nie beim Modulstart in Konstanten cachen (Ausnahme: Schlüssel speichern
//     und beim Rendern auflösen, siehe `labelKey` in `NAV`).
//  d) `node scripts/i18n-check.mjs` ausführen: DE/EN-Parität, gleiche Platzhalter, ungenutzte Schlüssel.
//
// ── Beispiel ────────────────────────────────────────────────────────────────────────────────────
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
// Das Modul ist ohne DOM importierbar (Tests, Werkzeug `scripts/i18n-check.mjs`).

export const DEFAULT_LOCALE = 'de';
/** Sprachen, die im Umschalter angeboten werden (mit Anzeigename in der eigenen Sprache). */
export const SUPPORTED_LOCALES = ['de', 'en'];
export const LOCALE_NAMES = { de: 'Deutsch', en: 'English' };
/** Rechts-nach-links-Sprachen: nur `dir`-Infrastruktur, noch ohne Übersetzung. */
export const RTL_LOCALES = ['ar', 'he', 'fa', 'ur'];

/** BCP-47-Tags für `Intl` je Oberflächensprache. */
const INTL_TAG = { de: 'de-DE', en: 'en-GB' };

let current = DEFAULT_LOCALE;
/** @type {Record<string, Record<string, string>>} Sprache → vollständiger Schlüssel → Text */
const messages = { de: {}, en: {} };
const warned = new Set();
const listeners = new Set();

/** Primärsprache normalisieren; Unbekanntes fällt auf Deutsch zurück. */
export function normalizeLocale(locale) {
  const primary = String(locale || '').toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LOCALES.includes(primary) || RTL_LOCALES.includes(primary) ? primary : DEFAULT_LOCALE;
}

/** Vorschlag aus der Browsersprache (nur unterstützte Sprachen, sonst Deutsch). */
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

/** Setzt die Sprache und `lang`/`dir` am <html>-Element (falls ein DOM vorhanden ist). */
export function initAdminI18n(locale) {
  current = normalizeLocale(locale);
  applyDocument();
  return current;
}

/** Wie `initAdminI18n`, benachrichtigt zusätzlich Abonnenten (`onAdminLocaleChange`). */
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
 * Wörterbuch eines Namespace registrieren (idempotent; ein erneuter Aufruf überschreibt).
 * @param {string} namespace  z. B. `dashboard`
 * @param {Record<string, Record<string, string>>} dicts  `{ de: {…}, en: {…} }`
 */
export function registerMessages(namespace, dicts) {
  for (const [loc, dict] of Object.entries(dicts || {})) {
    const target = (messages[loc] ||= {});
    for (const [key, text] of Object.entries(dict || {})) target[`${namespace}.${key}`] = text;
  }
}

/** Kopie aller registrierten Texte (für Werkzeuge/Tests). */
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
/** Nur für Tests: „bereits gewarnt"-Merker leeren. */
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
    } catch (_) { /* unbekannte Locale: other */ }
    for (const k of [`${key}.${cat}`, `${key}.other`]) if (dict[k] != null) return dict[k];
  }
  return dict[key];
}

/**
 * Text zum Schlüssel: aktuelle Sprache → Deutsch → Schlüssel selbst. Platzhalter `{name}`;
 * bei numerischem `vars.n` werden Pluralvarianten `key.one`/`key.other` bevorzugt.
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

/* ---- Formatierung mit der Benutzersprache ---- */

const tag = () => INTL_TAG[current] || current;

/** Zahl mit fester Nachkommastellenzahl (Standard 2). */
export function fmtNumber(n, digits = 2) {
  return (Number(n) || 0).toLocaleString(tag(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Betrag mit nachgestelltem Währungskürzel, z. B. `1.234,50 EUR` bzw. `1,234.50 EUR`. */
export function fmtMoney(n, currency = 'EUR') {
  return fmtNumber(n, 2) + ' ' + currency;
}

/** Datum `YYYY-MM-DD[…]` → lokales Kurzformat (de: `29.09.2026`, en: `29/09/2026`); leer → `–`. */
export function fmtDate(iso) {
  if (!iso) return '–';
  const s = String(iso).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  // Ungültige Kalendertage (z. B. 31.02.) nicht umrechnen, sondern unverändert ausgeben
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return `${m[3]}.${m[2]}.${m[1]}`;
  }
  return new Intl.DateTimeFormat(tag(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(dt);
}
