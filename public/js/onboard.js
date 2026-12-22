// Onboarding: Willkommens-Screen, Tooltips, Tour, Demo-Daten.
import { api } from './api.js';
import { html, toast, openModal } from './ui.js';
import { at } from './i18n/admin.js';
import './i18n/locales/onboard.js';
import './i18n/locales/common.js';

/** Fabrik `driver()` aus driver.js, nach dem ersten Laden gesetzt. @type {any} */
let createDriver;

/** @type {string | null} */
let currentUserId = null;

/** Zuletzt geladener Onboarding-Status (für die Beispieldaten-Knöpfe in leeren Ansichten). */
let lastStatus = { welcome_seen: false, demo_data_loaded: false, demo_allowed: false };

/** Keys im LocalStorage: bb-onboard:{type}:v1:{userId} */
function key(type) {
  return `bb-onboard:${type}:v1:${currentUserId}`;
}

/** Prüft, ob ein Flag gesetzt ist (ohne Speicherzugriff, z. B. privater Modus: nicht gesehen). */
function seen(type) {
  try {
    return localStorage.getItem(key(type)) === '1';
  } catch (_) {
    return false;
  }
}

/** Setzt ein Flag (ohne Speicherzugriff gilt es nur für diese Sitzung – der Server merkt sich den Welcome-Screen). */
function mark(type) {
  try {
    localStorage.setItem(key(type), '1');
  } catch (_) {
    /* privater Modus o. Ä. */
  }
}

/** Prüft, ob Welcome-Screen schon gesehen (localStorage + Server). */
export function seenWelcome() {
  return seen('welcome');
}

/** Lädt Onboarding-Status vom Server. */
export async function loadOnboardStatus(userId) {
  currentUserId = String(userId);
  try {
    // Der Endpunkt antwortet ohne `data`-Hülle: { welcome_seen, demo_data_loaded, demo_allowed }
    const res = await api.get('/onboard/status');
    lastStatus = res;
    // Schon auf einem anderen Gerät gesehen: hier nicht noch einmal zeigen
    if (res.welcome_seen) mark('welcome');
    return res;
  } catch {
    return { welcome_seen: false, demo_data_loaded: false, demo_allowed: false };
  }
}

/**
 * Knopf „Beispieldaten laden“ für leere Ansichten – nur für Eigentümer und Admins (wie der Server).
 * Nur dort einsetzen, wo die Beispieldaten etwas anlegen: Kunden, Produkte, Rechnungen, Ausgaben.
 * @param {'client' | 'product' | 'invoice' | 'expense'} kind
 */
export function demoButton(kind) {
  return lastStatus.demo_allowed ? html`<button class="btn ghost" data-demo="${kind}">${at('onboard.demo.load')}</button>` : '';
}

/**
 * Klicks auf `[data-demo]` (siehe demoButton) laden die Beispieldaten; danach zeichnet `onLoaded` die Ansicht neu.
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
 * Zeigt den Willkommens-Screen (Modal). `onDone(true)` nach „Tutorial starten“ (app.js öffnet dann das Tutorial),
 * `onDone(false)` nach „Später erkunden“.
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
        // Server-Flag setzen
        await api.post('/onboard/welcome');
        // Demo-Daten laden falls gewünscht
        if (demoCheck?.checked) {
          await api.post('/onboard/demo-data');
          toast(at('onboard.toast.demo_loaded'), 'success');
        }
        mark('welcome');
        modal.close();
        // Weiter geht es im Tutorial (app.js); eine Erfolgsmeldung darüber würde nur die Kopfzeile verdecken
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

  // Prüfen ob Demo-Daten schon geladen sind
  const status = await loadOnboardStatus(currentUserId);
  draw(status.demo_data_loaded, status.demo_allowed);
}

/** Wartezeit, bevor eine Infobox nach dem Verlassen schließt: Zeit, um mit der Maus auf die Box (zum ×) zu wechseln. */
const TIP_HIDE_DELAY_MS = 200;

/** Schließt die gerade offene Infobox; es ist immer höchstens eine offen. @type {(() => void) | null} */
let closeOpenTip = null;

/**
 * Registriert einen Tooltip für ein Feature.
 * Die Infobox erscheint beim Überfahren oder Fokussieren des Ziels und schließt beim Verlassen (mit kurzer Gnadenfrist,
 * solange die Maus auf die Box wechselt), bei Klick außerhalb, Esc, Scrollen und Seitenwechsel. Das × blendet sie für
 * immer aus.
 * @param {string} feature Name des Features (Merker `tooltip:<feature>` im Browserspeicher)
 * @param {{ selector: string, textKey: string, position?: 'top'|'bottom', offset?: number }} options
 *   `textKey` ist ein Wörterbuch-Schlüssel; der Text wird beim Anzeigen über `at()` aufgelöst.
 */
