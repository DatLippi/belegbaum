// Onboarding: welcome screen, tooltips, tour, demo data.
import { api } from './api.js';
import { html, toast, openModal } from './ui.js';
import { at } from './i18n/admin.js';
import './i18n/locales/onboard.js';
import './i18n/locales/common.js';

/** Factory `driver()` from driver.js, set after the first loading. @type {any} */
let createDriver;

/** @type {string | null} */
let currentUserId = null;

/** Onboarding state loaded last (for the sample data buttons in empty views). */
let lastStatus = { welcome_seen: false, demo_data_loaded: false, demo_allowed: false };

/** Keys in LocalStorage: bb-onboard:{type}:v1:{userId} */
function key(type) {
  return `bb-onboard:${type}:v1:${currentUserId}`;
}

/** Checks whether a flag is set (without storage access, e.g. private mode: not seen). */
function seen(type) {
  try {
    return localStorage.getItem(key(type)) === '1';
  } catch (_) {
    return false;
  }
}

/** Sets a flag (without storage access it applies only to this session – the server remembers the welcome screen). */
function mark(type) {
  try {
    localStorage.setItem(key(type), '1');
  } catch (_) {
    /* private mode or the like */
  }
}

/** Checks whether the welcome screen has been seen (localStorage + server). */
export function seenWelcome() {
  return seen('welcome');
}

/** Loads the onboarding state from the server. */
export async function loadOnboardStatus(userId) {
  currentUserId = String(userId);
  try {
    // The endpoint answers without a `data` envelope: { welcome_seen, demo_data_loaded, demo_allowed }
    const res = await api.get('/onboard/status');
    lastStatus = res;
    // Already seen on another device: do not show it here again
    if (res.welcome_seen) mark('welcome');
    return res;
  } catch {
    return { welcome_seen: false, demo_data_loaded: false, demo_allowed: false };
  }
}

/**
 * Button "Beispieldaten laden" for empty views – only for owners and admins (as on the server).
 * Use it only where the sample data creates something: clients, products, invoices, expenses.
 * @param {'client' | 'product' | 'invoice' | 'expense'} kind
 */
export function demoButton(kind) {
  return lastStatus.demo_allowed ? html`<button class="btn ghost" data-demo="${kind}">${at('onboard.demo.load')}</button>` : '';
}

/**
 * Clicks on `[data-demo]` (see demoButton) load the sample data; then `onLoaded` redraws the view.
 * @param {() => void} onLoaded
 */
