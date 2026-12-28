'use strict';

/**
 * Tutorial progress (public/js/tutorial/progress.js) and chapters (public/js/tutorial/chapters.js).
 * Checks the rule exhaustively on a small model: every step with every fact value (null, 0, 1, 2, true, false),
 * every manual mark and every right (module and level). Also: every data rule names a fact that the endpoint
 * `GET /api/onboard/progress` delivers, and every step has texts in DE and EN.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const load = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

/** Facts that the endpoint delivers (src/routes/onboard.js). */
function endpointFacts() {
  const onboard = require('../src/routes/onboard');
  return new Set(['company_profile', 'company_logo', 'lock_date', 'team_members', ...onboard.PROGRESS_COUNTS.map(([k]) => k)]);
}

test.after(() => require('../src/db').pool.end());

test('step state: exhaustive over fact, manual mark and read right', async () => {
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
            assert.equal(st, 'locked', `locked without the read right: ${label}`);
            continue;
          }
          if (step.fact) {
            // Data rule: manual ticks change nothing; null/undefined = locked
            assert.equal(isManual(step), false);
            if (v === null || v === undefined) assert.equal(st, 'locked', label);
            else if (typeof v === 'boolean') assert.equal(st, v ? 'done' : 'open', label);
            else assert.equal(st, v >= (step.min ?? 1) ? 'done' : 'open', label);
            assert.equal(stepState(step, { x: v }, new Set(), () => allowed), st, `manual tick without effect: ${label}`);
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

test('step state: the level of the step decides, the read right is enough if none is given', async () => {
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
      assert.equal(st, rank >= ranks[level || 'read'] ? 'done' : 'locked', `level ${level}, right ${granted}`);
      assert.deepEqual(asked, [['m', level || 'read']]);
    }
  }
});

test('step state without rights given: everything readable', async () => {
  const { stepState } = await load('public/js/tutorial/progress.js');
  assert.equal(stepState({ id: 'a', fact: 'x', module: 'm', route: '/' }, { x: 1 }, new Set()), 'done');
  assert.equal(stepState({ id: 'a', fact: 'x', module: 'm', route: '/' }, { x: 0 }, new Set()), 'open');
});

test('chapter and total: done ≤ countable, locked does not count, the next step is the first open one', async () => {
  const { chapterProgress, overallProgress, stepState } = await load('public/js/tutorial/progress.js');
  const { CHAPTERS } = await load('public/js/tutorial/chapters.js');
  const keys = [...new Set(CHAPTERS.flatMap((c) => c.steps.map((s) => s.fact).filter(Boolean)))];
  // Random but fixed assignments of facts (seed), plus the edge cases "all null" and "all fulfilled"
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
      assert.ok(p.done <= p.total, 'done ≤ countable');
      assert.equal(p.total, ch.steps.filter((s) => stepState(s, facts, manual, canRead) !== 'locked').length);
      assert.equal(p.done, ch.steps.filter((s) => stepState(s, facts, manual, canRead) === 'done').length, 'done counted exactly');
      assert.equal(p.complete, p.total > 0 && p.done === p.total);
      done += p.done;
      total += p.total;
    }
    const o = overallProgress(CHAPTERS, facts, manual, canRead);
    assert.equal(o.done, done);
    assert.equal(o.total, total);
    assert.equal(o.percent, total ? Math.round((done / total) * 100) : 0, 'percentage from done/countable');
    const firstOpen = CHAPTERS.flatMap((c) => c.steps.map((s) => ({ c, s }))).find(({ s }) => stepState(s, facts, manual, canRead) === 'open');
    assert.deepEqual(o.next, firstOpen ? { chapter: firstOpen.c.id, step: firstOpen.s.id } : null);
  }
});

