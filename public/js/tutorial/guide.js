// Running tour from the tutorial: after "Zeig es mir" the tab remembers the step. While the user is on the way, a bar
// "Zurück zum Tutorial" is at the bottom; as soon as the server reports the step as done, it turns green.
// The browser remembers the chapter used last per user, so that "Tutorial" continues there.

const guideKey = () => `bb-tutorial:guide:v1:${scopeId()}`;
const lastKey = () => `bb-tutorial:last-chapter:v1:${scopeId()}`;

/** Progress belongs to a company: user and company in the key, so that ticks do not move on to the next company. */
export function scopeId() {
  const { user, company } = window.__belegbaum || {};
  return `${user?.id ?? 'anon'}:${company?.id ?? 0}`;
}

/**
 * `repeat`: the step was already done at the start; then only another entry counts (`before` = number at the start).
 * `mission`: started from "Deine erste Rechnung"; the way back leads there instead of to the chapter.
 * @typedef {{ step: string, chapter: string, repeat?: boolean, before?: number | null, mission?: boolean }} Guide
 */

/** @returns {Guide | null} */
export function currentGuide() {
  try {
    const g = JSON.parse(sessionStorage.getItem(guideKey()) || 'null');
    return g && typeof g.step === 'string' && typeof g.chapter === 'string' ? { step: g.step, chapter: g.chapter, repeat: g.repeat === true, before: typeof g.before === 'number' ? g.before : null, mission: g.mission === true } : null;
  } catch (_) {
    return null;
  }
}

/** @param {Guide} guide */
export function startGuide(guide) {
  try {
    sessionStorage.setItem(guideKey(), JSON.stringify(guide));
  } catch (_) {
    /* no return bar without storage */
  }
  rememberChapter(guide.chapter);
}

export function endGuide() {
  try {
    sessionStorage.removeItem(guideKey());
  } catch (_) {
    /* nothing to do */
  }
}

const missionKey = () => `bb-tutorial:mission:v1:${scopeId()}`;

/** Is the track "Deine erste Rechnung" running in this browser (shown, not completed yet)? */
export function missionStarted() {
  try {
    return localStorage.getItem(missionKey()) === '1';
  } catch (_) {
    return false;
  }
}

export function startMission() {
  try {
    localStorage.setItem(missionKey(), '1');
  } catch (_) {
    /* private mode: the track then ends with the issued invoice */
  }
}

/** Completion shown: from now on the tutorial opens normally with the chapters. */
export function endMission() {
  try {
    localStorage.setItem(missionKey(), 'done');
  } catch (_) {
    /* private mode: nothing remembered, so no completion either */
  }
}

/** Address back to the tutorial: to the track or to the chapter. @param {Guide} guide */
export const guideBack = (guide) => (guide.mission ? '#/tutorial' : `#/tutorial?ch=${guide.chapter}`);

/** @param {string} id */
export function rememberChapter(id) {
  try {
    localStorage.setItem(lastKey(), id);
  } catch (_) {
    /* private mode */
  }
}

/** @returns {string | null} */
export function lastChapter() {
  try {
    return localStorage.getItem(lastKey());
  } catch (_) {
    return null;
  }
}
