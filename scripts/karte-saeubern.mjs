// Entfernt lokale Angaben (Pfade, Remote, Branch, Commit, letzte Arbeiten) aus der Projektkarte floorplan/.
// Nach jeder Auffrischung der Karte laufen lassen; test/floorplanPrivacy.test.js prüft das Ergebnis.
// Aufruf: node scripts/karte-saeubern.mjs . [<öffentliche-remote-url>]
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
const remote = process.argv[3] || '';
const dir = path.join(root, 'floorplan');

function clean(g) {
  const day = (s) => (s ? String(s).slice(0, 10) : s);
  g.meta.generatedAt = day(g.meta.generatedAt);
  g.meta.scanAt = day(g.meta.scanAt);
  g.meta.root = '.';
  delete g.meta.agent;
  g.meta.repos = (g.meta.repos || []).map((r) => ({ path: r.path, name: r.name, ...(remote ? { remote } : {}) }));
  g.recent = Array.isArray(g.recent) ? [] : { tasks: [] };
  if (g.health) {
    g.health.issues = [];
    if (g.health.summary && typeof g.health.summary === 'object') {
      for (const k of Object.keys(g.health.summary)) if (typeof g.health.summary[k] === 'number') g.health.summary[k] = 0;
    }
  }
  return g;
}

const gPath = path.join(dir, 'graph.json');
const g = clean(JSON.parse(fs.readFileSync(gPath, 'utf8')));
fs.writeFileSync(gPath, JSON.stringify(g));

const hPath = path.join(dir, 'index.html');
const lines = fs.readFileSync(hPath, 'utf8').split('\n');
const i = lines.findIndex((l) => l.startsWith('<script>window.FLOORPLAN = '));
if (i < 0) throw new Error('Kartendaten in index.html nicht gefunden');
const m = lines[i].match(/^<script>window\.FLOORPLAN = (.*);<\/script>$/s);
if (!m) throw new Error('Unerwartetes Format der Kartendaten');
const emb = clean(JSON.parse(m[1]));
lines[i] = '<script>window.FLOORPLAN = ' + JSON.stringify(emb).replace(/</g, '\\u003c') + ';</script>';
fs.writeFileSync(hPath, lines.join('\n'));

fs.writeFileSync(path.join(dir, 'recent-work.json'), JSON.stringify({ tasks: [] }, null, 2) + '\n');
fs.writeFileSync(path.join(dir, '.gitignore'), '# Die Karte wird mit committet; nur die Zwischenablage bleibt draußen.\n.cache/\n');
console.log('Karte gesäubert:', dir);
