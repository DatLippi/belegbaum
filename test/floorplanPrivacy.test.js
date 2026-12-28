'use strict';

/**
 * The project map floorplan/ is published too. It must not carry any details of the computer on which it was created:
 * no absolute path, no branch or commit, no notes on recent work. After every refresh of the map
 * `node scripts/clean-map.mjs .` cleans that up; this test fails if it was forgotten.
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
  assert.ok(line, 'map data not found in index.html');
  return JSON.parse(line.replace(/^<script>window\.FLOORPLAN = /, '').replace(/;<\/script>$/, ''));
}

/** Checks a map (graph.json or embedded) for local details. */
function assertClean(g, where) {
  assert.equal(g.meta.root, '.', `${where}: meta.root is a local path`);
  assert.equal(g.meta.agent, undefined, `${where}: meta.agent is set`);
  for (const r of g.meta.repos || []) {
    assert.deepEqual(Object.keys(r).filter((k) => !['path', 'name', 'remote'].includes(k)), [], `${where}: repo details (branch/commit) are present`);
  }
  const recent = Array.isArray(g.recent) ? g.recent : (g.recent && g.recent.tasks) || [];
  assert.equal(recent.length, 0, `${where}: notes on the latest work are present`);
  assert.doesNotMatch(JSON.stringify(g), LOCAL, `${where}: absolute path in the map`);
}

test('floorplan/graph.json carries no details of the computer', () => {
  assertClean(JSON.parse(fs.readFileSync(path.join(DIR, 'graph.json'), 'utf8')), 'graph.json');
});

test('the map embedded in floorplan/index.html carries no details of the computer', () => {
  assertClean(embeddedGraph(), 'index.html');
});

test('floorplan/recent-work.json is empty', () => {
  const rw = JSON.parse(fs.readFileSync(path.join(DIR, 'recent-work.json'), 'utf8'));
  assert.deepEqual(rw.tasks || [], []);
});
