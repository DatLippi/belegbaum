'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const load = (file = 'core.mjs') => import(pathToFileURL(path.join(root, 'scripts/security-review', file)).href);
const unit = (file, ranges = [[10, 20]], text = 'x') => ({ file, text, diff: '', ranges });
const later = () => Date.now() + 60_000;

test('security review: only free models are accepted', async () => {
  const { modelsFrom, DEFAULT_MODELS } = await load();
  assert.deepEqual(modelsFrom(''), DEFAULT_MODELS);
  assert.deepEqual(modelsFrom('a/b:free, c/d:free'), ['a/b:free', 'c/d:free']);
  assert.throws(() => modelsFrom('a/b:free,c/d'), /Only free models.*c\/d/);
});

test('security review: the rules come from AGENTS.md', async () => {
  const { projectRules } = await load();
  const rules = projectRules(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'));
  for (const word of ['assertOwned', 'assertPeriodOpen', 'assertCan', 'netGuard', 'audit_chain']) assert.match(rules, new RegExp(word));
  assert.doesNotMatch(rules, /## Tests/);
  assert.throws(() => projectRules('# Empty'), /not found/);
});

test('security review: selects code, leaves out texts, vendor files and data', async () => {
  const { isReviewed } = await load();
  for (const f of ['src/auth.js', 'public/js/ui.js', 'deploy/belegbaum-host', '.github/workflows/ci.yml', 'Dockerfile']) assert.equal(isReviewed(f), true, f);
  for (const f of ['README.md', 'docs/api.md', 'public/vendor/driver.js', 'src/locales/errors.de.js', 'package-lock.json', 'test/auth.test.js', 'public/js/i18n/locales/common.js']) assert.equal(isReviewed(f), false, f);
});

test('security review: large changes are split, the rest is named', async () => {
  const { batches } = await load();
  const units = ['scripts/z.js', 'src/a.js', 'src/b.js', 'public/js/c.js'].map((f) => unit(f, [[1, 1]], 'x'.repeat(500)));
  const r = batches(units, { limit: 1500, max: 1 });
  assert.deepEqual(r.batches.map((b) => b.map((u) => u.file)), [['src/a.js', 'src/b.js']]);
  assert.deepEqual(r.skipped, ['public/js/c.js', 'scripts/z.js']);
});

test('security review: reads the answer of a model', async () => {
  const { parseFindings } = await load();
  assert.deepEqual(parseFindings('[]'), []);
  const [f] = parseFindings('```json\n[{"file":"src/a.js","line":"12","severity":"critical","title":"T","why":"W"}]\n```');
  assert.deepEqual(f, { file: 'src/a.js', line: 12, severity: 'medium', title: 'T', why: 'W' });
  assert.throws(() => parseFindings('Everything looks fine.'), /no JSON array/);
  assert.throws(() => parseFindings('[1]'), /unexpected format/);
});

test('security review: findings outside the change are counted, not published', async () => {
  const { splitFindings, report } = await load();
  const units = [unit('src/a.js'), unit('src/b.js')];
  const f = (file, line, title) => ({ file, line, title, severity: 'high', why: 'because' });
  const split = splitFindings([f('src/a.js', 12, 'new hole'), f('src/a.js', 300, 'old hole'), f('src/other.js', 12, 'invented')], units);
  assert.deepEqual(split.inChange.map((x) => x.title), ['new hole']);
  assert.equal(split.elsewhere, 2);
  const text = report({ results: [{ units, models: ['x/m:free'], inChange: split.inChange.map((x) => ({ ...x, model: 'x/m:free' })), elsewhere: split.elsewhere, errors: [] }], skipped: [] }, { head: 'abcdef123' });
  assert.match(text, /1 finding\(s\)/);
  assert.match(text, /2 more hint\(s\)/);
  assert.doesNotMatch(text, /old hole|invented/);
});

test('security review: text of a model cannot mention, link or add markup', async () => {
  const { plain } = await load();
  const text = plain('@someone see https://evil.example ![x](y) <img src=x>\n# Title www.evil.example');
  assert.doesNotMatch(text, /@someone|:\/\/|(?<!\\)[<[](?!!--)|www\.|\n/);
});

test('security review: all models are asked; one that stays busy does not hide the others', async () => {
  const { reviewBatch, report } = await load();
  const calls = [];
  const call = async (model) => {
    calls.push(model);
    if (model === 'x/a:free') throw Object.assign(new Error('busy'), { status: 429 });
    return [{ file: 'src/a.js', line: 12, severity: 'high', title: 'hole', why: 'because' }];
  };
  const r = await reviewBatch([unit('src/a.js')], { rules: '', models: ['x/a:free', 'x/b:free'], key: 'k', deadline: later(), tries: 2, pause: 0, call });
  assert.deepEqual([...calls].sort(), ['x/a:free', 'x/a:free', 'x/b:free']);
  assert.deepEqual(r.models, ['x/b:free']);
  const text = report({ results: [r], skipped: [] }, { head: 'abcdef123' });
  assert.match(text, /\*\*high\*\* `src\/a\.js:12` hole <sub>b<\/sub>/);
  assert.match(text, /reviewed by b\./);
});

test('security review: without a model the comment says "not reviewed"', async () => {
  const { reviewBatch, report } = await load();
  const call = async () => { throw Object.assign(new Error('no credit'), { status: 402 }); };
  const r = await reviewBatch([unit('src/a.js')], { rules: '', models: ['a:free'], key: 'k', deadline: later(), pause: 0, call });
  assert.match(r.errors.join(), /no credit/);
  const text = report({ results: [r], skipped: [] }, { head: 'abcdef123' });
  assert.match(text, /not reviewed/);
  assert.doesNotMatch(text, /no findings/);
});

test('security review: the evaluation cases fit the current code', async () => {
  const { cases, applyCase } = await load('cases.mjs');
  const { unitFromTexts } = await load();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-review-test-'));
  try {
    for (const c of cases) {
      const before = fs.readFileSync(path.join(root, c.file), 'utf8');
      const u = unitFromTexts(c.file, before, applyCase(c, before), tmp);
      assert.ok(u.ranges.length && u.diff.startsWith('@@'), c.name);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true });
  }
});

test('security review: the workflow never checks out or runs the change', () => {
  const yml = fs.readFileSync(path.join(root, '.github/workflows/security-review.yml'), 'utf8');
  const checkouts = yml.match(/uses: actions\/checkout@.*\n\s+with:\n\s+ref: (.*)/g) || [];
  assert.equal(checkouts.length, (yml.match(/actions\/checkout@/g) || []).length);
  for (const c of checkouts) assert.match(c, /ref: main$/);
  assert.doesNotMatch(yml, /git (checkout|switch|merge)|npm (ci|install|run)|head\.(sha|ref)/);
});
