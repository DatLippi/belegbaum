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

test('security review: files without an answer get another round, sensitive ones first and one by one', async () => {
  const { review } = await load();
  const asked = [];
  let busy = true;
  const call = async (_model, prompt) => {
    asked.push([...prompt.matchAll(/=== FILE (\S+)/g)].map((m) => m[1]).join('+'));
    if (busy) {
      busy = false;
      throw Object.assign(new Error('busy'), { status: 429 });
    }
    return [];
  };
  const units = ['scripts/z.js', 'public/js/c.js', 'src/a.js'].map((f) => unit(f));
  const options = { rules: '', models: ['x/a:free'], key: 'k', deadline: later(), tries: 1, pause: 0, roundPause: 0, call };
  const r = await review(units, options);
  assert.equal(asked[0], 'src/a.js+public/js/c.js+scripts/z.js');
  assert.deepEqual(asked.slice(1), ['src/a.js', 'public/js/c.js', 'scripts/z.js']);
  assert.deepEqual(r.skipped, []);
  assert.equal(r.results.length, 3);
});

test('security review: further rounds end when no model accepts the request, and what stays open is named', async () => {
  const { review, report } = await load();
  const counting = (status) => {
    const call = async () => { call.count += 1; throw Object.assign(new Error('no'), { status }); };
    call.count = 0;
    return call;
  };
  const run = (call) => review([unit('src/a.js')], { rules: '', models: ['x/a:free'], key: 'k', deadline: later(), tries: 1, rounds: 3, pause: 0, roundPause: 0, call });
  const refused = counting(401);
  await run(refused);
  assert.equal(refused.count, 1);
  const overloaded = counting(429);
  const r = await run(overloaded);
  assert.equal(overloaded.count, 3);
  assert.deepEqual(r.skipped, ['src/a.js']);
  assert.match(report(r, { head: 'abcdef123' }), /not reviewed/);
});

test('security review: a timeout while the answer is still loading is a timeout, not an empty answer', async (t) => {
  const { ask } = await load();
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => ({
    ok: true,
    status: 200,
    json: () => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }),
  }));
  const keepAlive = setTimeout(() => {}, 5_000);
  try {
    await assert.rejects(ask('x/a:free', 'p', { key: 'k', signal: AbortSignal.timeout(20) }), { name: 'TimeoutError' });
  } finally {
    clearTimeout(keepAlive);
  }
});

test('security review: findings are not published once the change is on main', async () => {
  const { report } = await load();
  const results = [{ units: [unit('src/a.js')], models: ['x/a:free'], inChange: [{ file: 'src/a.js', line: 12, severity: 'high', title: 'open hole', why: 'because', model: 'x/a:free' }], elsewhere: 0, errors: [] }];
  const text = report({ results, skipped: [] }, { head: 'abcdef123', base: '1234567890', merged: true });
  assert.match(text, /1 finding\(s\)/);
  assert.match(text, /--base 1234567 --head abcdef1/);
  assert.doesNotMatch(text, /open hole|because|src\/a\.js/);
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
