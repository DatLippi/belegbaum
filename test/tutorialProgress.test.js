'use strict';

/**
 * Tutorial-Fortschritt (public/js/tutorial/progress.js) und Kapitel (public/js/tutorial/chapters.js).
 * Prüft die Regel erschöpfend auf einem kleinen Modell: jeder Schritt mit jedem Faktwert (null, 0, 1, 2, true, false),
 * jeder manuellen Markierung und jedem Recht (Modul und Stufe). Dazu: jede Datenregel nennt einen Fakt, den der Endpunkt
 * `GET /api/onboard/progress` liefert, und jeder Schritt hat Texte in DE und EN.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const load = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

/** Fakten, die der Endpunkt liefert (src/routes/onboard.js). */
function endpointFacts() {
  const onboard = require('../src/routes/onboard');
  return new Set(['company_profile', 'company_logo', 'lock_date', 'team_members', ...onboard.PROGRESS_COUNTS.map(([k]) => k)]);
}

test.after(() => require('../src/db').pool.end());

test('Schrittzustand: erschöpfend über Fakt, manuelle Markierung und Leserecht', async () => {
  const { stepState, isManual } = await load('public/js/tutorial/progress.js');
  const values = [null, undefined, 0, 1, 2, true, false];
  const steps = [
    { id: 'a', fact: 'x', route: '/' },
    { id: 'b', fact: 'x', min: 2, route: '/' },
    { id: 'c', route: '/' },
    { id: 'd', fact: 'x', module: 'm', route: '/' },
    { id: 'e', module: 'm', route: '/' },
  ];
  let cases = 0;
  for (const step of steps) {
    for (const v of values) {
      for (const manualOn of [false, true]) {
        for (const allowed of [false, true]) {
          cases++;
          const manual = new Set(manualOn ? [step.id] : []);
          const st = stepState(step, { x: v }, manual, () => allowed);
          const label = JSON.stringify({ step, v, manualOn, allowed, st });
          if (step.module && !allowed) {
            assert.equal(st, 'locked', `ohne Leserecht gesperrt: ${label}`);
            continue;
          }
          if (step.fact) {
            // Datenregel: manuelle Haken ändern nichts; null/undefined = gesperrt
            assert.equal(isManual(step), false);
            if (v === null || v === undefined) assert.equal(st, 'locked', label);
            else if (typeof v === 'boolean') assert.equal(st, v ? 'done' : 'open', label);
            else assert.equal(st, v >= (step.min ?? 1) ? 'done' : 'open', label);
            assert.equal(stepState(step, { x: v }, new Set(), () => allowed), st, `manueller Haken wirkungslos: ${label}`);
          } else {
            assert.equal(isManual(step), true);
            assert.equal(st, manualOn ? 'done' : 'open', label);
          }
        }
      }
    }
  }
  assert.equal(cases, steps.length * values.length * 4);
});

test('Schrittzustand: die Stufe des Schritts entscheidet, ohne Angabe genügt Leserecht', async () => {
  const { stepState } = await load('public/js/tutorial/progress.js');
  const ranks = { none: 0, read: 1, write: 2 };
  for (const level of [undefined, 'read', 'write']) {
    for (const [granted, rank] of Object.entries(ranks)) {
      const asked = [];
      const can = (mod, lvl) => {
        asked.push([mod, lvl]);
        return rank >= ranks[lvl];
      };
      const st = stepState({ id: 'a', module: 'm', level, route: '/' }, {}, new Set(['a']), can);
      assert.equal(st, rank >= ranks[level || 'read'] ? 'done' : 'locked', `Stufe ${level}, Recht ${granted}`);
      assert.deepEqual(asked, [['m', level || 'read']]);
    }
  }
});

test('Schrittzustand ohne Rechteangabe: alles lesbar', async () => {
  const { stepState } = await load('public/js/tutorial/progress.js');
  assert.equal(stepState({ id: 'a', fact: 'x', module: 'm', route: '/' }, { x: 1 }, new Set()), 'done');
  assert.equal(stepState({ id: 'a', fact: 'x', module: 'm', route: '/' }, { x: 0 }, new Set()), 'open');
});