export function registerTooltip(feature, options) {
  const { selector, textKey, position = 'top', offset = 8 } = options;
  if (seen(`tooltip:${feature}`)) return;

  const target = /** @type {HTMLElement | null} */ (document.querySelector(selector));
  // Jede Ansicht ruft initCoreTooltips() erneut auf: ein Element nur einmal belegen
  if (!target || target.dataset.onboardTip) return;
  target.dataset.onboardTip = feature;

  /** @type {HTMLDivElement | null} */
  let tip = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hideTimer;
  /** Maus steht auf der Box: dann schließt weder das Verlassen des Ziels noch dessen Fokusverlust (Klick aufs ×). */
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
    // Die Box steht fest im Fenster: Scrollen (auch in der Seitenleiste) und Seitenwechsel lassen sie sonst verrutscht stehen
    window.addEventListener('scroll', close, true);
    window.addEventListener('hashchange', close);
  };

  target.addEventListener('mouseenter', show);
  target.addEventListener('focus', show);
  target.addEventListener('mouseleave', scheduleHide);
  // Tastatur: Wandert der Fokus weiter (nicht in die Box), schließt die Box sofort statt verzögert
  target.addEventListener('blur', (e) => {
    const next = /** @type {Node | null} */ (e.relatedTarget);
    if (next && tip && !tip.contains(next)) close();
    else scheduleHide();
  });
}

