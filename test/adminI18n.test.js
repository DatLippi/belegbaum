'use strict';

/**
 * Unit: Admin-Übersetzung (public/js/i18n/admin.js) und Prüfwerkzeug (scripts/i18n-check.mjs).
 * Beide sind ES-Module ohne DOM-Abhängigkeit und werden per dynamischem import() geladen.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

test('at(): Platzhalter, Fallback auf Deutsch, dann Schlüssel', async () => {
  const i = await load('public/js/i18n/admin.js');
  i.registerMessages('t1', {
    de: { hallo: 'Hallo {name}!', nur_de: 'Nur deutsch', zwei: '{a} und {b}' },
    en: { hallo: 'Hello {name}!' },
  });
  i.initAdminI18n('de');
  assert.equal(i.at('t1.hallo', { name: 'Welt' }), 'Hallo Welt!');
  i.initAdminI18n('en');
  assert.equal(i.at('t1.hallo', { name: 'World' }), 'Hello World!');
  assert.equal(i.at('t1.nur_de'), 'Nur deutsch', 'Fallback auf Deutsch');
  assert.equal(i.at('t1.gibt_es_nicht'), 't1.gibt_es_nicht', 'Fallback auf den Schlüssel');
  assert.equal(i.at('t1.zwei', { a: 1 }), '1 und {b}', 'unbekannte Platzhalter bleiben stehen');
  i.initAdminI18n('de');
});

test('at(): Pluralvarianten one/other mit {n}', async () => {
  const i = await load('public/js/i18n/admin.js');
  i.registerMessages('t2', {
    de: { 'count.one': '{n} Rechnung', 'count.other': '{n} Rechnungen' },
    en: { 'count.one': '{n} invoice', 'count.other': '{n} invoices' },
  });
  i.initAdminI18n('de');
  assert.equal(i.at('t2.count', { n: 1 }), '1 Rechnung');
  assert.equal(i.at('t2.count', { n: 0 }), '0 Rechnungen');
  i.initAdminI18n('en');
  assert.equal(i.at('t2.count', { n: 5 }), '5 invoices');
  assert.equal(i.at('t2.count', { n: 1 }), '1 invoice');
  i.initAdminI18n('de');
});

test('Sprache: Normalisierung, Browservorschlag, dir für RTL', async () => {
  const i = await load('public/js/i18n/admin.js');
  assert.equal(i.normalizeLocale('en-US'), 'en');
  assert.equal(i.normalizeLocale('fr'), 'de');
  assert.equal(i.normalizeLocale(undefined), 'de');
  assert.equal(i.detectBrowserLocale('en-GB'), 'en');
  assert.equal(i.detectBrowserLocale('ar-EG'), 'de', 'RTL nicht vorgeschlagen (ohne Übersetzung)');
  assert.equal(i.detectBrowserLocale('xx'), 'de');
  assert.equal(i.dirFor('de'), 'ltr');
  assert.equal(i.dirFor('en'), 'ltr');
  for (const l of i.RTL_LOCALES) assert.equal(i.dirFor(l), 'rtl', l);
  assert.equal(i.initAdminI18n('ar'), 'ar');
  assert.equal(i.getAdminDir(), 'rtl');
  assert.deepEqual(i.SUPPORTED_LOCALES, ['de', 'en'], 'Umschalter zeigt nur DE/EN');
  i.initAdminI18n('de');
  assert.equal(i.getAdminDir(), 'ltr');
});

test('setAdminLocale(): benachrichtigt nur bei echter Änderung', async () => {
  const i = await load('public/js/i18n/admin.js');
  i.initAdminI18n('de');
  const seen = [];
  const off = i.onAdminLocaleChange((l) => seen.push(l));
  i.setAdminLocale('en');
  i.setAdminLocale('en');
  i.setAdminLocale('de');
  off();
  assert.deepEqual(seen, ['en', 'de']);
});

test('Formatierung: Deutsch unverändert, Englisch lokalisiert', async () => {
  const i = await load('public/js/i18n/admin.js');
  i.initAdminI18n('de');
  assert.equal(i.fmtMoney(1234.5), '1.234,50 EUR');
  assert.equal(i.fmtNumber(1234.567, 1), '1.234,6');
  assert.equal(i.fmtDate('2026-09-29T10:00:00Z'), '29.09.2026');
  assert.equal(i.fmtDate(''), '–');
  assert.equal(i.fmtDate('2026-02-31'), '31.02.2026', 'ungültige Tage bleiben unverändert');
  assert.equal(i.fmtDate('kein-datum'), 'kein-datum');
  i.initAdminI18n('en');
  assert.equal(i.fmtMoney(1234.5, 'USD'), '1,234.50 USD');
  assert.equal(i.fmtDate('2026-09-29'), '29/09/2026');
  i.initAdminI18n('de');
});

test('fehlender Schlüssel warnt einmalig (nur in Entwicklung)', async () => {
  const i = await load('public/js/i18n/admin.js');
  i.resetI18nWarnings();
  const calls = [];
  const orig = console.warn;
  console.warn = (...a) => calls.push(a.join(' '));
  try {
    globalThis.__BELEGBAUM_I18N_DEBUG = false;
    i.at('warn.aus');
    assert.equal(calls.length, 0);
    globalThis.__BELEGBAUM_I18N_DEBUG = true;
    i.at('warn.fehlt');
    i.at('warn.fehlt');
    assert.equal(calls.length, 1);
  } finally {
    console.warn = orig;
    delete globalThis.__BELEGBAUM_I18N_DEBUG;
  }
});

test('Prüfwerkzeug: Parität, leere Werte, Platzhalter', async () => {
  const { checkParity } = await load('scripts/i18n-check.mjs');
  assert.deepEqual(checkParity({ de: { a: 'x {n}' }, en: { a: 'y {n}' } }), []);
  const errs = checkParity({
    de: { nur_de: 'a', leer: 'b', ph: 'Hallo {name}', ok: 'ok' },
    en: { nur_en: 'a', leer: '  ', ph: 'Hello {user}', ok: 'ok' },
  });
  assert.ok(errs.some((e) => e === 'EN fehlt: nur_de'));
  assert.ok(errs.some((e) => e === 'DE fehlt: nur_en'));
  assert.ok(errs.some((e) => e.startsWith('Leerer Wert (en): leer')));
  assert.ok(errs.some((e) => e.startsWith('Platzhalter verschieden: ph')));
  assert.equal(errs.length, 4);
});

test('Prüfwerkzeug: ungenutzte Schlüssel und Literal-Heuristik', async () => {
  const { findUnused, countGermanLiterals } = await load('scripts/i18n-check.mjs');
  const src = ["at('x.benutzt')", "labelKey: 'x.dyn'", "at('x.zahl', { n })"];
  assert.deepEqual(findUnused(['x.benutzt', 'x.dyn', 'x.zahl.one', 'x.zahl.other', 'x.frei'], src), ['x.frei']);
  const code = `import { a } from './a.js';\nconst t = 'Speichern';\nconst u = "Größe";\nconst k = 'id';\nh = \`<h2>Kunden</h2>\`;`;
  assert.equal(countGermanLiterals(code), 3);
});

test('Wörterbücher im Repository sind konsistent (DE/EN-Parität)', async () => {
  const admin = await load('public/js/i18n/admin.js');
  const { checkParity } = await load('scripts/i18n-check.mjs');
  await load('public/js/i18n/locales/app.js');
  await load('public/js/i18n/locales/auth.js');
  // Testnamespaces (t1, t2 …) aus den Tests oben ausblenden
  const all = admin.getRegisteredMessages();
  const real = (dict) => Object.fromEntries(Object.entries(dict).filter(([k]) => /^(app|auth)\./.test(k)));
  assert.deepEqual(checkParity({ de: real(all.de), en: real(all.en) }), []);
});

test('Jeder Schlüssel, den die Oberfläche mit at() nutzt, steht auf Deutsch und Englisch im Wörterbuch', async () => {
  const fs = require('node:fs');
  const admin = await load('public/js/i18n/admin.js');
  const localeDir = path.join(ROOT, 'public/js/i18n/locales');
  for (const f of fs.readdirSync(localeDir)) await load(path.join('public/js/i18n/locales', f));
  const all = admin.getRegisteredMessages();
  const has = (lang, k) => all[lang][k] != null || all[lang][`${k}.one`] != null || all[lang][`${k}.other`] != null;
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'i18n') walk(p); } else if (p.endsWith('.js')) files.push(p);
    }
  };
  walk(path.join(ROOT, 'public/js'));
  const missing = [];
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bat\('([a-z_][\w.]*)'/g)) {
      if (!has('de', m[1]) || !has('en', m[1])) missing.push(`${path.relative(ROOT, f)}: ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});