test('Kapitel und Gesamt: erledigt ≤ zählbar, gesperrt zählt nicht, nächster Schritt ist der erste offene', async () => {
  const { chapterProgress, overallProgress, stepState } = await load('public/js/tutorial/progress.js');
  const { CHAPTERS } = await load('public/js/tutorial/chapters.js');
  const keys = [...new Set(CHAPTERS.flatMap((c) => c.steps.map((s) => s.fact).filter(Boolean)))];
  // Zufällige, aber feste Fakten-Belegungen (Seed), dazu die Randfälle „alles null“ und „alles erfüllt“
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const samples = [Object.fromEntries(keys.map((k) => [k, null])), Object.fromEntries(keys.map((k) => [k, 5]))];
  for (let i = 0; i < 300; i++) samples.push(Object.fromEntries(keys.map((k) => [k, [null, 0, 1, 2, true, false][Math.floor(rnd() * 6)]])));
  const allIds = CHAPTERS.flatMap((c) => c.steps.map((s) => s.id));
  for (const facts of samples) {
    const manual = new Set(allIds.filter(() => rnd() < 0.3));
    const canRead = (m) => m !== 'audit';
    let done = 0;
    let total = 0;
    for (const ch of CHAPTERS) {
      const p = chapterProgress(ch, facts, manual, canRead);
      assert.ok(p.done <= p.total, 'erledigt ≤ zählbar');
      assert.equal(p.total, ch.steps.filter((s) => stepState(s, facts, manual, canRead) !== 'locked').length);
      assert.equal(p.done, ch.steps.filter((s) => stepState(s, facts, manual, canRead) === 'done').length, 'erledigt genau gezählt');
      assert.equal(p.complete, p.total > 0 && p.done === p.total);
      done += p.done;
      total += p.total;
    }
    const o = overallProgress(CHAPTERS, facts, manual, canRead);
    assert.equal(o.done, done);
    assert.equal(o.total, total);
    assert.equal(o.percent, total ? Math.round((done / total) * 100) : 0, 'Prozent aus erledigt/zählbar');
    const firstOpen = CHAPTERS.flatMap((c) => c.steps.map((s) => ({ c, s }))).find(({ s }) => stepState(s, facts, manual, canRead) === 'open');
    assert.deepEqual(o.next, firstOpen ? { chapter: firstOpen.c.id, step: firstOpen.s.id } : null);
  }
});

test('Kapitel: eindeutige IDs, jede Datenregel nennt einen Fakt des Endpunkts, Route und Ziel vorhanden', async () => {
  const { CHAPTERS } = await load('public/js/tutorial/chapters.js');
  const facts = endpointFacts();
  const ids = CHAPTERS.flatMap((c) => c.steps.map((s) => s.id));
  assert.equal(new Set(ids).size, ids.length, 'Schritt-IDs eindeutig');
  assert.equal(new Set(CHAPTERS.map((c) => c.id)).size, CHAPTERS.length, 'Kapitel-IDs eindeutig');
  assert.ok(CHAPTERS.length >= 8, 'mindestens 8 Kapitel');
  const { MODULE_IDS } = require('../src/permissions');
  const COMPANY_FACTS = ['company_profile', 'company_logo', 'lock_date', 'team_members'];
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/app.css'), 'utf8');
  for (const c of CHAPTERS) {
    assert.ok(css.includes(`[data-bereich="${c.bereich}"]`), `${c.id}: Bereich ${c.bereich} hat eine Farbe`);
    assert.ok(c.steps.length >= 2 && c.steps.length <= 5, `${c.id}: 2–5 Schritte`);
    for (const s of c.steps) {
      if (s.fact) assert.ok(facts.has(s.fact), `${s.id}: Fakt ${s.fact} liefert der Endpunkt nicht`);
      if (s.module) assert.ok(MODULE_IDS.includes(s.module), `${s.id}: Modul ${s.module} gibt es nicht`);
      // Wer nur lesen darf, bekommt keine Aufgabe, die er nicht ausführen kann
      if (s.level) assert.ok(s.module && ['read', 'write'].includes(s.level), `${s.id}: Stufe ${s.level} braucht ein Modul`);
      if (s.fact) assert.equal(s.level, 'write', `${s.id}: wer den Fakt erzeugt, muss schreiben dürfen`);
      if (COMPANY_FACTS.includes(s.fact)) assert.equal(s.module, 'admin', `${s.id}: Firmenangaben ändert die Verwaltung`);
      assert.match(s.route, /^\/[a-z]/, `${s.id}: Route`);
      assert.ok(s.target, `${s.id}: Ziel`);
    }
  }
});