export function initDemoButtons(onLoaded) {
  document.addEventListener('click', async (e) => {
    const btn = e.target instanceof Element ? /** @type {HTMLButtonElement | null} */ (e.target.closest('[data-demo]')) : null;
    if (!btn) return;
    btn.disabled = true;
    try {
      await api.post('/onboard/demo-data');
      lastStatus = { ...lastStatus, demo_data_loaded: true };
      toast(at('onboard.toast.demo_loaded'), 'success');
      onLoaded();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });
}

/**
 * Shows the welcome screen (modal). `onDone(true)` after "Tutorial starten" (app.js then opens the tutorial),
 * `onDone(false)` after "Später erkunden".
 * @param {(started: boolean) => void} [onDone]
 */
export async function showWelcomeScreen(onDone) {
  const draw = (withDemo, demoAllowed) => {
    const modal = openModal({
      title: at('onboard.welcome.title'),
      bodyHtml: html`
        <div class="onboard-welcome">
          <p class="muted">${at('onboard.welcome.subtitle')}</p>
          <ol class="onboard-steps">
            <li>${at('onboard.welcome.step1')}</li>
            <li>${at('onboard.welcome.step2')}</li>
            <li>${at('onboard.welcome.step3')}</li>
            <li>${at('onboard.welcome.step4')}</li>
            <li>${at('onboard.welcome.step5')}</li>
          </ol>
          <p class="muted">${at('onboard.welcome.after')}</p>
          ${demoAllowed
            ? html`<label class="onboard-demo">
                <input type="checkbox" id="onboard-demo" ${withDemo ? 'checked' : ''}>
                <span>${at('onboard.welcome.demo_label')}</span>
              </label>`
            : ''}
        </div>
      `,
      footerHtml: html`
        <button class="btn ghost" data-skip>${at('onboard.welcome.cta_skip')}</button>
        <button class="btn primary" data-start>${at('onboard.welcome.cta_start')}</button>
      `,
      wide: true,
    });

    const startBtn = /** @type {HTMLButtonElement} */ (modal.el.querySelector('[data-start]'));
    const skipBtn = /** @type {HTMLButtonElement} */ (modal.el.querySelector('[data-skip]'));
    const demoCheck = /** @type {HTMLInputElement|null} */ (modal.el.querySelector('#onboard-demo'));

    startBtn.onclick = async () => {
      startBtn.disabled = true;
      try {
        // Set the server flag
        await api.post('/onboard/welcome');
        // load demo data if wanted
        if (demoCheck?.checked) {
          await api.post('/onboard/demo-data');
          toast(at('onboard.toast.demo_loaded'), 'success');
        }
        mark('welcome');
        modal.close();
        // It continues in the tutorial (app.js); a success message about it would only cover the header
        onDone?.(true);
      } catch (err) {
        toast(err.message, 'error');
        startBtn.disabled = false;
      }
    };

    skipBtn.onclick = async () => {
      await api.post('/onboard/welcome');
      mark('welcome');
      modal.close();
      onDone?.(false);
    };
  };

  // check whether demo data is already loaded
  const status = await loadOnboardStatus(currentUserId);
  draw(status.demo_data_loaded, status.demo_allowed);
}

/** Waiting time before an info box closes after leaving: time to move the mouse to the box (to the ×). */
const TIP_HIDE_DELAY_MS = 200;

/** Closes the info box currently open; at most one is open at any time. @type {(() => void) | null} */
let closeOpenTip = null;

/**
 * Registers a tooltip for a feature.
 * The info box appears when hovering over or focusing the target and closes on leaving (with a short grace period while
 * the mouse moves to the box), on a click outside, Esc, scrolling and page change. The × hides it for good.
 * @param {string} feature name of the feature (marker `tooltip:<feature>` in the browser storage)
 * @param {{ selector: string, textKey: string, position?: 'top'|'bottom', offset?: number }} options
 *   `textKey` is a dictionary key; the text is resolved via `at()` when displayed.
 */
export function registerTooltip(feature, options) {
  const { selector, textKey, position = 'top', offset = 8 } = options;
  if (seen(`tooltip:${feature}`)) return;

  const target = /** @type {HTMLElement | null} */ (document.querySelector(selector));
  // Every view calls initCoreTooltips() again: attach to an element only once
  if (!target || target.dataset.onboardTip) return;
  target.dataset.onboardTip = feature;

  /** @type {HTMLDivElement | null} */
  let tip = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hideTimer;
  /** The mouse is on the box: then neither leaving the target nor its loss of focus (click on the ×) closes it. */
  let overTip = false;

  const cancelHide = () => clearTimeout(hideTimer);
  const scheduleHide = () => {
    cancelHide();
    hideTimer = setTimeout(() => overTip || close(), TIP_HIDE_DELAY_MS);
  };
  const onClickOutside = (/** @type {MouseEvent} */ e) => {
    const t = /** @type {Node} */ (e.target);
    if (tip && !tip.contains(t) && !target.contains(t)) close();
  };
  const onEsc = (/** @type {KeyboardEvent} */ e) => {
    if (e.key === 'Escape') close();
  };

  function close() {
    cancelHide();
    if (!tip) return;
    tip.remove();
    tip = null;
    overTip = false;
    if (closeOpenTip === close) closeOpenTip = null;
    document.removeEventListener('click', onClickOutside);
    document.removeEventListener('keydown', onEsc);
    window.removeEventListener('scroll', close, true);
    window.removeEventListener('hashchange', close);
  }

  const show = () => {
    cancelHide();
    if (tip || seen(`tooltip:${feature}`) || !target.isConnected) return;
    closeOpenTip?.();
    const el = document.createElement('div');
    el.className = `onboard-tooltip onboard-tooltip--${position}`;
    el.setAttribute('role', 'tooltip');
    el.dataset.feature = feature;
    el.innerHTML = String(html`
      <div class="onboard-tooltip-content">${at(textKey)}</div>
      <div class="onboard-tooltip-arrow"></div>
      <button class="onboard-tooltip-dismiss" aria-label="${at('common.action.close')}">×</button>
    `);
    document.body.appendChild(el);
    positionTooltip(el, target, offset);
    tip = el;
    closeOpenTip = close;

    /** @type {HTMLButtonElement | null} */
    const dismissBtn = el.querySelector('.onboard-tooltip-dismiss');
    if (dismissBtn) {
      dismissBtn.onclick = () => {
        mark(`tooltip:${feature}`);
        close();
      };
    }
    el.addEventListener('mouseenter', () => {
      overTip = true;
      cancelHide();
    });
    el.addEventListener('mouseleave', () => {
      overTip = false;
      scheduleHide();
    });
    setTimeout(() => tip === el && document.addEventListener('click', onClickOutside), 0);
    document.addEventListener('keydown', onEsc);
    // The box is fixed in the window: scrolling (also in the sidebar) and page changes would otherwise leave it
    // misplaced
    window.addEventListener('scroll', close, true);
    window.addEventListener('hashchange', close);
  };

  target.addEventListener('mouseenter', show);
  target.addEventListener('focus', show);
  target.addEventListener('mouseleave', scheduleHide);
  // Keyboard: if the focus moves on (not into the box), the box closes at once instead of with a delay
  target.addEventListener('blur', (e) => {
    const next = /** @type {Node | null} */ (e.relatedTarget);
    if (next && tip && !tip.contains(next)) close();
    else scheduleHide();
  });
}

/** Positions the info box at the target (`position: fixed`, so window coordinates without a scroll offset). */
function positionTooltip(tip, target, offset) {
  const rect = target.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();

  // Default: top
  let top = rect.top - tipRect.height - offset;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;

  // viewport correction
  if (left < 8) left = 8;
  if (left + tipRect.width > window.innerWidth - 8) left = window.innerWidth - tipRect.width - 8;
  if (top < 8) {
    top = rect.bottom + offset;
    tip.classList.remove('onboard-tooltip--top');
    tip.classList.add('onboard-tooltip--bottom');
  }

  tip.style.top = `${top}px`;
  tip.style.left = `${left}px`;
}

/** Waits briefly until an element is in the DOM (e.g. after switching to the dashboard). */
async function waitFor(selector, timeoutMs = 3000) {
  const until = Date.now() + timeoutMs;
  while (!document.querySelector(selector) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** First visible element for a selector list (comma = alternatives, in the given order). */
function firstVisible(selectorList) {
  for (const sel of selectorList.split(',').map((s) => s.trim()).filter(Boolean)) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return /** @type {HTMLElement} */ (el);
    }
  }
  return null;
}

/**
 * First empty input field of the selector list, otherwise the first visible one; with its label (enclosing `.field`).
 */
function firstField(selectorList) {
  const all = [...document.querySelectorAll(selectorList)].filter((el) => el.getClientRects().length);
  const empty = all.find((el) => el instanceof HTMLInputElement && !['checkbox', 'file'].includes(el.type) && !el.value.trim());
  const el = empty || firstVisible(selectorList);
  return /** @type {HTMLElement | null} */ (el?.closest('.field') || el);
}

/**
 * Loads driver.js 1.x from `public/vendor/` (see the README there) once.
 * @returns {Promise<any>} factory `driver()` or `null` if the script does not load
 */
async function ensureDriver() {
  if (createDriver) return createDriver;
  try {
    loadStyle('/vendor/driver.css');
    await loadScript('/vendor/driver.js.iife.js');
  } catch (_) {
    /* network error: reported as failed below */
  }
  createDriver = /** @type {any} */ (window).driver?.js?.driver || null;
  if (!createDriver) toast(at('onboard.toast.tour_failed'), 'error');
  return createDriver;
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not([type="hidden"]):not(:disabled), select, textarea';

/**
 * No room beside the target (phone in landscape, very tall target): the explanation is then a narrow strip at the
 * bottom, the target moves below the header.
 * @param {HTMLElement} el
 */
function dockSpot(el) {
  return window.innerHeight <= 500 || (window.innerWidth <= 700 && el.getBoundingClientRect().height > window.innerHeight * 0.45);
}

/** Has the user opened a dialog? The highlight would lie over it and block it. */
const dialogOpen = () => !!document.querySelector('#modal-root .modal-overlay');

/** How long after the view is drawn a list may still be loading before the substitute target applies. */
const LIST_GRACE_MS = 900;

/**
 * "Zeig es mir" from the tutorial: opens the page of the step, waits until the target is visible and highlights it with
 * an explanation. If the target is missing (empty list, missing right), the explanation appears centred with a note.
 * The button of the explanation leads back to the tutorial; × only closes.
 * `fallback`: another target if the list has no suitable document (e.g. "Neue Rechnung"), with its own text.
 * `then`: if the user then opens an entry of the list, the highlight moves there to the button of the task.
 * `field`: the target is an input field; the first empty one of the list is highlighted.
 * @param {{ route: string, target?: string, field?: boolean, title: string, text: string, backHash: string,
 *   fallback?: { target: string, text: string }, then?: { target: string, text: string }, quiet?: boolean }} spot
 *   `quiet`: show nothing without a target
 * @returns {Promise<boolean>} whether the target was found
 */
export async function spotlight({ route, target, field = false, title, text, backHash, fallback, then, quiet = false }) {
  // Open the page first: without the library there is no highlight, but the user is at least in the right place
  const wanted = '#' + route;
  if (location.hash !== wanted) location.hash = wanted;
  const factory = await ensureDriver();
  if (!factory) return false;
  const path = route.split('?')[0];
  let el = null;
  let drawnAt = 0;
  const until = Date.now() + 4000;
  while (target && !el && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 80));
    if (location.hash !== wanted) return false; // gone elsewhere in the meantime
    // Search only once the view of the route has been drawn completely (app.js then sets `data-path`)
    if (document.querySelector('#view')?.getAttribute('data-path') !== path) continue;
    if (dialogOpen()) return false; // already at work: no highlight any more
    drawnAt = drawnAt || Date.now();
    el = field ? firstField(target) : firstVisible(target);
    // The list loads after the view; only then is it certain that the suitable document is missing
    if (!el && fallback && Date.now() - drawnAt > LIST_GRACE_MS) {
      el = firstVisible(fallback.target);
      if (el) { text = fallback.text; then = undefined; }
    }
  }
  if (!el && quiet) return false;
  let dock = false;
  if (el) {
    // Bring the target to the middle, so that the explanation has room beside it and does not move over the sidebar
    dock = dockSpot(el);
    el.scrollIntoView({ block: dock ? 'start' : 'center', inline: 'nearest' });
    // Row of a wide list: show it at the start (number), not shifted sideways
    const wrap = el.matches('tr') ? el.closest('.table-wrap') : null;
    if (wrap) wrap.scrollLeft = 0;
    await new Promise((r) => setTimeout(r, 150));
    if (location.hash !== wanted) return false;
  }
  if (dialogOpen()) return false;
  const d = factory({
    animate: true,
    overlayOpacity: 0.55,
    allowClose: true,
    showButtons: ['next', 'close'],
    doneBtnText: at('tutorial.back'),
    closeBtnLabel: at('common.action.close'),
    popoverClass: `bb-spotlight${dock ? ' bb-spotlight--dock' : ''}`,
    steps: [{
      ...(el ? { element: el } : {}),
      popover: { title, description: el ? text : `${text} ${at('tutorial.not_found')}`, side: 'bottom', align: 'start' },
    }],
    onNextClick: (_el, _step, { driver }) => {
      driver.destroy();
      location.hash = backHash;
    },
    onDestroyStarted: (_el, _step, { driver }) => {
      driver.destroy();
      // Esc or ×: the focus goes to the target shown, otherwise it would be back at the top of the page
      const goal = /** @type {HTMLElement | null | undefined} */ (el?.matches(FOCUSABLE) ? el : el?.querySelector(FOCUSABLE));
      setTimeout(() => goal?.isConnected && goal.focus({ preventScroll: true }), 0);
    },
    onDestroyed: () => {
      window.removeEventListener('hashchange', leave);
      el?.removeEventListener('click', handOver, true);
      el?.removeEventListener('focusin', handOver, true);
      dialogs.disconnect();
    },
  });
  // When the user leaves the page (back button, link), the highlight no longer belongs there
  function leave() { if (location.hash !== wanted) d.destroy(); }
  window.addEventListener('hashchange', leave);
  // If the user touches the target or a dialog opens, the highlight releases the page: otherwise driver.js blocks
  // everything outside the target, including the form just opened
  /** @param {Event} e */
  function handOver(e) {
    const touched = e.type === 'focusin' ? /** @type {HTMLElement} */ (e.target) : null;
    d.destroy();
    if (touched) setTimeout(() => touched.focus(), 0); // driver.js returns the focus to the previous position
  }
  const dialogs = new MutationObserver((list) => { if (list.some((m) => m.addedNodes.length)) d.destroy(); });
  el?.addEventListener('click', handOver, true);
  el?.addEventListener('focusin', handOver, true);
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot) dialogs.observe(modalRoot, { childList: true });
  if (then && el) {
    const next = then;
    window.addEventListener('hashchange', () => {
      const opened = location.hash.slice(1);
      if (opened.startsWith(`${path}/`) && /\/\d+$/.test(opened)) spotlight({ route: opened, ...next, title, backHash, quiet: true });
    }, { once: true });
  }
  d.drive();
  return !!el;
}

