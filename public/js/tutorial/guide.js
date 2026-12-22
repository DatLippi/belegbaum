// Laufende Führung aus dem Tutorial: Nach „Zeig es mir“ merkt sich der Tab den Schritt. Solange man unterwegs ist,
// steht unten eine Leiste „Zurück zum Kapitel“; sobald der Server den Schritt als erledigt meldet, wird sie grün.
// Das zuletzt benutzte Kapitel merkt sich der Browser je Benutzer, damit „Tutorial“ dort weitermacht.

const guideKey = () => `bb-tutorial:guide:v1:${scopeId()}`;
const lastKey = () => `bb-tutorial:last-chapter:v1:${scopeId()}`;

/** Fortschritt gehört zu einer Firma: Benutzer und Firma im Schlüssel, damit Haken nicht in die nächste Firma wandern. */
export function scopeId() {
  const { user, company } = window.__belegbaum || {};
  return `${user?.id ?? 'anon'}:${company?.id ?? 0}`;
}

/** `repeat`: Der Schritt war beim Start schon erledigt; die Leiste meldet ihn dann nicht noch einmal als erledigt. */
/** @typedef {{ step: string, chapter: string, repeat?: boolean }} Guide */

/** @returns {Guide | null} */
export function currentGuide() {
  try {
    const g = JSON.parse(sessionStorage.getItem(guideKey()) || 'null');
    return g && typeof g.step === 'string' && typeof g.chapter === 'string' ? { step: g.step, chapter: g.chapter, repeat: g.repeat === true } : null;
  } catch (_) {
    return null;
  }
}

/** @param {Guide} guide */
export function startGuide(guide) {
  try {
    sessionStorage.setItem(guideKey(), JSON.stringify(guide));
  } catch (_) {
    /* ohne Speicher keine Rückkehr-Leiste */
  }
  rememberChapter(guide.chapter);
}

export function endGuide() {
  try {
    sessionStorage.removeItem(guideKey());
  } catch (_) {
    /* nichts zu tun */
  }
}

/** @param {string} id */
export function rememberChapter(id) {
  try {
    localStorage.setItem(lastKey(), id);
  } catch (_) {
    /* privater Modus */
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
