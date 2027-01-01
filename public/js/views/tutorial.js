// Tutorial (#/tutorial?ch=<chapter>): chapters with steps, progress from the company's real data
// (`GET /api/onboard/progress`) and "Zeig es mir" (open the page, highlight the target). Chapters and rules:
// public/js/tutorial/chapters.js, progress as a pure function: public/js/tutorial/progress.js. The browser remembers
// per
// user the steps ticked off by hand (only steps without a data rule). New companies first see a short track
// "Deine erste Rechnung" (MISSION); the chapters lie collapsed below it.
import { api } from '../api.js';
import { isDemo } from '../instance.js';
import { $, $$, html, icon, confirmDialog, money, date, statusBadge } from '../ui.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/tutorial.js';
import '../i18n/locales/onboard.js';
import { CHAPTERS, MISSION } from '../tutorial/chapters.js';
import { stepState, chapterProgress, overallProgress, isManual, doneIds, freshlyDone, startChapter, missionState, missionComplete, spotFor, guideDone } from '../tutorial/progress.js';
import { spotlight, startTour, showWelcomeScreen } from '../onboard.js';
import { currentGuide, startGuide, endGuide, rememberChapter, lastChapter, scopeId, missionStarted, startMission, endMission, guideBack } from '../tutorial/guide.js';

/** Detailed guide with pictures (docs/tutorial.md in the public repository). */
export const GUIDE_URL = 'https://github.com/datlippi/belegbaum/blob/main/docs/tutorial.md';

const hiddenKey = () => `bb-tutorial:sidebar-hidden:v1:${window.__belegbaum?.user?.id ?? 'anon'}`;

/** Has the user removed the tutorial from the sidebar? (help menu and dashboard still lead there) */
export function sidebarHidden() {
  if (isDemo()) return true;
  try {
    return localStorage.getItem(hiddenKey()) === '1';
  } catch (_) {
    return false;
  }
}

/** @param {boolean} hidden */
function setSidebarHidden(hidden) {
  try {
    if (hidden) localStorage.setItem(hiddenKey(), '1');
    else localStorage.removeItem(hiddenKey());
  } catch (_) {
    /* private mode */
  }
  document.dispatchEvent(new CustomEvent('bb-tutorial-sidebar'));
}

/**
 * Chapter that explains a page (first chapter with a step on the same main route), with its number.
 * For the settings the tab from the address counts.
 * @param {string} path
 */
export function chapterForPath(path) {
  const seg = path.split('/')[1];
  if (!seg || seg === 'tutorial' || seg === 'dashboard') return null;
  const tab = seg === 'settings' ? new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || 'company' : null;
  const i = CHAPTERS.findIndex((c) => c.steps.some((s) => {
    const [p, q] = s.route.split('?');
    if (p.split('/')[1] !== seg) return false;
    return tab ? new URLSearchParams(q || '').get('tab') === tab : true;
  }));
  return i >= 0 ? { id: CHAPTERS[i].id, n: i + 1 } : null;
}

const manualKey = () => `bb-tutorial:manual:v1:${scopeId()}`;

/** Steps ticked off by hand from the browser storage (without storage access: empty). @returns {Set<string>} */
export function loadManual() {
  try {
    const list = JSON.parse(localStorage.getItem(manualKey()) || '[]');
    return new Set(Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);
  } catch (_) {
    return new Set();
  }
}

/** @param {Set<string>} set */
function saveManual(set) {
  try {
    localStorage.setItem(manualKey(), JSON.stringify([...set]));
  } catch (_) {
    /* private mode: ticks last only until the page is reloaded */
  }
}

/**
 * A page reports: this action has just been used (e.g. PDF opened). Applies only to steps with `onUse`; the tick is
 * kept
 * in the browser like those set by hand. If the tour for this step is running, it has thus reached its goal.
 * @param {string} id
 */
export function stepDone(id) {
  if (!CHAPTERS.some((c) => c.steps.some((s) => s.id === id && s.onUse))) return;
  saveManual(loadManual().add(id));
  const guide = currentGuide();
  if (guide?.step === id) startGuide({ ...guide, repeat: false });
  document.dispatchEvent(new CustomEvent('bb-tutorial-progress'));
}

/** Facts loaded last; the sidebar shows the overall progress from them. */
let lastFacts = null;
/** Counts every expiry, so that a query still running does not add an old state afterwards. */
let factsVersion = 0;

