// Tutorial-Fortschritt als reine Funktionen: Eingaben sind die Fakten vom Server (`GET /api/onboard/progress`),
// die von Hand abgehakten Schritte und die Rechte; kein DOM, kein Speicher. Geprüft in test/tutorialProgress.test.js.
//
// Regel: Ein Schritt mit Datenregel (`fact`) ist erledigt genau dann, wenn der Server die Zahl bzw. den Wert bestätigt;
// von Hand abhaken lässt er sich nicht. Ein Schritt ohne Datenregel ist erledigt genau dann, wenn er von Hand abgehakt
// ist. Fehlt das nötige Recht (Fakt `null` oder Modul ohne die Stufe `level`), ist der Schritt gesperrt: nie erledigt, nie gezählt.

/**
 * @typedef {{ id: string, fact?: string, min?: number, module?: string, level?: string, route: string, target?: string,
 *   then?: string, fallback?: string, field?: boolean, onUse?: boolean, needs?: { fact: string, route: string, target: string } }} TutorialStep
 * @typedef {{ id: string, bereich: string, steps: TutorialStep[] }} TutorialChapter
 * @typedef {Record<string, number | boolean | null | undefined>} Facts
 * @typedef {'done' | 'open' | 'locked'} StepState
 */

/**
 * Zustand eines Schritts.
 * @param {TutorialStep} step
 * @param {Facts} facts
 * @param {ReadonlySet<string>} manual  von Hand abgehakte Schritt-IDs
 * @param {(module: string, level: string) => boolean} [can]  Recht je Modul und Stufe (Standard: alles erlaubt)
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

/** Darf ein Schritt von Hand abgehakt werden? Nur ohne Datenregel. */
export function isManual(step) {
  return !step.fact;
}

/**
 * Fortschritt eines Kapitels: erledigte und zählbare (nicht gesperrte) Schritte.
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
 * Gesamtfortschritt und der nächste offene Schritt: der erste offene Schritt im bevorzugten Kapitel (das, an dem
 * gerade gearbeitet wird), sonst der erste offene in Kapitelreihenfolge. So reißt der Faden nicht ab, wenn ein
 * früheres Kapitel noch Lücken hat.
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
 * Der Einstieg „Deine erste Rechnung“: wenige Schritte aus verschiedenen Kapiteln als eine kurze Strecke. Ziel ist der
 * letzte Schritt mit Datenregel (die ausgestellte Rechnung). Solange es offen ist, gilt die Strecke; danach nur noch,
 * wenn sie begonnen wurde (`started`) und ausschließlich Schritte zum Abhaken fehlen. Wer schon Rechnungen
 * ausgestellt hat oder einen der Schritte nicht darf, bekommt sie nicht (`null`), ebenso bei unbekanntem Stand.
 * @param {TutorialChapter[]} chapters
 * @param {string[]} ids  Schritt-IDs in der Reihenfolge der Strecke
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
 * Ist die begonnene Strecke geschafft (alle Schritte erledigt)? Dann zeigt das Tutorial einmal den Abschluss.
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
 * Wohin „Zeig es mir“ führt: Fehlt nachweislich die Voraussetzung (`needs`, z. B. eine ausgestellte Rechnung vor der
 * Zahlung), dorthin, wo sie entsteht, mit dem Text `missing`; sonst zum Schritt selbst. Ein unbekannter Stand hält
 * niemanden auf.
 * @param {TutorialStep} step
 * @param {Facts | null} facts
 * @returns {{ route: string, target: string | undefined, text: 'show' | 'missing' }}
 */
export function spotFor(step, facts) {
  if (step.needs && facts && facts[step.needs.fact] === 0) return { route: step.needs.route, target: step.needs.target, text: 'missing' };
  return { route: step.route, target: step.target, text: 'show' };
}

/**
 * Hat die laufende Führung ihr Ziel erreicht? War der Schritt beim Start offen, genügt „erledigt“. War er schon
 * erledigt (`before` = Zahl beim Start, z. B. mit Demo-Daten), zählt nur, was seitdem dazukam.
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
 * IDs aller erledigten Schritte in Kapitelreihenfolge.
 * @param {Array<{steps: TutorialStep[]}>} chapters
 * @param {Facts} facts
 * @param {Set<string>} manual
 * @param {(mod: string, level: string) => boolean} can
 */
export function doneIds(chapters, facts, manual, can) {
  return chapters.flatMap((c) => c.steps.filter((s) => stepState(s, facts, manual, can) === 'done').map((s) => s.id));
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