test('Tutorial-Texte: jedes Kapitel und jeder Schritt in DE und EN', async () => {
  const { CHAPTERS } = await load('public/js/tutorial/chapters.js');
  const admin = await load('public/js/i18n/admin.js');
  await load('public/js/i18n/locales/tutorial.js');
  for (const locale of ['de', 'en']) {
    admin.initAdminI18n(locale);
    for (const c of CHAPTERS) {
      for (const part of ['title', 'intro']) {
        const key = `tutorial.ch.${c.id}.${part}`;
        assert.notEqual(admin.at(key), key, `${locale}: ${key}`);
      }
      for (const s of c.steps) {
        for (const part of ['title', 'text', 'show', ...(s.then ? ['then'] : []), ...(s.fallback ? ['missing'] : [])]) {
          const key = `tutorial.step.${s.id}.${part}`;
          assert.notEqual(admin.at(key), key, `${locale}: ${key}`);
        }
      }
    }
  }
});

test('Seit dem letzten Besuch erledigt: nur neu Hinzugekommenes, nie beim ersten Besuch, Reihenfolge wie jetzt', async () => {
  const { freshlyDone, doneIds } = await load('public/js/tutorial/progress.js');
  const ids = ['a', 'b', 'c', 'd'];
  // Alle Teilmengen als früherer und jetziger Stand
  const subsets = [];
  for (let m = 0; m < 1 << ids.length; m++) subsets.push(ids.filter((_, i) => m & (1 << i)));
  for (const now of subsets) {
    assert.deepEqual(freshlyDone(null, now), [], 'erster Besuch feiert nichts');
    for (const prev of subsets) {
      const got = freshlyDone(prev, now);
      assert.deepEqual(got, now.filter((x) => !prev.includes(x)));
      assert.ok(got.every((x) => now.includes(x) && !prev.includes(x)));
    }
  }
  const chapters = [{ steps: [{ id: 'p', fact: 'x' }, { id: 'q', fact: 'y', module: 'm' }, { id: 'r' }] }];
  assert.deepEqual(doneIds(chapters, { x: 1, y: 3 }, new Set(['r']), () => true), ['p', 'q', 'r']);
  assert.deepEqual(doneIds(chapters, { x: 0, y: 3 }, new Set(), (mod) => mod !== 'm'), [], 'gesperrt zählt nicht als erledigt');
});

