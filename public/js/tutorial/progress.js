// Tutorial progress as pure functions: inputs are the facts from the server (`GET /api/onboard/progress`), the steps
// ticked off by hand and the rights; no DOM, no storage. Checked in test/tutorialProgress.test.js.
//
// Rule: a step with a data rule (`fact`) is done exactly when the server confirms the number or value; it cannot be
// ticked off by hand. A step without a data rule is done exactly when it has been ticked off by hand. If the
// necessary right is missing (fact `null`, or module without the level `level`), the step is locked: never done, never
// counted.

/**
 * @typedef {{ id: string, fact?: string, min?: number, module?: string, level?: string, route: string, target?: string,
 *   then?: string, fallback?: string, field?: boolean, onUse?: boolean, needs?: { fact: string, route: string, target:
 *   string } }} TutorialStep
 * @typedef {{ id: string, bereich: string, steps: TutorialStep[] }} TutorialChapter
 * @typedef {Record<string, number | boolean | null | undefined>} Facts
 * @typedef {'done' | 'open' | 'locked'} StepState
 */

/**
 * State of a step.
 * @param {TutorialStep} step
 * @param {Facts} facts
 * @param {ReadonlySet<string>} manual  step IDs ticked off by hand
 * @param {(module: string, level: string) => boolean} [can]  right per module and level (default: everything allowed)
 * @returns {StepState}
 */
export function stepState(step, facts, manual, can = () => true) {
  if (step.module && !can(step.module, step.level || 'read')) return 'locked';
  if (step.fact) {
    const value = facts ? facts[step.fact] : undefined;
    if (value === null || value === undefined) return 'locked';
    if (typeof value === 'boolean') return value ? 'done' : 'open';
    return Number(value) >= (step.min ?? 1) ? 'done' : 'open';
  }
  return manual.has(step.id) ? 'done' : 'open';
}

/** May a step be ticked off by hand? Only without a data rule. */
export function isManual(step) {
  return !step.fact;
}

/**
 * Progress of a chapter: steps done and steps that can be counted (not locked).
 * @param {TutorialChapter} chapter
 * @param {Facts} facts
 * @param {ReadonlySet<string>} manual
 * @param {(module: string, level: string) => boolean} [can]
 */
export function chapterProgress(chapter, facts, manual, can) {
  const states = chapter.steps.map((s) => stepState(s, facts, manual, can));
  const total = states.filter((s) => s !== 'locked').length;
  const done = states.filter((s) => s === 'done').length;
  return { states, done, total, complete: total > 0 && done === total };
}

/**
 * Overall progress and the next open step: the first open step in the preferred chapter (the one being worked on),
 * otherwise the first open one in chapter order. This way the thread does not break when an
 * earlier chapter still has gaps.
 * @param {TutorialChapter[]} chapters
 * @param {Facts} facts
 * @param {ReadonlySet<string>} manual
 * @param {(module: string, level: string) => boolean} [can]
 * @param {string | null} [preferChapter]
 */
export function overallProgress(chapters, facts, manual, can, preferChapter = null) {
  let done = 0;
  let total = 0;
  /** @type {{ chapter: string, step: string } | null} */
  let next = null;
  for (const ch of chapters) {
    const p = chapterProgress(ch, facts, manual, can);
    done += p.done;
    total += p.total;
    const i = p.states.indexOf('open');
    if (i >= 0 && (!next || (ch.id === preferChapter && next.chapter !== preferChapter))) next = { chapter: ch.id, step: ch.steps[i].id };
  }
  return { done, total, next, percent: total ? Math.round((done / total) * 100) : 0 };
}

/**
 * The entry "Deine erste Rechnung": a few steps from different chapters as one short track. The goal is the last step
 * with a data rule (the issued invoice). As long as it is open, the track applies; after that only if
 * it was begun (`started`) and nothing but steps to tick off is missing. Whoever has already issued invoices
 * or may not do one of the steps does not get it (`null`), nor does anyone while the state is unknown.
 * @param {TutorialChapter[]} chapters
 * @param {string[]} ids  step IDs in the order of the track
 * @param {Facts | null} facts
 * @param {ReadonlySet<string>} manual
 * @param {(module: string, level: string) => boolean} [can]
 * @param {boolean} [started]
 * @returns {{ steps: Array<{ chapter: string, step: TutorialStep, state: StepState }>, done: number, total: number,
 *   next: { chapter: string, step: string } } | null}
 */