/** After saving or signing out: remembered facts no longer apply. */
export function invalidateFacts() {
  factsVersion++;
  lastFacts = null;
}

/** Facts from the server; `null` on an error (then all data steps are locked and a note appears). */
export async function loadFacts() {
  const version = factsVersion;
  /** @type {Record<string, number | boolean | null> | null} */
  let facts = null;
  try {
    facts = (await api.get('/onboard/progress')).facts || {};
  } catch (_) {
    /* state unknown */
  }
  if (version === factsVersion) lastFacts = facts;
  return facts;
}

/**
 * Entry "Deine erste Rechnung" with the state of this browser; `null` if it does not apply (any more).
 * @param {Record<string, number | boolean | null> | null} facts
 * @param {Set<string>} manual
 * @param {(mod: string, level?: string) => boolean} can
 */
const mission = (facts, manual, can) => missionState(CHAPTERS, MISSION, facts, manual, can, missionStarted());

/**
 * Overall progress for sidebar and dashboard; `null` if the state is not known at the moment.
 * @param {(mod: string, level?: string) => boolean} can
 */
export async function tutorialSummary(can) {
  if (isDemo()) return null; // its steps enter data, which the demo does not allow
  const facts = lastFacts ?? (await loadFacts());
  if (!facts) return null;
  const manual = loadManual();
  const first = mission(facts, manual, can);
  const overall = overallProgress(CHAPTERS, facts, manual, can, openingChapter(facts, manual, can).prefer);
  return { ...overall, next: first?.next || overall.next, mission: !!first };
}

const seenKey = () => `bb-tutorial:seen:v1:${scopeId()}`;

/** Steps done at the last visit (`null`: never seen yet). @returns {string[] | null} */
function loadSeen() {
  try {
    const list = JSON.parse(localStorage.getItem(seenKey()) || 'null');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : null;
  } catch (_) {
    return null;
  }
}

/** @param {string[]} ids */
function saveSeen(ids) {
  try {
    localStorage.setItem(seenKey(), JSON.stringify(ids));
  } catch (_) {
    /* private mode: then there is no "newly done" message */
  }
}

/**
 * Chapter with which the tutorial opens, and chapter for "Als Nächstes". Dashboard and tutorial both calculate with
 * this, so that they name the same next step.
 * @param {Record<string, number | boolean | null> | null} facts
 * @param {Set<string>} manual
 * @param {(mod: string, level?: string) => boolean} can
 * @param {string} [query] chapter from the address
 */
function openingChapter(facts, manual, can, query) {
  const fresh = new Set(freshlyDone(loadSeen(), doneIds(CHAPTERS, facts || {}, manual, can)));
  return { ...startChapter(CHAPTERS, { query, guide: currentGuide()?.chapter, fresh, last: lastChapter() }), fresh };
}

/** The invoice issued last for the completion of the track; without an answer the document is left out. */
async function latestIssued() {
  try {
    return (await api.get('/invoices?limit=20')).data.find((i) => !['draft', 'cancelled'].includes(i.status) && !i.is_legacy && Number(i.total) > 0) || null;
  } catch (_) {
    return null;
  }
}

const stepT = (id, part) => at(`tutorial.step.${id}.${part}`);
const chT = (id, part) => at(`tutorial.ch.${id}.${part}`);

/** Square state marker of a step (filled = done). */
function marker(state, n) {
  if (state === 'done') return html`<span class="tut-mark done" aria-label="${at('tutorial.state.done')}">${icon('check')}</span>`;
  if (state === 'locked') return html`<span class="tut-mark locked" aria-label="${at('tutorial.state.locked')}">${icon('lock')}</span>`;
  return html`<span class="tut-mark open" aria-label="${at('tutorial.state.open')}">${n}</span>`;
}

/** Progress bar with its share; a screen reader reads out `label`. */
function bar(done, total, label, from = done) {
  const pct = (n) => (total ? Math.round((n / total) * 100) : 0);
  return html`<div class="tut-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}" aria-label="${label}"><span style="width:${pct(from)}%" data-to="${pct(done)}"></span></div>`;
}

