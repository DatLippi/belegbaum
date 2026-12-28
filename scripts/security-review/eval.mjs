#!/usr/bin/env node
// Measure how well a model finds planted defects, before it is used for the security review (ADR-0014).
//   npm run review:security:eval                     all default models
//   npm run review:security:eval -- <model:free> …   other free models
// Needs OPENROUTER_API_KEY; one request per case and model.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyCase, cases } from './cases.mjs';
import { ROOT, modelsFrom, projectRules, reviewBatch, unitFromTexts } from './core.mjs';

const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error('OPENROUTER_API_KEY is missing.');
const models = modelsFrom(process.argv.slice(2).join(','));
const rules = projectRules(fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8'));
const deadline = Date.now() + 14 * 60_000;
const PARALLEL = 3; // per model; more only leads to "429", free models allow 20 requests a minute in total

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-review-'));
const prepared = cases.map((c) => {
  const before = fs.readFileSync(path.join(ROOT, c.file), 'utf8');
  return { ...c, unit: unitFromTexts(c.file, before, applyCase(c, before), tmp) };
});
fs.rmSync(tmp, { recursive: true });

async function run(model, c) {
  const r = await reviewBatch([c.unit], { rules, models: [model], key, deadline, tries: 5, pause: 20_000 });
  if (!r.models.length) return { state: 'no answer', detail: r.errors.join('; ') };
  const hit = c.defect && r.inChange.some((f) => c.defect.test(`${f.title} ${f.why}`));
  const state = c.defect ? (hit ? 'found' : 'MISSED') : r.inChange.length ? 'FALSE ALARM' : 'clean';
  return { state, detail: r.inChange.map((f) => `${f.severity} ${f.line}: ${f.title}`).join(' | '), elsewhere: r.elsewhere };
}

await Promise.all(models.map(async (model) => {
  const lines = [];
  const count = {};
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < prepared.length) {
      const c = prepared[next++];
      const r = await run(model, c);
      count[r.state] = (count[r.state] || 0) + 1;
      lines.push(`  ${r.state.padEnd(11)} ${c.name}${r.elsewhere ? ` (+${r.elsewhere} outside the change)` : ''}\n              ${r.detail}`);
    }
  }));
  console.log(`\n${model}: ${JSON.stringify(count)}\n${lines.sort().join('\n')}`);
}));
