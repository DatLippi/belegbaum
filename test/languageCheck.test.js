'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const load = (file = 'index.mjs') => import(pathToFileURL(path.join(root, 'scripts/language-check', file)).href);

test('language check: finds German in comments, identifiers, strings, output and log entries', async () => {
  const { inJavaScript } = await load();
  const source = [
    '// Der Beleg ist gesperrt',
    'const rechnung = 1;',
    "const a = 'nicht gefunden';",
    "throw new Error('Kunde fehlt');",
    "console.log('Fehler beim Start');",
    "log(1, null, 'x', 1, 'y', `Rechnung ${a} gelöscht`);",
  ].join('\n');
  assert.deepEqual(
    inJavaScript(source).map((f) => [f.line, f.kind]),
    [[1, 'comment'], [2, 'identifier'], [3, 'string'], [4, 'output'], [5, 'output'], [6, 'log entry'], [6, 'log entry']]
  );
});

test('language check: English, technical terms and quoted values are fine', async () => {
  const { inJavaScript, germanWords } = await load();
  assert.deepEqual(germanWords('Export for DATEV and XRechnung according to GoBD, § 14 UStG'), []);
  assert.deepEqual(inJavaScript('// The label "Offene Rechnungen" and the value `gelöscht` stay\nconst invoice = 1;'), []);
});

test('language check: in tests only titles and messages count, not the data', async () => {
  const { inFile } = await load();
  const source = "test('Rechnung anlegen', () => { save({ name: 'Müller und Söhne' }); assert.equal(a, 'Kunde', 'nicht gleich'); });";
  assert.deepEqual(inFile('test/x.test.js', source).map((f) => f.text), ['Rechnung anlegen', 'nicht gleich']);
});

test('language check: test data in comparisons and regular expressions is not a message', async () => {
  const { inFile } = await load();
  const source = "assert.ok(name === 'Kunde'); assert.ok(/^R/.test('Rechnung 1')); assert.ok(a, 'nicht da'); assert.doesNotThrow(f, 'kein Fehler');";
  assert.deepEqual(inFile('test/x.test.js', source).map((f) => f.text), ['nicht da', 'kein Fehler']);
});

test('language check: error helpers count as output, escape sequences do not hide a word', async () => {
  const { inJavaScript } = await load();
  const source = "throw httpError(400, 'Rechnung fehlt');\nlogger.error('Fehler');\nconst a = '\\nFehler', b = 'gel\\u00f6scht';";
  assert.deepEqual(inJavaScript(source).map((f) => [f.line, f.kind]), [[1, 'output'], [2, 'output'], [3, 'string'], [3, 'string']]);
});

test('language check: finds files with an umlaut in their name', async (t) => {
  const { repositoryFiles } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-language-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'pr\u00fcfung.js'), '');
  assert.deepEqual(repositoryFiles(dir), ['pr\u00fcfung.js']);
});

test('language check: file names and other files', async () => {
  const { inFile } = await load();
  assert.deepEqual(inFile('scripts/konto-anlegen.sh', 'echo "Es ist nichts passiert"\n').map((f) => f.kind), ['name', 'text']);
  assert.deepEqual(inFile('README.md', 'See [the guide](docs/datenbank.md) and `npm run db:pruefen`.'), []);
});

test('language check: an exception covers its files, kinds and words; an unused one is reported', async () => {
  const { check } = await load();
  const read = () => "const a = 'nicht der Kunde';\n// der Kunde";
  const run = (list) => check(['src/a.js'], read, list);
  assert.equal(run([]).open.length, 2);
  assert.deepEqual(run([{ files: ['src/**'], reason: 'x' }]), { open: [], unused: [] });
  assert.deepEqual(run([{ files: ['src/*.js'], kinds: ['string'], reason: 'x' }]).open.map((f) => f.kind), ['comment']);
  assert.deepEqual(run([{ files: ['src/a.js'], words: ['der', 'kunde'], reason: 'x' }]).open.map((f) => f.words), [['nicht']]);
  const other = { files: ['public/**'], reason: 'x' };
  assert.deepEqual(run([other]).unused, [other]);
});

test('language check: every exception has a reason, and the repository has no other German', async (t) => {
  const { check, repositoryFiles } = await load();
  const { exceptions } = await load('exceptions.mjs');
  for (const e of exceptions) assert.ok(e.reason && e.reason.length > 10, `reason for ${e.files.join(', ')}`);
  // The list of files comes from Git; a downloaded archive has none
  if (!fs.existsSync(path.join(root, '.git'))) return t.skip('not a Git checkout');
  const { open, unused } = check(repositoryFiles(root), (f) => fs.readFileSync(path.join(root, f), 'utf8'));
  assert.deepEqual(open.map((f) => `${f.file}:${f.line} ${f.words.join(', ')}`), []);
  assert.deepEqual(unused, []);
});