test('chapters: unique IDs, every data rule names a fact of the endpoint, route and target present', async () => {
  const { CHAPTERS } = await load('public/js/tutorial/chapters.js');
  const facts = endpointFacts();
  const ids = CHAPTERS.flatMap((c) => c.steps.map((s) => s.id));
  assert.equal(new Set(ids).size, ids.length, 'step IDs unique');
  assert.equal(new Set(CHAPTERS.map((c) => c.id)).size, CHAPTERS.length, 'chapter IDs unique');
  assert.ok(CHAPTERS.length >= 8, 'at least 8 chapters');
  const { MODULE_IDS } = require('../src/permissions');
  const COMPANY_FACTS = ['company_profile', 'company_logo', 'lock_date', 'team_members'];
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/app.css'), 'utf8');
  for (const c of CHAPTERS) {
    assert.ok(css.includes(`[data-area="${c.area}"]`), `${c.id}: area ${c.area} has a colour`);
    assert.ok(c.steps.length >= 2 && c.steps.length <= 5, `${c.id}: 2–5 steps`);
    for (const s of c.steps) {
      if (s.fact) assert.ok(facts.has(s.fact), `${s.id}: fact ${s.fact} is not returned by the endpoint`);
      if (s.module) assert.ok(MODULE_IDS.includes(s.module), `${s.id}: module ${s.module} does not exist`);
      // Whoever may only read gets no task they cannot carry out
      if (s.level) assert.ok(s.module && ['read', 'write'].includes(s.level), `${s.id}: level ${s.level} needs a module`);
      if (s.fact) assert.equal(s.level, 'write', `${s.id}: whoever creates the fact must have the write right`);
      if (COMPANY_FACTS.includes(s.fact)) assert.equal(s.module, 'admin', `${s.id}: the administration changes the company details`);
      assert.match(s.route, /^\/[a-z]/, `${s.id}: route`);
      assert.ok(s.target, `${s.id}: target`);
      if (s.needs) assert.ok(facts.has(s.needs.fact) && /^\/[a-z]/.test(s.needs.route) && s.needs.target, `${s.id}: requirement complete`);
    }
  }
});

test('tutorial texts: every chapter and every step in DE and EN', async () => {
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
        for (const part of ['title', 'text', 'show', ...(s.then ? ['then'] : []), ...(s.fallback || s.needs ? ['missing'] : [])]) {
          const key = `tutorial.step.${s.id}.${part}`;
          assert.notEqual(admin.at(key), key, `${locale}: ${key}`);
        }
      }
    }
  }
});

test('done since the last visit: only what is new, never on the first visit, order as now', async () => {
  const { freshlyDone, doneIds } = await load('public/js/tutorial/progress.js');
  const ids = ['a', 'b', 'c', 'd'];
  // All subsets as the earlier and the present state
  const subsets = [];
  for (let m = 0; m < 1 << ids.length; m++) subsets.push(ids.filter((_, i) => m & (1 << i)));
  for (const now of subsets) {
    assert.deepEqual(freshlyDone(null, now), [], 'the first visit celebrates nothing');
    for (const prev of subsets) {
      const got = freshlyDone(prev, now);
      assert.deepEqual(got, now.filter((x) => !prev.includes(x)));
      assert.ok(got.every((x) => now.includes(x) && !prev.includes(x)));
    }
  }
  const chapters = [{ steps: [{ id: 'p', fact: 'x' }, { id: 'q', fact: 'y', module: 'm' }, { id: 'r' }] }];
  assert.deepEqual(doneIds(chapters, { x: 1, y: 3 }, new Set(['r']), () => true), ['p', 'q', 'r']);
  assert.deepEqual(doneIds(chapters, { x: 0, y: 3 }, new Set(), (mod) => mod !== 'm'), [], 'locked does not count as done');
});