export async function renderTutorial(container, ctx, query = {}) {
  /** Right per module and level (without rights information: everything); the server checks itself anyway. */
  const can = (mod, level) => (typeof ctx.can === 'function' ? ctx.can(mod, level) : true);
  let facts = await loadFacts();
  if (!container.isConnected) return; // left while loading: nothing has been seen, so nothing counts as shown
  let manual = loadManual();
  // Done since the last visit: ticks flip visibly, the bar grows from the old state
  const seen = loadSeen();
  let barFrom = seen ? seen.length : null;
  // Back in the tutorial: the tour is over. Without a chapter in the address it continues where something was last
  // done or shown; that also determines "Als Nächstes".
  const start = openingChapter(facts, manual, can, query.ch);
  const { fresh } = start;
  endGuide();
  let prefer = start.prefer;
  // Remember it, so that the dashboard then names the same next step
  if (prefer) rememberChapter(prefer);
  let current = start.current;
  let firstDraw = true;
  // Entry "Deine erste Rechnung": the chapters lie collapsed below it, unless the address names one
  let allOpen = !!start.current && !!query.ch;
  // All steps of the track done: show the completion with the finished invoice once
  let finished = missionComplete(CHAPTERS, MISSION, facts, manual, can, missionStarted());
  let receipt = finished ? await latestIssued() : null;
  if (!container.isConnected) return;
  if (finished) endMission();

  const draw = () => {
    const track = mission(facts, manual, can);
    if (track) startMission();
    const base = overallProgress(CHAPTERS, facts || {}, manual, can, prefer);
    const overall = { ...base, next: track?.next || base.next };
    if (!current) current = overall.next?.chapter || CHAPTERS[0].id;
    const chIndex = CHAPTERS.findIndex((c) => c.id === current);
    const chapter = CHAPTERS[chIndex];
    const cp = chapterProgress(chapter, facts || {}, manual, can);
    const nextStep = overall.next ? CHAPTERS.find((c) => c.id === overall.next.chapter).steps.find((s) => s.id === overall.next.step) : null;

    const chapterButtons = CHAPTERS.map((c, i) => {
      const p = chapterProgress(c, facts || {}, manual, can);
      return html`<button class="tut-ch ${c.id === current ? 'active' : ''} ${p.complete ? 'complete' : ''}" data-ch="${c.id}" data-area="${c.area}" aria-current="${c.id === current ? 'step' : 'false'}">
        <span class="tut-ch-num">${p.complete ? icon('check') : i + 1}</span>
        <span class="tut-ch-body"><span class="tut-ch-title">${chT(c.id, 'title')}</span>
          <span class="tut-ch-meta">${!facts ? '–' : p.total ? at('tutorial.chapter_progress', { done: p.done, total: p.total }) : at('tutorial.chapter_locked')}</span>
          ${bar(p.done, p.total, chT(c.id, 'title'))}</span>
      </button>`;
    });

    const freshLine = fresh.size
      ? html`<p class="tut-fresh" role="status">${icon('check')} <span>${at('tutorial.just_done', { list: [...fresh].map((id) => stepT(id, 'title')).join(' · ') })}</span></p>`
      : '';
    const missionCard = () => html`
        <section class="card tut-mission" aria-labelledby="tut-mission-title">
          <header>
            <h2 id="tut-mission-title" tabindex="-1">${at('tutorial.mission.title', { n: track.total })}</h2>
            <p class="muted">${at('tutorial.mission.lead')}</p>
            ${freshLine}
          </header>
          <ol class="tut-track">
            ${track.steps.map(({ step: s, state }, i) => {
              const isNext = track.next.step === s.id;
              return html`<li class="tut-track-step ${state} ${isNext ? 'is-next' : ''} ${fresh.has(s.id) && state === 'done' ? 'just-done' : ''}" data-mission="${s.id}" aria-current="${isNext ? 'step' : 'false'}">
                ${marker(state, i + 1)}
                <div class="tut-track-body"><h3>${stepT(s.id, 'title')}</h3>
                  ${isNext
                    ? html`<p>${stepT(s.id, 'text')}</p>
                      <span class="btn-group"><button class="btn primary" data-show="${s.id}" data-from="mission">${icon('arrow')} ${at('tutorial.show')}</button>
                      ${isManual(s) ? html`<button class="btn ghost" data-toggle="${s.id}">${icon('check')} ${at('tutorial.mark_done')}</button>` : ''}</span>`
                    : ''}</div>
              </li>`;
            })}
          </ol>
        </section>`;
    const sendOpen = facts && stepState(CHAPTERS.flatMap((c) => c.steps).find((s) => s.id === 'invoice_send'), facts, manual, can) === 'open';
    const finishCard = () => html`
        <section class="card tut-mission tut-finish" aria-labelledby="tut-mission-title">
          <header>
            <h2 id="tut-mission-title" tabindex="-1"><span class="tut-mark done" aria-hidden="true">${icon('check')}</span> ${at('tutorial.mission.done_title')}</h2>
            <p class="muted">${at('tutorial.mission.finished')}</p>
          </header>
          <div class="tut-finish-body">
            ${receipt
              ? html`<a class="tut-receipt" href="#/invoices/${receipt.id}">
                  <span class="tut-receipt-top"><strong>${receipt.number}</strong> ${statusBadge(receipt.effective_status || receipt.status)}</span>
                  <span>${receipt.client_name}</span>
                  <span class="muted">${date(receipt.invoice_date)}</span>
                  <span class="tut-receipt-total">${money(receipt.total, receipt.currency)}</span>
                </a>`
              : ''}
            <div class="tut-finish-next">
              <h3>${at('tutorial.mission.next_title')}</h3>
              <span class="btn-group">
                ${!sendOpen ? '' : receipt
                  ? html`<a class="btn primary" href="#/invoices/${receipt.id}?mail=1">${icon('mail')} ${at('tutorial.mission.next_send')}</a>`
                  : html`<button class="btn primary" data-show="invoice_send">${icon('mail')} ${at('tutorial.mission.next_send')}</button>`}
                <button class="btn" data-ch="firma">${at('tutorial.mission.next_company')}</button>
              </span>
            </div>
          </div>
        </section>`;
    const hero = () => html`
        <section class="card tut-hero">
          <div class="tut-hero-text">
            <p class="tut-lead">${at('tutorial.lead')}</p>
            <div class="tut-overall">
              <strong>${!facts ? at('tutorial.unknown_hint') : overall.total && overall.done === overall.total ? at('tutorial.overall_done') : at('tutorial.overall', { done: overall.done, total: overall.total })}</strong>
              ${facts ? html`<span class="muted nowrap">${overall.percent} %</span>` : ''}
            </div>
            ${facts ? bar(overall.done, overall.total, at('tutorial.overall', { done: overall.done, total: overall.total }), barFrom == null ? overall.done : Math.min(barFrom, overall.done)) : ''}
            ${freshLine}
            ${facts ? '' : html`<p class="tut-warn">${at('tutorial.load_failed')}</p>`}
          </div>
          <div class="tut-next">
            <div class="label">${at('tutorial.next')}</div>
            ${nextStep
              ? html`<div class="tut-next-title">${stepT(nextStep.id, 'title')}</div>
                <div class="muted tut-next-ch">${chT(overall.next.chapter, 'title')}</div>
                <button class="btn primary" data-show="${nextStep.id}">${icon('arrow')} ${at('tutorial.show')}</button>`
              : html`<div class="muted">${at('tutorial.next_none')}</div>`}
          </div>
        </section>`;
    const states = chapter.steps.map((s) => {
      const state = stepState(s, facts || {}, manual, can);
      // Progress not loaded: the state is unknown, not locked; "Zeig es mir" works all the same
      const unknown = !facts && state === 'locked' && (!s.module || can(s.module, s.level || 'read'));
      return { st: unknown ? 'open' : state, unknown };
    });
    // Only one step is expanded: the next one, otherwise the first open one of the chapter
    const nextHere = chapter.steps.findIndex((s) => s.id === overall.next?.step);
    const unfolded = nextHere >= 0 ? nextHere : states.findIndex((x) => x.st === 'open');
    const chapters = () => html`
        <div class="tut-layout">
          <nav class="tut-chapters" aria-label="${at('tutorial.chapters')}">
            ${chapterButtons}
          </nav>
          <details class="tut-ch-pick">
            <summary>${at('tutorial.chapter_n_of', { n: chIndex + 1, total: CHAPTERS.length })}: <strong>${chT(chapter.id, 'title')}</strong> <span class="muted">${at('tutorial.pick_all')}</span> ${icon('chevron')}</summary>
            <nav class="tut-chapters tut-chapters--list" aria-label="${at('tutorial.chapters')}">${chapterButtons}</nav>
          </details>

          <section class="card tut-chapter" data-area="${chapter.area}" aria-labelledby="tut-ch-title">
            <header class="tut-ch-head">
              <div class="label">${at('tutorial.chapter_n_of', { n: chIndex + 1, total: CHAPTERS.length })}${facts ? html` · ${cp.total ? at('tutorial.chapter_done', { done: cp.done, total: cp.total }) : at('tutorial.chapter_locked')}` : ''}</div>
              <h2 id="tut-ch-title" tabindex="-1">${chT(chapter.id, 'title')}</h2>
              <p class="muted">${chT(chapter.id, 'intro')}</p>
              ${states.some((x) => x.st === 'locked') ? html`<p class="tut-locked-note">${icon('lock')} <span>${at('tutorial.locked_hint')}</span></p>` : ''}
            </header>
            <ol class="tut-steps">
              ${chapter.steps.map((s, i) => {
                const { st, unknown } = states[i];
                const isNext = i === nextHere;
                return html`<li class="tut-step ${st} ${isNext ? 'is-next' : ''} ${fresh.has(s.id) && st === 'done' ? 'just-done' : ''}" data-step="${s.id}">
                  ${marker(st, i + 1)}
                  ${st === 'locked' ? html`<h3>${stepT(s.id, 'title')}</h3>` : html`<details class="tut-step-body" ${i === unfolded ? 'open' : ''}>
                    <summary><h3>${stepT(s.id, 'title')} ${isNext ? html`<span class="badge sent">${at('tutorial.next')}</span>` : ''}</h3> ${icon('chevron')}</summary>
                    <p>${stepT(s.id, 'text')}</p>
                    <div class="tut-step-foot">
                      <span class="muted tut-hint">${unknown ? at('tutorial.unknown_hint') : s.onUse ? at('tutorial.use_hint') : isManual(s) ? at('tutorial.manual_hint') : at('tutorial.auto_hint')}</span>
                      <span class="btn-group">
                        ${isManual(s)
                          ? html`<button class="btn sm ghost" data-toggle="${s.id}">${st === 'done' ? at('tutorial.mark_open') : html`${icon('check')} ${at('tutorial.mark_done')}`}</button>`
                          : ''}
                        <button class="btn sm" data-show="${s.id}">${icon('arrow')} ${at('tutorial.show')}</button>
                      </span>
                    </div>
                  </details>`}
                </li>`;
              })}
            </ol>
            <footer class="tut-ch-foot">
              ${chIndex > 0 ? html`<button class="btn ghost" data-ch="${CHAPTERS[chIndex - 1].id}">${icon('back')} ${chT(CHAPTERS[chIndex - 1].id, 'title')}</button>` : html`<span></span>`}
              ${chIndex < CHAPTERS.length - 1 ? html`<button class="btn" data-ch="${CHAPTERS[chIndex + 1].id}">${chT(CHAPTERS[chIndex + 1].id, 'title')} ${icon('arrow')}</button>` : ''}
            </footer>
          </section>
        </div>`;

    container.innerHTML = html`
      <div class="tutorial">
        ${track
          ? html`${missionCard()}
            <details class="tut-all" ${allOpen ? 'open' : ''}>
              <summary>${at('tutorial.mission.all', { n: CHAPTERS.length })} <span class="muted">${at('tutorial.overall', { done: overall.done, total: overall.total })}</span> ${icon('chevron')}</summary>
              ${chapters()}
            </details>`
          : html`${finished ? finishCard() : hero()}${chapters()}`}

        <div class="tut-tools">
          <a class="btn ghost sm" href="${GUIDE_URL}" target="_blank" rel="noopener">${icon('external-link')} ${at('tutorial.guide_link')}</a>
          <button class="btn ghost sm" data-tour>${icon('play')} ${at('onboard.tour.title')}</button>
          <button class="btn ghost sm" data-welcome>${at('onboard.welcome.reopen')}</button>
          <button class="btn ghost sm" id="tut-refresh">${icon('refresh')} ${at('tutorial.refresh')}</button>
          <button class="btn ghost sm" id="tut-sidebar">${sidebarHidden() ? at('tutorial.sidebar_show') : at('tutorial.sidebar_hide')}</button>
          <button class="btn ghost sm tut-reset" id="tut-reset">${at('tutorial.reset')}</button>
        </div>
      </div>`;

    $$('[data-ch]', container).forEach((b) => {
      b.onclick = () => {
        current = b.dataset.ch;
        prefer = current; // "Als Nächstes" follows the selected chapter
        rememberChapter(current);
        history.replaceState(null, '', `#/tutorial?ch=${current}`);
        draw();
        $('.tut-chapter', container)?.scrollIntoView({ block: 'nearest' });
        // Redrawn: keyboard and screen reader continue at the selected chapter
        $('#tut-ch-title', container)?.focus({ preventScroll: true });
      };
    });
    $$('[data-toggle]', container).forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.toggle;
        const next = new Set(manual);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        manual = next;
        saveManual(manual);
        if (track && missionComplete(CHAPTERS, MISSION, facts, manual, can, true)) {
          finished = true;
          receipt = await latestIssued();
          if (!container.isConnected) return; // the next visit shows the completion
          endMission();
        }
        draw();
        (track ? $('#tut-mission-title', container) : $(`[data-step="${id}"] summary`, container) || $('#tut-ch-title', container))?.focus({ preventScroll: true });
        document.dispatchEvent(new CustomEvent('bb-tutorial-progress'));
      };
    });
    const all = $('.tut-all', container);
    if (all) all.ontoggle = () => { allOpen = all.open; };
    $('[data-tour]', container).onclick = () => startTour();
    $('[data-welcome]', container).onclick = () => showWelcomeScreen(async () => {
      facts = await loadFacts();
      draw();
    });
    $$('[data-show]', container).forEach((b) => {
      b.onclick = () => {
        showStep(b.dataset.show, { facts, manual, can, fromMission: b.dataset.from === 'mission' });
      };
    });
    $('#tut-refresh', container).onclick = async () => {
      facts = await loadFacts();
      draw();
      document.dispatchEvent(new CustomEvent('bb-tutorial-progress'));
    };
    $('#tut-sidebar', container).onclick = () => {
      setSidebarHidden(!sidebarHidden());
      draw();
    };
    $('#tut-reset', container).onclick = async () => {
      if (!(await confirmDialog(at('tutorial.reset_confirm'), { danger: false, okLabel: at('tutorial.reset') }))) return;
      manual = new Set();
      saveManual(manual);
      draw();
      document.dispatchEvent(new CustomEvent('bb-tutorial-progress'));
    };
    // Move the bar to the new state after drawing (CSS transition), after that the new state counts as seen
    const grow = () => $$('.tut-bar > span[data-to]', container).forEach((el) => { el.style.width = `${el.dataset.to}%`; });
    // Without animation frames (older environments, jsdom) go to the new state at once
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(grow));
    else grow();
    // On return scroll to the first step freshly done, so that the tick can be seen flipping
    const justDone = firstDraw && !finished ? $(track && !allOpen ? '.tut-track-step.just-done' : '.tut-step.just-done', container) : null;
    if (justDone && typeof justDone.scrollIntoView === 'function') {
      const calm = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      justDone.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
    }
    if (firstDraw && finished) window.scrollTo?.(0, 0); // Show the completion from the top, not at the old position
    // Link to a chapter while the entry is still at the top: bring the chapter into view
    if (firstDraw && track && allOpen && !justDone) $('.tut-chapter', container)?.scrollIntoView?.({ block: 'start' });
    firstDraw = false;
    barFrom = null;
    if (facts) saveSeen(doneIds(CHAPTERS, facts || {}, manual, can));
  };
  draw();
}

