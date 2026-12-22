// Tutorial-Fortschritt als reine Funktionen: Eingaben sind die Fakten vom Server (`GET /api/onboard/progress`),
// die von Hand abgehakten Schritte und die Leserechte; kein DOM, kein Speicher. Geprüft in test/tutorialProgress.test.js.
//
// Regel: Ein Schritt mit Datenregel (`fact`) ist erledigt genau dann, wenn der Server die Zahl bzw. den Wert bestätigt;
// von Hand abhaken lässt er sich nicht. Ein Schritt ohne Datenregel ist erledigt genau dann, wenn er von Hand abgehakt
// ist. Fehlt das Leserecht (Fakt `null` oder Modul ohne Recht), ist der Schritt gesperrt: nie erledigt, nie gezählt.

/**
 * @typedef {{ id: string, fact?: string, min?: number, module?: string, route: string, target?: string }} TutorialStep
 * @typedef {{ id: string, bereich: string, steps: TutorialStep[] }} TutorialChapter
 * @typedef {Record<string, number | boolean | null | undefined>} Facts
 * @typedef {'done' | 'open' | 'locked'} StepState
 */

/**
 * Zustand eines Schritts.
 * @param {TutorialStep} step
 * @param {Facts} facts
 * @param {ReadonlySet<string>} manual  von Hand abgehakte Schritt-IDs
 * @param {(module: string) => boolean} [canRead]  Leserecht je Modul (Standard: alles erlaubt)
 * @returns {StepState}
 */
export function stepState(step, facts, manual, canRead = () => true) {
  if (step.module && !canRead(step.module)) return 'locked';
  if (step.fact) {
    const value = facts ? facts[step.fact] : undefined;
    if (value === null || value === undefined) return 'locked';
    if (typeof value === 'boolean') return value ? 'done' : 'open';
    return Number(value) >= (step.min ?? 1) ? 'done' : 'open';
  }
  return manual.has(step.id) ? 'done' : 'open';
}

/** Darf ein Schritt von Hand abgehakt werden? Nur ohne Datenregel. */
export function isManual(step) {
  return !step.fact;
}

/**
 * Fortschritt eines Kapitels: erledigte und zählbare (nicht gesperrte) Schritte.
 * @param {TutorialChapter} chapter
 * @param {Facts} facts
 * @param {ReadonlySet<string>} manual
 * @param {(module: string) => boolean} [canRead]
 */
export function chapterProgress(chapter, facts, manual, canRead) {
  const states = chapter.steps.map((s) => stepState(s, facts, manual, canRead));
  const total = states.filter((s) => s !== 'locked').length;
  const done = states.filter((s) => s === 'done').length;
  return { states, done, total, complete: total > 0 && done === total };
}

/**
 * Gesamtfortschritt und der nächste offene Schritt: der erste offene Schritt im bevorzugten Kapitel (das, an dem
 * gerade gearbeitet wird), sonst der erste offene in Kapitelreihenfolge. So reißt der Faden nicht ab, wenn ein
 * früheres Kapitel noch Lücken hat.
 * @param {TutorialChapter[]} chapters
 * @param {Facts} facts
 * @param {ReadonlySet<string>} manual
 * @param {(module: string) => boolean} [canRead]
 * @param {string | null} [preferChapter]
 */
export function overallProgress(chapters, facts, manual, canRead, preferChapter = null) {
  let done = 0;
  let total = 0;
  /** @type {{ chapter: string, step: string } | null} */
  let next = null;
  for (const ch of chapters) {
    const p = chapterProgress(ch, facts, manual, canRead);
    done += p.done;
    total += p.total;
    const i = p.states.indexOf('open');
    if (i >= 0 && (!next || (ch.id === preferChapter && next.chapter !== preferChapter))) next = { chapter: ch.id, step: ch.steps[i].id };
  }
  return { done, total, next, percent: total ? Math.round((done / total) * 100) : 0 };
}

/**
 * IDs aller erledigten Schritte in Kapitelreihenfolge.
 * @param {Array<{steps: TutorialStep[]}>} chapters
 * @param {Facts} facts
 * @param {Set<string>} manual
 * @param {(mod: string) => boolean} canRead
 */
export function doneIds(chapters, facts, manual, canRead) {
  return chapters.flatMap((c) => c.steps.filter((s) => stepState(s, facts, manual, canRead) === 'done').map((s) => s.id));
}

/**
 * Schritte, die seit dem letzten Besuch erledigt wurden, in der Reihenfolge von `now`.
 * Ohne früheren Stand (erster Besuch, `prev` null) gilt nichts als neu: sonst würde alles Vorhandene gefeiert.
 * @param {string[] | null} prev
 * @param {string[]} now
 */
export function freshlyDone(prev, now) {
  if (!Array.isArray(prev)) return [];
  const before = new Set(prev);
  return now.filter((id) => !before.has(id));
}

/**
 * Kapitel beim Öffnen des Tutorials. `prefer` ist das Kapitel, an dem gerade gearbeitet wird (es bestimmt auch
 * „Als Nächstes“): das der eben beendeten Führung, sonst das erste mit frisch Erledigtem, sonst das zuletzt benutzte.
 * `current` ist das Kapitel aus der Adresse, sonst `prefer`; `null` heißt: Kapitel des nächsten offenen Schritts.
 * Unbekannte Kapitel-IDs (alte Speicherstände, Tippfehler in der Adresse) zählen nicht.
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