export function missionState(chapters, ids, facts, manual, can, started = false) {
  if (!facts) return null;
  const steps = ids.map((id) => {
    const chapter = chapters.find((c) => c.steps.some((s) => s.id === id));
    const step = chapter.steps.find((s) => s.id === id);
    return { chapter: chapter.id, step, state: stepState(step, facts, manual, can) };
  });
  if (steps.some((s) => s.state === 'locked')) return null;
  const open = steps.filter((s) => s.state === 'open');
  if (!open.length) return null;
  const goal = steps.filter((s) => s.step.fact).pop();
  const goalReached = !goal || goal.state === 'done';
  if (goalReached && !(started && open.every((s) => isManual(s.step)))) return null;
  return { steps, done: steps.length - open.length, total: steps.length, next: { chapter: open[0].chapter, step: open[0].step.id } };
}

/**
 * Has the track that was begun been completed (all steps done)? Then the tutorial shows the completion once.
 * @param {TutorialChapter[]} chapters
 * @param {string[]} ids
 * @param {Facts | null} facts
 * @param {ReadonlySet<string>} manual
 * @param {(module: string, level: string) => boolean} [can]
 * @param {boolean} [started]
 */
export function missionComplete(chapters, ids, facts, manual, can, started = false) {
  if (!facts || !started) return false;
  const steps = chapters.flatMap((c) => c.steps);
  return ids.every((id) => stepState(steps.find((s) => s.id === id), facts, manual, can) === 'done');
}

/**
 * Where "Zeig es mir" leads: if the precondition is provably missing (`needs`, e.g. an issued invoice before the
 * payment), to where it is created, with the text `missing`; otherwise to the step itself. An unknown state holds
 * nobody up.
 * @param {TutorialStep} step
 * @param {Facts | null} facts
 * @returns {{ route: string, target: string | undefined, text: 'show' | 'missing' }}
 */
export function spotFor(step, facts) {
  if (step.needs && facts && facts[step.needs.fact] === 0) return { route: step.needs.route, target: step.needs.target, text: 'missing' };
  return { route: step.route, target: step.target, text: 'show' };
}

/**
 * Has the running tour reached its goal? If the step was open at the start, "done" is enough. If it was already
 * done (`before` = number at the start, e.g. with demo data), only what has been added since counts.
 * @param {TutorialStep} step
 * @param {Facts | null} facts
 * @param {ReadonlySet<string>} manual
 * @param {(module: string, level: string) => boolean} [can]
 * @param {{ repeat?: boolean, before?: number | null }} [guide]
 */
export function guideDone(step, facts, manual, can, { repeat = false, before = null } = {}) {
  if (stepState(step, facts || {}, manual, can) !== 'done') return false;
  if (!repeat) return true;
  const now = step.fact ? facts?.[step.fact] : null;
  return typeof now === 'number' && typeof before === 'number' && now > before;
}

/**
 * IDs of all completed steps in chapter order.
 * @param {Array<{steps: TutorialStep[]}>} chapters
 * @param {Facts} facts
 * @param {Set<string>} manual
 * @param {(mod: string, level: string) => boolean} can
 */
export function doneIds(chapters, facts, manual, can) {
  return chapters.flatMap((c) => c.steps.filter((s) => stepState(s, facts, manual, can) === 'done').map((s) => s.id));
}

/**
 * Steps done since the last visit, in the order of `now`.
 * Without an earlier state (first visit, `prev` null) nothing counts as new: otherwise everything present would be
 * celebrated.
 * @param {string[] | null} prev
 * @param {string[]} now
 */
export function freshlyDone(prev, now) {
  if (!Array.isArray(prev)) return [];
  const before = new Set(prev);
  return now.filter((id) => !before.has(id));
}

/**
 * Chapter when the tutorial opens. `prefer` is the chapter being worked on (it also determines
 * "Als Nächstes"): that of the tour just ended, otherwise the first with something freshly done, otherwise the one used
 * last.
 * `current` is the chapter from the address, otherwise `prefer`; `null` means: chapter of the next open step.
 * Unknown chapter IDs (old stored states, typos in the address) do not count.
 * @param {TutorialChapter[]} chapters
 * @param {{ query?: string | null, guide?: string | null, fresh?: ReadonlySet<string>, last?: string | null }} hints
 * @returns {{ current: string | null, prefer: string | null }}
 */
export function startChapter(chapters, { query = null, guide = null, fresh = new Set(), last = null }) {
  const known = (/** @type {string | null} */ id) => (id && chapters.some((c) => c.id === id) ? id : null);
  const freshChapter = chapters.find((c) => c.steps.some((st) => fresh.has(st.id)))?.id || null;
  const prefer = known(guide) || freshChapter || known(last);
  return { current: known(query) || prefer, prefer };
}