test('up next: continue in the preferred chapter, otherwise the first open step; the count stays the same', async () => {
  const { overallProgress } = await load('public/js/tutorial/progress.js');
  const chapters = [
    { id: 'k1', area: 'x', steps: [{ id: 'a', fact: 'a', route: '/' }, { id: 'b', fact: 'b', route: '/' }] },
    { id: 'k2', area: 'x', steps: [{ id: 'c', fact: 'c', route: '/' }, { id: 'd', fact: 'd', route: '/' }] },
    { id: 'k3', area: 'x', steps: [{ id: 'e', fact: 'e', route: '/' }] },
  ];
  const ids = ['a', 'b', 'c', 'd', 'e'];
  // Nothing countable (everything locked): 0 %, no next step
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
      else assert.deepEqual(got.next, plain.next, 'without an open step in the preferred chapter the order of the chapters applies');
    }
  }
});

test('start chapter: address before tour before freshly done before last used; unknown ones never count', async () => {
  const { startChapter } = await load('public/js/tutorial/progress.js');
  const chapters = [
    { id: 'k1', area: 'x', steps: [{ id: 'a', route: '/' }] },
    { id: 'k2', area: 'x', steps: [{ id: 'b', route: '/' }, { id: 'c', route: '/' }] },
    { id: 'k3', area: 'x', steps: [{ id: 'd', route: '/' }] },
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
    for (const v of [got.current, got.prefer]) assert.ok(v === null || chapters.some((c) => c.id === v), 'only known chapters');
  }
});

test('facts and rights: every count has a key of its own and checks the same module as its tutorial steps', async () => {
  const onboard = require('../src/routes/onboard');
  const { PROGRESS_COUNTS } = onboard;
  const { CHAPTERS } = await load('public/js/tutorial/chapters.js');
  const keys = PROGRESS_COUNTS.map(([k]) => k);
  assert.equal(new Set(keys).size, keys.length, 'keys unique');
  const moduleOf = new Map(PROGRESS_COUNTS.map(([k, mod]) => [k, mod]));
  const steps = CHAPTERS.flatMap((c) => c.steps).filter((s) => moduleOf.has(s.fact));
  assert.ok(steps.length >= 15, 'the counts are used in the tutorial');
  for (const s of steps) assert.equal(moduleOf.get(s.fact), s.module, `${s.id}: fact ${s.fact} belongs to module ${s.module}`);
});

test('first invoice: applies until the invoice is issued, afterwards only if started and only for steps to tick off', async () => {
  const { missionState, stepState } = await load('public/js/tutorial/progress.js');
  const { CHAPTERS, MISSION } = await load('public/js/tutorial/chapters.js');
  const byId = Object.fromEntries(CHAPTERS.flatMap((c) => c.steps.map((s) => [s.id, { chapter: c.id, step: s }])));
  assert.deepEqual(MISSION, ['company_profile', 'client', 'invoice_draft', 'invoice_issue', 'invoice_pdf']);
  assert.equal(missionState(CHAPTERS, MISSION, null, new Set(), undefined, true), null, 'state unknown');
  const values = [null, 0, 1];
  let shown = 0;
  for (const company_profile of [false, true]) for (const clients of values) for (const invoices of values) for (const invoices_issued of values)
    for (const pdf of [false, true]) for (const started of [false, true]) for (const rights of ['all', 'no-clients', 'no-admin', 'read-only']) {
      const facts = { company_profile, clients, invoices, invoices_issued };
      const manual = new Set(pdf ? ['invoice_pdf'] : []);
      const can = (mod, level) => (rights === 'read-only' ? level === 'read' : mod !== rights.slice(3));
      const got = missionState(CHAPTERS, MISSION, facts, manual, can, started);
      const states = MISSION.map((id) => stepState(byId[id].step, facts, manual, can));
      const label = JSON.stringify({ facts, pdf, started, rights });
      const onlyPdfOpen = company_profile && clients === 1 && invoices === 1 && invoices_issued === 1 && !pdf;
      const expected = rights === 'all' && !states.includes('locked') && (invoices_issued === 0 || (started && onlyPdfOpen));
      assert.equal(!!got, expected, label);
      if (!got) continue;
      shown++;
      assert.deepEqual(got.steps.map((x) => x.state), states, label);
      assert.deepEqual(got.steps.map((x) => x.step.id), MISSION);
      const open = states.indexOf('open');
      assert.deepEqual(got.next, { chapter: byId[MISSION[open]].chapter, step: MISSION[open] }, label);
      assert.deepEqual([got.done, got.total], [states.filter((x) => x === 'done').length, 5], label);
    }
  assert.ok(shown > 8);
  // Without a data step only whether it was begun counts; if not given: not begun
  const only = [{ id: 'k', area: 'x', steps: [{ id: 'm', route: '/' }] }];
  assert.equal(missionState(only, ['m'], {}, new Set()), null);
  assert.equal(missionState(only, ['m'], {}, new Set(), undefined, true).next.step, 'm');
});

