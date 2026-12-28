#!/usr/bin/env node
// Security review of a change by a model that does not come from Anthropic (ADR-0014).
//   npm run review:security                          current branch against origin/main
//   npm run review:security -- --base A --head B     any two commits
//   … --all                                          also list hints about code outside the change (do not publish them)
//   … --comment 12                                   write the result to pull request 12 (needs GITHUB_TOKEN)
// Needs OPENROUTER_API_KEY. Models: REVIEW_MODELS (comma-separated, only ":free").
// Files without an answer are asked about again until --minutes are over (default 12). A model that cannot be reached is no
// error (exit 0): the review gives hints, it does not block.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MARKER, ROOT, modelsFrom, projectRules, report, review, splitFindings, unitsFromGit } from './core.mjs';

const { values: opt } = parseArgs({
  options: {
    base: { type: 'string', default: 'origin/main' },
    head: { type: 'string', default: 'HEAD' },
    all: { type: 'boolean', default: false },
    comment: { type: 'string' },
    minutes: { type: 'string', default: '12' },
  },
});

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

async function github(method, url, body) {
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${url}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${url}: ${res.status}`);
  return res.json();
}

/** One comment per pull request; every run replaces the text of the previous one. */
async function comment(number, body) {
  for (let page = 1; ; page++) {
    const list = await github('GET', `/issues/${number}/comments?per_page=100&page=${page}`);
    const own = list.find((c) => c.user?.login === 'github-actions[bot]' && c.body?.startsWith(MARKER));
    if (own) return github('PATCH', `/issues/comments/${own.id}`, { body });
    if (list.length < 100) return github('POST', `/issues/${number}/comments`, { body });
  }
}

const key = process.env.OPENROUTER_API_KEY;
const head = git('rev-parse', '--verify', `${opt.head}^{commit}`);
const base = git('merge-base', opt.base, head);
const units = unitsFromGit(base, head);
if (!units.length) {
  console.log('Security review: no files to review in this change.');
  process.exit(0);
}
if (opt.comment && !/^\d+$/.test(opt.comment)) throw new Error('--comment expects the number of a pull request.');
if (!key) console.error('OPENROUTER_API_KEY is missing.');

const outside = [];
const result = key
  ? await review(units, {
    rules: projectRules(fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8')),
    models: modelsFrom(process.env.REVIEW_MODELS),
    key,
    deadline: Date.now() + Number(opt.minutes) * 60_000,
    log: (line) => console.error(line),
    onFindings: (findings, group) => outside.push(...findings.filter((f) => splitFindings([f], group).elsewhere)),
  })
  : { results: [{ units, models: [], inChange: [], elsewhere: 0, errors: ['no key'] }], skipped: [] };

const merged = opt.comment ? (await github('GET', `/pulls/${opt.comment}`)).merged : false;
const text = report(result, { head, base, merged });
console.log(text);
if (opt.all && !process.env.CI) {
  console.log('Hints about code outside the change (confidential, see SECURITY.md):');
  for (const f of outside) console.log(`- ${f.severity} ${f.file}:${f.line} ${f.title}\n  ${f.why}`);
}
if (opt.comment) await comment(Number(opt.comment), text);