/**
 * "Zeig es mir": remember the step, open its page and highlight the target. If the button of the step is already on the
 * open page (the draft just saved has "Ausstellen"), the highlight goes there without the way through the list.
 * @param {string | undefined} id
 * @param {{ facts: Record<string, number | boolean | null> | null, manual: Set<string>, can: (mod: string, level?: string) => boolean, fromMission: boolean }} o
 */
function showStep(id, { facts, manual, can, fromMission }) {
  const found = CHAPTERS.flatMap((c) => c.steps.map((s) => ({ c, s }))).find(({ s }) => s.id === id);
  if (!found) return;
  const before = found.s.fact ? facts?.[found.s.fact] : null;
  /** @type {import('../tutorial/guide.js').Guide} */
  const guide = {
    step: found.s.id,
    chapter: found.c.id,
    repeat: stepState(found.s, facts || {}, manual, can) === 'done',
    before: typeof before === 'number' ? before : null,
    mission: fromMission,
  };
  startGuide(guide);
  const title = stepT(found.s.id, 'title');
  const backHash = guideBack(guide);
  const open = location.hash.slice(1).split('?')[0];
  if (found.s.then && open.startsWith(`${found.s.route}/`) && $('#view')?.querySelector(found.s.then)) {
    void spotlight({ route: location.hash.slice(1), target: found.s.then, title, text: stepT(found.s.id, 'then'), backHash });
    return;
  }
  const spot = spotFor(found.s, facts);
  void spotlight({
    route: spot.route,
    target: spot.target,
    field: !!found.s.field && spot.text === 'show',
    title,
    text: stepT(found.s.id, spot.text),
    ...(found.s.then ? { then: { target: found.s.then, text: stepT(found.s.id, 'then') } } : {}),
    ...(found.s.fallback ? { fallback: { target: found.s.fallback, text: stepT(found.s.id, 'missing') } } : {}),
    backHash,
  });
}

