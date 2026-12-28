'use strict';

/**
 * The project map floorplan/ is published too. It must not carry any details of the computer on which it was created:
 * no absolute path, no branch or commit, no notes on recent work. After every refresh of the map
 * `node scripts/karte-saeubern.mjs .` cleans that up; this test fails if it was forgotten.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'floorplan');
const LOCAL = /\/home\/|\/Users\/|[A-Z]:\\\\Users/;

/** Reads the map embedded in index.html. */
function embeddedGraph() {
  const line = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8').split('\n').find((l) => l.startsWith('<script>window.FLOORPLAN = '));
  assert.ok(line, 'Kartendaten in index.html nicht gefunden');
  return JSON.parse(line.replace(/^<script>window\.FLOORPLAN = /, '').replace(/;<\/script>$/, ''));
}

/** Checks a map (graph.json or embedded) for local details. */
function assertClean(g, where) {
  assert.equal(g.meta.root, '.', `${where}: meta.root ist ein lokaler Pfad`);
  assert.equal(g.meta.agent, undefined, `${where}: meta.agent gesetzt`);
  for (const r of g.meta.repos || []) {
    assert.deepEqual(Object.keys(r).filter((k) => !['path', 'name', 'remote'].includes(k)), [], `${where}: Repo-Angaben (Branch/Commit) vorhanden`);
  }
  const recent = Array.isArray(g.recent) ? g.recent : (g.recent && g.recent.tasks) || [];
  assert.equal(recent.length, 0, `${where}: Notizen zur letzten Arbeit vorhanden`);
  assert.doesNotMatch(JSON.stringify(g), LOCAL, `${where}: absoluter Pfad in der Karte`);
}

test('floorplan/graph.json trägt keine Angaben des Rechners', () => {
  assertClean(JSON.parse(fs.readFileSync(path.join(DIR, 'graph.json'), 'utf8')), 'graph.json');
});

test('die in floorplan/index.html eingebettete Karte trägt keine Angaben des Rechners', () => {
  assertClean(embeddedGraph(), 'index.html');
});

test('floorplan/recent-work.json ist leer', () => {
  const rw = JSON.parse(fs.readFileSync(path.join(DIR, 'recent-work.json'), 'utf8'));
  assert.deepEqual(rw.tasks || [], []);
});