/**
 * Starts the guided tour (driver.js 1.x from `public/vendor/`, see the README there).
 * The tour runs on the dashboard, because all steps have a target there.
 */
export async function startTour() {
  if (!(await ensureDriver())) return;
  if (!location.hash.startsWith('#/dashboard')) location.hash = '#/dashboard';
  await waitFor('#view .card');
  const tour = createDriver({
    animate: true,
    overlayOpacity: 0.55,
    showProgress: true,
    progressText: '{{current}} / {{total}}',
    nextBtnText: at('onboard.tour.cta_next'),
    prevBtnText: at('onboard.tour.cta_prev'),
    doneBtnText: at('onboard.tour.cta_done'),
    closeBtnLabel: at('common.action.close'),
    allowClose: true,
    steps: [
      { element: '.sidebar', popover: { title: at('onboard.tour.step1_title'), description: at('onboard.tour.step1_text'), side: 'right' } },
      { element: '.topbar', popover: { title: at('onboard.tour.step2_title'), description: at('onboard.tour.step2_text'), side: 'bottom' } },
      { element: '#view a[href="#/invoices/new"]', popover: { title: at('onboard.tour.step3_title'), description: at('onboard.tour.step3_text'), side: 'bottom' } },
      { element: () => document.querySelector('.kpi')?.parentElement, popover: { title: at('onboard.tour.step4_title'), description: at('onboard.tour.step4_text'), side: 'bottom' } },
      { element: '.sidebar a[href="#/settings"]', popover: { title: at('onboard.tour.step5_title'), description: at('onboard.tour.step5_text'), side: 'right' } },
    ],
    // With a custom onDestroyStarted driver.js ends the tour only after destroy()
    onDestroyStarted: (_el, _step, { driver }) => {
      mark('tour');
      driver.destroy();
      toast(at('onboard.toast.tour_done'), 'success');
    },
  });
  tour.drive();
}