/**
 * Bar at the bottom during a tour from the tutorial ("Zeig es mir"): names the step and leads back to the tutorial.
 * While the highlight is open, it stays hidden (CSS): there is only ever one way back.
 * When the server reports the step as done, it turns green; on the track "Deine erste Rechnung" its button then leads
 * straight to the next step. In the tutorial itself it disappears.
 * @param {string} path current route
 * @param {(mod: string, level?: string) => boolean} can
 */
export async function updateGuidePill(path, can) {
  const guide = currentGuide();
  let pill = document.getElementById('guide-pill');
  const found = guide && CHAPTERS.find((c) => c.id === guide.chapter)?.steps.find((s) => s.id === guide.step);
  if (!guide || !found || path === '/tutorial') {
    pill?.remove();
    return;
  }
  const facts = await loadFacts();
  if (currentGuide()?.step !== guide.step) return; // ended in the meantime
  const manual = loadManual();
  const done = guideDone(found, facts, manual, can, guide);
  const next = done && guide.mission ? mission(facts, manual, can)?.next?.step : undefined;
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'guide-pill';
    pill.setAttribute('role', 'status');
    document.body.appendChild(pill);
  }
  // Rewrite only on a change: `role=status` would otherwise be read out every time
  const shown = `${guide.step}:${done}:${next || ''}:${document.documentElement.lang}`;
  if (pill.dataset.shown === shown) return;
  pill.dataset.shown = shown;
  pill.className = `guide-pill${done ? ' done' : ''}`;
  pill.innerHTML = String(html`${icon(done ? 'check' : 'map')}
    <span class="guide-pill-text"><strong>${done ? at('tutorial.guide.done', { step: stepT(found.id, 'title') }) : stepT(found.id, 'title')}</strong>
      <span>${chT(guide.chapter, 'title')}</span></span>
    ${next
      ? html`<button type="button" class="btn sm primary" data-next aria-label="${at('tutorial.guide.next', { step: stepT(next, 'title') })}"><span class="guide-pill-back">${at('tutorial.guide.next', { step: stepT(next, 'title') })}</span><span class="guide-pill-short">${at('tutorial.guide.next_short')}</span> ${icon('arrow')}</button>`
      : html`<a class="btn sm${done ? ' primary' : ''}" href="${guideBack(guide)}" aria-label="${at('tutorial.back')}">${icon('back')} <span class="guide-pill-back">${at('tutorial.back')}</span><span class="guide-pill-short">${at('tutorial.title')}</span></a>`}
    <button type="button" class="guide-pill-close" aria-label="${at('tutorial.guide.close')}">×</button>`);
  const nextBtn = /** @type {HTMLButtonElement | null} */ (pill.querySelector('[data-next]'));
  if (nextBtn) nextBtn.onclick = () => {
    showStep(next, { facts, manual: loadManual(), can, fromMission: true });
    void updateGuidePill(path, can);
  };
  /** @type {HTMLButtonElement} */ (pill.querySelector('.guide-pill-close')).onclick = () => {
    endGuide();
    pill?.remove();
  };
}