test('Als Nächstes: im bevorzugten Kapitel weiter, sonst erster offener Schritt; Zählung bleibt gleich', async () => {
  const { overallProgress } = await load('public/js/tutorial/progress.js');
  const chapters = [
    { id: 'k1', bereich: 'x', steps: [{ id: 'a', fact: 'a', route: '/' }, { id: 'b', fact: 'b', route: '/' }] },
    { id: 'k2', bereich: 'x', steps: [{ id: 'c', fact: 'c', route: '/' }, { id: 'd', fact: 'd', route: '/' }] },
    { id: 'k3', bereich: 'x', steps: [{ id: 'e', fact: 'e', route: '/' }] },
  ];
  const ids = ['a', 'b', 'c', 'd', 'e'];
  // Nichts zählbar (alles gesperrt): 0 %, kein nächster Schritt
  const none = overallProgress(chapters, Object.fromEntries(ids.map((id) => [id, null])), new Set(), undefined, 'k2');
  assert.deepEqual([none.done, none.total, none.percent, none.next], [0, 0, 0, null]);
  for (let m = 0; m < 1 << ids.length; m++) {
    const facts = Object.fromEntries(ids.map((id, i) => [id, (m >> i) & 1 ? 1 : 0]));
    const doneCount = ids.filter((id) => facts[id]).length;
    const firstOpen = chapters.flatMap((c) => c.steps.map((s) => ({ chapter: c.id, step: s.id }))).find((x) => !facts[x.step]) || null;
    const plain = { next: firstOpen };
    for (const prefer of [null, 'k1', 'k2', 'k3', 'gibtsnicht']) {
      const got = overallProgress(chapters, facts, new Set(), undefined, prefer);
      assert.equal(got.done, doneCount);
      assert.equal(got.total, ids.length);
      assert.equal(got.percent, Math.round((doneCount / ids.length) * 100));
      const pc = chapters.find((c) => c.id === prefer);
      const openInPrefer = pc ? pc.steps.find((s) => !facts[s.id]) : null;
      if (openInPrefer) assert.deepEqual(got.next, { chapter: prefer, step: openInPrefer.id });
      else assert.deepEqual(got.next, plain.next, 'ohne offenen Schritt im bevorzugten Kapitel gilt die Kapitelreihenfolge');
    }
  }
});

test('Startkapitel: Adresse vor Führung vor frisch Erledigtem vor zuletzt benutzt; Unbekanntes zählt nie', async () => {
  const { startChapter } = await load('public/js/tutorial/progress.js');
  const chapters = [
    { id: 'k1', bereich: 'x', steps: [{ id: 'a', route: '/' }] },
    { id: 'k2', bereich: 'x', steps: [{ id: 'b', route: '/' }, { id: 'c', route: '/' }] },
    { id: 'k3', bereich: 'x', steps: [{ id: 'd', route: '/' }] },
  ];
  const ids = [null, 'k1', 'k2', 'k3', 'xx'];
  const freshSets = [new Set(), new Set(['c']), new Set(['d', 'a']), new Set(['zz'])];
  const known = (id) => (id && chapters.some((c) => c.id === id) ? id : null);
  for (const query of ids) for (const guide of ids) for (const last of ids) for (const fresh of freshSets) {
    const got = startChapter(chapters, { query, guide, fresh, last });
    const freshCh = chapters.find((c) => c.steps.some((s) => fresh.has(s.id)))?.id || null;
    const prefer = known(guide) || freshCh || known(last);
    assert.equal(got.prefer, prefer);
    assert.equal(got.current, known(query) || prefer);
    for (const v of [got.current, got.prefer]) assert.ok(v === null || chapters.some((c) => c.id === v), 'nur bekannte Kapitel');
  }
});

test('Fakten und Rechte: jede Zählung hat einen eigenen Schlüssel und prüft dasselbe Modul wie ihre Tutorial-Schritte', async () => {
  const onboard = require('../src/routes/onboard');
  const { PROGRESS_COUNTS } = onboard;
  const { CHAPTERS } = await load('public/js/tutorial/chapters.js');
  const keys = PROGRESS_COUNTS.map(([k]) => k);
  assert.equal(new Set(keys).size, keys.length, 'Schlüssel eindeutig');
  const moduleOf = new Map(PROGRESS_COUNTS.map(([k, mod]) => [k, mod]));
  const steps = CHAPTERS.flatMap((c) => c.steps).filter((s) => moduleOf.has(s.fact));
  assert.ok(steps.length >= 15, 'die Zählungen werden im Tutorial benutzt');
  for (const s of steps) assert.equal(moduleOf.get(s.fact), s.module, `${s.id}: Fakt ${s.fact} gehört zu Modul ${s.module}`);
});