test('first invoice completed: only if started and with all steps done', async () => {
  const { missionComplete } = await load('public/js/tutorial/progress.js');
  const { CHAPTERS, MISSION } = await load('public/js/tutorial/chapters.js');
  const all = { company_profile: true, clients: 1, invoices: 1, invoices_issued: 1 };
  const pdf = new Set(['invoice_pdf']);
  assert.equal(missionComplete(CHAPTERS, MISSION, all, pdf, undefined, true), true);
  assert.equal(missionComplete(CHAPTERS, MISSION, all, pdf), false, 'not started');
  assert.equal(missionComplete(CHAPTERS, MISSION, null, pdf, undefined, true), false, 'state unknown');
  assert.equal(missionComplete(CHAPTERS, MISSION, all, new Set(), undefined, true), false, 'PDF is missing');
  for (const key of Object.keys(all)) for (const v of [0, null]) {
    assert.equal(missionComplete(CHAPTERS, MISSION, { ...all, [key]: v }, pdf, undefined, true), false, `${key}=${v}`);
  }
  assert.equal(missionComplete(CHAPTERS, MISSION, all, pdf, (_mod, level) => level === 'read', true), false, 'locked');
});

test('show me: if the requirement is known to be missing, go where it is created; otherwise to the step', async () => {
  const { spotFor } = await load('public/js/tutorial/progress.js');
  const step = { id: 's', route: '/a', target: '#a', needs: { fact: 'x', route: '/b', target: '#b' } };
  assert.deepEqual(spotFor(step, { x: 0 }), { route: '/b', target: '#b', text: 'missing' });
  for (const facts of [null, {}, { x: null }, { x: 1 }, { x: 7 }]) assert.deepEqual(spotFor(step, facts), { route: '/a', target: '#a', text: 'show' });
  assert.deepEqual(spotFor({ id: 't', route: '/c', target: '#c' }, { x: 0 }), { route: '/c', target: '#c', text: 'show' });
});

test('tour done: started while open counts as done, repeated only with a further entry, locked never', async () => {
  const { guideDone } = await load('public/js/tutorial/progress.js');
  const step = { id: 's', fact: 'x', module: 'm', route: '/' };
  const none = new Set();
  const yes = () => true;
  for (const now of [null, 0, 1, 2, 3, true]) for (const before of [null, 0, 1, 2]) for (const repeat of [false, true]) {
    const reached = now === true || Number(now) >= 1;
    const expected = now !== null && reached && (!repeat || (typeof now === 'number' && before !== null && now > before));
    assert.equal(guideDone(step, { x: now }, none, yes, { repeat, before }), expected, JSON.stringify({ now, before, repeat }));
    assert.equal(guideDone(step, { x: now }, none, () => false, { repeat, before }), false, 'never without the right');
  }
  assert.equal(guideDone(step, { x: 1 }, none, yes), true, 'if nothing is given: started while open');
  assert.equal(guideDone(step, null, none, yes, {}), false, 'state unknown');
  const hand = { id: 'h', route: '/' };
  assert.equal(guideDone(hand, {}, new Set(['h']), yes, {}), true);
  assert.equal(guideDone(hand, {}, new Set(['h']), yes, { repeat: true, before: 0 }), false, 'what was ticked by hand does not repeat');
});
