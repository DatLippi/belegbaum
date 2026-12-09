#!/usr/bin/env node
// Prüfwerkzeug für die Admin-Übersetzung (P3 „D1"), ohne Abhängigkeiten.
//   node scripts/i18n-check.mjs [--threshold=N]
// - lädt alle Wörterbuchdateien unter public/js/i18n/locales/
// - prüft DE/EN-Parität (Schlüssel in beiden Sprachen, keine leeren Werte, gleiche Platzhalter) → Exit 1
// - meldet ungenutzte Schlüssel (Warnung) und listet Views mit vielen deutschen Literalen (Info):
//   Fortschritt der Extraktion.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIR = path.join(ROOT, 'public', 'js');
const LOCALES_DIR = path.join(JS_DIR, 'i18n', 'locales');
const VIEWS_DIR = path.join(JS_DIR, 'views');

const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/**
 * Parität DE/EN prüfen.
 * @param {Record<string, Record<string, string>>} msgs  `{ de: {schlüssel: text}, en: {…} }`
 * @returns {string[]} Fehlermeldungen (leer = alles in Ordnung)
 */
export function checkParity(msgs) {
  const errors = [];
  const de = msgs.de || {};
  const en = msgs.en || {};
  for (const key of Object.keys(de)) if (!(key in en)) errors.push(`EN fehlt: ${key}`);
  for (const key of Object.keys(en)) if (!(key in de)) errors.push(`DE fehlt: ${key}`);
  for (const [lang, dict] of [['de', de], ['en', en]]) {
    for (const [key, text] of Object.entries(dict)) {
      if (typeof text !== 'string' || text.trim() === '') errors.push(`Leerer Wert (${lang}): ${key}`);
    }
  }
  for (const key of Object.keys(de)) {
    if (!(key in en) || typeof de[key] !== 'string' || typeof en[key] !== 'string') continue;
    const a = placeholders(de[key]).join(',');
    const b = placeholders(en[key]).join(',');
    if (a !== b) errors.push(`Platzhalter verschieden: ${key} (de: {${a}} / en: {${b}})`);
  }
  return errors;
}

/** Schlüssel, die in keinem der Quelltexte als Zeichenkette vorkommen (Pluralvarianten zählen über den Basisschlüssel). */
export function findUnused(keys, sources) {
  const haystack = sources.join('\n');
  const used = (k) => ['\'', '"', '`'].some((q) => haystack.includes(q + k + q));
  return keys.filter((key) => {
    if (used(key)) return false;
    const base = key.replace(/\.(zero|one|two|few|many|other)$/, '');
    return base === key || !used(base);
  });
}

const STRING_RE = /(['"`])((?:(?!\1)[^\\\n]|\\.)*?)\1/g;
const HAS_UMLAUT = /[äöüÄÖÜß]/;
const CAPITALIZED = /^[A-ZÄÖÜ][a-zäöüß]{2,}/;
const HTML_TEXT_RE = />([^<>`]*[A-Za-zÄÖÜäöüß]{3,}[^<>`]*)</g;

/** Heuristik: Anzahl deutsch aussehender Literale (Strings mit Umlaut/Großbuchstabe, HTML-Textknoten). */
export function countGermanLiterals(source) {
  let n = 0;
  for (const line of source.split('\n')) {
    if (/^\s*(import|export .* from)\b/.test(line) || /^\s*\/\//.test(line)) continue;
    for (const m of line.matchAll(STRING_RE)) {
      const s = m[2];
      if (s.includes('/') && !s.includes(' ')) continue; // Pfade/URLs
      if (HAS_UMLAUT.test(s) || (CAPITALIZED.test(s) && /\s|[a-zäöü]{3}/.test(s))) n++;
    }
    for (const m of line.matchAll(HTML_TEXT_RE)) {
      const t = m[1].replace(/\$\{[^}]*\}/g, '').trim();
      if (/[A-Za-zÄÖÜäöüß]{3,}/.test(t)) n++;
    }
  }
  return n;
}

function walk(dir, ext = '.js') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, ext) : p.endsWith(ext) ? [p] : [];
  });
}

async function main() {
  const threshold = Number((process.argv.find((a) => a.startsWith('--threshold=')) || '').split('=')[1]) || 10;
  const admin = await import(pathToFileURL(path.join(JS_DIR, 'i18n', 'admin.js')).href);
  const files = walk(LOCALES_DIR);
  for (const f of files) await import(pathToFileURL(f).href);

  const msgs = admin.getRegisteredMessages();
  const errors = checkParity(msgs);
  const keys = Object.keys(msgs.de || {});

  const sources = walk(JS_DIR)
    .filter((f) => !f.startsWith(LOCALES_DIR))
    .map((f) => fs.readFileSync(f, 'utf8'));
  const unused = findUnused(keys, sources);

  console.log(`Wörterbuchdateien: ${files.length} · Schlüssel (de): ${keys.length} · Schlüssel (en): ${Object.keys(msgs.en || {}).length}`);
  if (errors.length) {
    console.log(`\nFEHLER (${errors.length}):`);
    for (const e of errors) console.log('  ✗ ' + e);
  } else {
    console.log('Parität DE/EN: ok');
  }
  if (unused.length) {
    console.log(`\nWarnung: ${unused.length} ungenutzte Schlüssel:`);
    for (const k of unused) console.log('  - ' + k);
  }

  const rows = walk(VIEWS_DIR)
    .map((f) => ({ file: path.relative(JS_DIR, f), count: countGermanLiterals(fs.readFileSync(f, 'utf8')) }))
    .filter((r) => r.count >= threshold)
    .sort((a, b) => b.count - a.count);
  console.log(`\nExtraktions-Fortschritt (Info): Views mit >= ${threshold} deutschen Literalen (Heuristik)`);
  if (!rows.length) console.log('  keine – alles extrahiert');
  for (const r of rows) console.log(`  ${String(r.count).padStart(4)}  ${r.file}`);

  process.exit(errors.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(2);
  });
}