/** Positioniert die Infobox am Ziel (`position: fixed`, also Fensterkoordinaten ohne Scrollversatz). */
function positionTooltip(tip, target, offset) {
  const rect = target.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();

  // Default: top
  let top = rect.top - tipRect.height - offset;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;

  // Viewport-Korrektur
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

/** Wartet kurz, bis ein Element im DOM steht (z. B. nach dem Wechsel aufs Dashboard). */
async function waitFor(selector, timeoutMs = 3000) {
  const until = Date.now() + timeoutMs;
  while (!document.querySelector(selector) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Erstes sichtbares Element zu einer Selektorliste (Komma = Alternativen, in der angegebenen Reihenfolge). */
function firstVisible(selectorList) {
  for (const sel of selectorList.split(',').map((s) => s.trim()).filter(Boolean)) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return /** @type {HTMLElement} */ (el);
    }
  }
  return null;
}

/** Erstes leeres Eingabefeld der Selektorliste, sonst das erste sichtbare; mit Beschriftung (umgebendes `.field`). */
function firstField(selectorList) {
  const all = [...document.querySelectorAll(selectorList)].filter((el) => el.getClientRects().length);
  const empty = all.find((el) => el instanceof HTMLInputElement && !['checkbox', 'file'].includes(el.type) && !el.value.trim());
  const el = empty || firstVisible(selectorList);
  return /** @type {HTMLElement | null} */ (el?.closest('.field') || el);
}

/**
 * Lädt driver.js 1.x aus `public/vendor/` (siehe dortige README) einmalig.
 * @returns {Promise<any>} Fabrik `driver()` oder `null`, wenn das Skript nicht lädt
 */
async function ensureDriver() {
  if (createDriver) return createDriver;
  try {
    loadStyle('/vendor/driver.css');
    await loadScript('/vendor/driver.js.iife.js');
  } catch (_) {
    /* Netzfehler: unten als fehlgeschlagen gemeldet */
  }
  createDriver = /** @type {any} */ (window).driver?.js?.driver || null;
  if (!createDriver) toast(at('onboard.toast.tour_failed'), 'error');
  return createDriver;
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not([type="hidden"]):not(:disabled), select, textarea';

/**
 * Kein Platz neben dem Ziel (Handy quer, sehr hohes Ziel): Die Erklärung steht dann als schmaler Streifen unten, das Ziel
 * rückt unter die Kopfzeile.
 * @param {HTMLElement} el
 */
function dockSpot(el) {
  return window.innerHeight <= 500 || (window.innerWidth <= 700 && el.getBoundingClientRect().height > window.innerHeight * 0.45);
}

/** So lange nach dem Zeichnen der Ansicht darf eine Liste noch laden, bevor das Ersatzziel gilt. */
const LIST_GRACE_MS = 900;

/**
 * „Zeig es mir“ aus dem Tutorial: öffnet die Seite des Schritts, wartet, bis das Ziel sichtbar ist, und hebt es mit
 * einer Erklärung hervor. Fehlt das Ziel (leere Liste, fehlendes Recht), erscheint die Erklärung mittig mit Hinweis.
 * Der Knopf der Erklärung führt zurück ins Tutorial; × schließt nur.
 * `fallback`: anderes Ziel, wenn die Liste keinen passenden Beleg hat (z. B. „Neue Rechnung“), mit eigenem Text.
 * `then`: Öffnet der Benutzer danach einen Eintrag der Liste, geht die Hervorhebung dort auf den Knopf der Aufgabe über.
 * `field`: Ziel ist ein Eingabefeld; hervorgehoben wird das erste leere der Liste.
 * @param {{ route: string, target?: string, field?: boolean, title: string, text: string, backHash: string,
 *   fallback?: { target: string, text: string }, then?: { target: string, text: string }, quiet?: boolean }} spot
 *   `quiet`: ohne Ziel nichts zeigen
 * @returns {Promise<boolean>} ob das Ziel gefunden wurde
 */
export async function spotlight({ route, target, field = false, title, text, backHash, fallback, then, quiet = false }) {
  const factory = await ensureDriver();
  if (!factory) return false;
  const wanted = '#' + route;
  if (location.hash !== wanted) location.hash = wanted;
  const path = route.split('?')[0];
  let el = null;
  let drawnAt = 0;
  const until = Date.now() + 4000;
  while (target && !el && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 80));
    if (location.hash !== wanted) return false; // inzwischen woanders hingegangen
    // Erst suchen, wenn die Ansicht der Route fertig gezeichnet ist (app.js setzt dann `data-path`)
    if (document.querySelector('#view')?.getAttribute('data-path') !== path) continue;
    drawnAt = drawnAt || Date.now();
    el = field ? firstField(target) : firstVisible(target);
    // Die Liste lädt nach der Ansicht; erst danach steht fest, dass der passende Beleg fehlt
    if (!el && fallback && Date.now() - drawnAt > LIST_GRACE_MS) {
      el = firstVisible(fallback.target);
      if (el) { text = fallback.text; then = undefined; }
    }
  }
  if (!el && quiet) return false;
  let dock = false;
  if (el) {
    // Ziel in die Mitte holen, damit die Erklärung daneben Platz hat und nicht über die Seitenleiste ausweicht
    dock = dockSpot(el);
    el.scrollIntoView({ block: dock ? 'start' : 'center', inline: 'nearest' });
    // Zeile einer breiten Liste: am Anfang zeigen (Nummer), nicht seitlich verschoben
    const wrap = el.matches('tr') ? el.closest('.table-wrap') : null;
    if (wrap) wrap.scrollLeft = 0;
    await new Promise((r) => setTimeout(r, 150));
    if (location.hash !== wanted) return false;
  }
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
      // Esc oder ×: Der Fokus geht auf das gezeigte Ziel, sonst stünde er wieder am Seitenanfang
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
  // Verlässt man die Seite (Zurück-Taste, Link), gehört die Hervorhebung nicht mehr dazu
  function leave() { if (location.hash !== wanted) d.destroy(); }
  window.addEventListener('hashchange', leave);
  // Fasst der Benutzer das Ziel an oder geht ein Fenster auf, gibt die Hervorhebung die Seite frei: driver.js sperrt
  // sonst alles außerhalb des Ziels, auch das eben geöffnete Formular
  /** @param {Event} e */
  function handOver(e) {
    const touched = e.type === 'focusin' ? /** @type {HTMLElement} */ (e.target) : null;
    d.destroy();
    if (touched) setTimeout(() => touched.focus(), 0); // driver.js gibt den Fokus an die vorige Stelle zurück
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
 * Startet die geführte Tour (driver.js 1.x aus `public/vendor/`, siehe dortige README).
 * Die Tour läuft auf dem Dashboard, weil dort alle Schritte ein Ziel haben.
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
    // Mit eigenem onDestroyStarted beendet driver.js die Tour erst nach destroy()
    onDestroyStarted: (_el, _step, { driver }) => {
      mark('tour');
      driver.destroy();
      toast(at('onboard.toast.tour_done'), 'success');
    },
  });
  tour.drive();
}

/** Lädt ein Stylesheet einmalig. */
function loadStyle(href) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

/** Lädt ein Script dynamisch. */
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
 * Kern-Tooltips: Feature-Name (Merker im Browserspeicher, unverändert seit der ersten Fassung), Ziel-Selektor,
 * Wörterbuch-Schlüssel. Der Text wird erst beim Anzeigen über `at()` geholt, damit ein Sprachwechsel greift.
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

/** Initialisiert Tooltips für Kern-Features. */
export function initCoreTooltips() {
  for (const [feature, selector, textKey] of CORE_TOOLTIPS) {
    registerTooltip(feature, { selector, textKey });
  }
}