/** Loads a stylesheet once. */
function loadStyle(href) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

/** Loads a script dynamically. */
function loadScript(src) {
  /** @type {Promise<void>} */
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

/**
 * Core tooltips: feature name (marker in the browser storage, unchanged since the first version), target selector,
 * dictionary key. The text is fetched via `at()` only when displayed, so that a language change takes effect.
 * @type {ReadonlyArray<[string, string, string]>}
 */
const CORE_TOOLTIPS = [
  ['invoice-create', '[data-href="#/invoices/new"], a[href="#/invoices/new"]', 'onboard.tooltip.invoice_create'],
  ['einvoice', '[name="einvoice"]', 'onboard.tooltip.einvoice'],
  ['period-lock', '[name="lock_date"]', 'onboard.tooltip.period_lock'],
  ['bank-import', '[data-href="#/banks"], a[href="#/banks"]', 'onboard.tooltip.bank_import'],
  ['dunning', '[data-href="#/dunning"], a[href="#/dunning"]', 'onboard.tooltip.dunning'],
  ['projects', '[data-href="#/projects"], a[href="#/projects"]', 'onboard.tooltip.projects'],
  ['expenses', '[data-href="#/expenses"], a[href="#/expenses"]', 'onboard.tooltip.expenses'],
  ['reports', '[data-href="#/reports"], a[href="#/reports"]', 'onboard.tooltip.reports'],
];

/** Initialises tooltips for core features. */
export function initCoreTooltips() {
  for (const [feature, selector, textKey] of CORE_TOOLTIPS) {
    registerTooltip(feature, { selector, textKey });
  }
}
