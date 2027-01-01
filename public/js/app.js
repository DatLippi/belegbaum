import { api } from './api.js';
import { mountNotice, mountFeedbackMenuItem, loadInstance, isDemo, setDemo, renderDemoEnded } from './instance.js';
import { $, $$, html, toast, icon, labelStackTables, wireDrawer, closeDrawer, confirmDialog } from './ui.js';
import { renderAuth, renderVerify, renderEmailConfirm, renderPasswordForgot, renderPasswordReset } from './views/auth.js';
import { loadOnboardStatus, showWelcomeScreen, initCoreTooltips, seenWelcome, initDemoButtons } from './onboard.js';
import { renderDashboard } from './views/dashboard.js';
import { renderClients, renderClientDetail } from './views/clients.js';
import { renderProducts } from './views/products.js';
import { renderDocuments, renderDocumentDetail, renderDocumentEditor } from './views/documents.js';
import { renderPayments } from './views/payments.js';
import { renderExpenses } from './views/expenses.js';
import { renderCashBook } from './views/cashBook.js';
import { renderAssets } from './views/assets.js';
import { renderReports } from './views/reports.js';
import { renderUpdateReview } from './views/updateReview.js';
import { renderArchive } from './views/archive.js';
import { renderSearch } from './views/search.js';
import { renderSettings } from './views/settings.js';
import { renderRecurring } from './views/recurring.js';
import { renderProjects, renderTaskBoard } from './views/projects.js';
import { renderTime } from './views/time.js';
import { renderVendors } from './views/vendors.js';
import { renderDunning } from './views/dunning.js';
import { renderBanks } from './views/banks.js';
import { renderPortal } from './views/portal.js';
import { renderPublicDocument } from './views/public.js';
import { renderInvite } from './views/invite.js';
import { endGuide } from './tutorial/guide.js';
import { renderTutorial, tutorialSummary, loadFacts, invalidateFacts, GUIDE_URL, chapterForPath, sidebarHidden, updateGuidePill } from './views/tutorial.js';
import {
  at, initAdminI18n, setAdminLocale, detectBrowserLocale, getAdminLocale, SUPPORTED_LOCALES, LOCALE_NAMES,
} from './i18n/admin.js';
import { renderOrderDocuments, renderOrderDocument } from './views/orderDocuments.js';
import './i18n/locales/app.js';
import './i18n/locales/tutorial.js';
import { wireNumberFields } from './numberInput.js';
import { applyLook, storedLook, LOOKS, normalizeLook } from './look.js';

const app = $('#app');
const state = { user: null, company: null, role: null, permissions: null };
window.__belegbaum = { user: null, company: null, currency: 'EUR', role: null, permissions: null };

/**
 * Read right for a module according to `/auth/me` (the server enforces the rights anyway; here only
 * for hiding). Without rights information (older servers) nothing is hidden.
 */
function canRead(mod) {
  if (!mod || !state.permissions) return true;
  return state.permissions[mod] === 'read' || state.permissions[mod] === 'write';
}

/** @type {Array<{ groupKey?: string, path?: string, labelKey?: string, icon?: import('./ui.js').IconName, module?: string, setting?: string }>} */
const NAV = [
  { groupKey: 'app.nav.group.overview' },
  { path: '/dashboard', labelKey: 'app.nav.dashboard', icon: 'dashboard' },
  { path: '/tutorial', labelKey: 'tutorial.sidebar', icon: 'map' },
  { groupKey: 'app.nav.group.sales' },
  { path: '/invoices', labelKey: 'app.nav.invoices', icon: 'invoice', module: 'invoices' },
  { path: '/quotes', labelKey: 'app.nav.quotes', icon: 'quote', module: 'quotes' },
  { path: '/recurring', labelKey: 'app.nav.recurring', icon: 'repeat', module: 'invoices' },
  { path: '/clients', labelKey: 'app.nav.clients', icon: 'clients', module: 'clients' },
  { path: '/products', labelKey: 'app.nav.products', icon: 'box', module: 'products' },
  { groupKey: 'app.nav.group.finance' },
  { path: '/payments', labelKey: 'app.nav.payments', icon: 'coin', module: 'payments' },
  { path: '/banks', labelKey: 'app.nav.banks', icon: 'bank', module: 'payments' },
  { path: '/expenses', labelKey: 'app.nav.expenses', icon: 'receipt', module: 'expenses' },
  { path: '/cash-book', labelKey: 'app.nav.cash_book', icon: 'cashbox', module: 'payments', setting: 'cash_book' },
  { path: '/assets', labelKey: 'app.nav.assets', icon: 'device', module: 'expenses', setting: 'asset_register' },
  { path: '/dunning', labelKey: 'app.nav.dunning', icon: 'bell', module: 'invoices' },
  { groupKey: 'app.nav.group.work' },
  { path: '/projects', labelKey: 'app.nav.projects', icon: 'folder', module: 'projects' },
  { path: '/tasks', labelKey: 'app.nav.tasks', icon: 'tasks', module: 'projects' },
  { path: '/time', labelKey: 'app.nav.time', icon: 'clock', module: 'projects' },
  { path: '/vendors', labelKey: 'app.nav.vendors', icon: 'truck', module: 'expenses' },
  { groupKey: 'app.nav.group.system' },
  { path: '/reports', labelKey: 'app.nav.reports', icon: 'chart', module: 'reports' },
  { path: '/archive', labelKey: 'app.nav.archive', icon: 'lock', module: 'audit' },
  { path: '/settings', labelKey: 'app.nav.settings', icon: 'gear' },
];

const ROUTES = [
  { p: '/dashboard', titleKey: 'app.nav.dashboard', render: (v) => renderDashboard(v, ctx()) },
  { p: '/invoices', titleKey: 'app.nav.invoices', render: (v) => renderDocuments(v, ctx(), 'invoice') },
  { p: '/invoices/new', titleKey: 'app.title.new_invoice', render: (v, q) => renderDocumentEditor(v, ctx(), 'invoice', null, q) },
  { p: '/invoices/:id/edit', titleKey: 'app.title.edit_invoice', render: (v, q, id) => renderDocumentEditor(v, ctx(), 'invoice', Number(id), q) },
  { p: '/invoices/:id', titleKey: 'app.title.invoice', render: (v, q, id) => renderDocumentDetail(v, ctx(), 'invoice', Number(id), { mail: q.mail === '1' }) },
  { p: '/quotes', titleKey: 'app.nav.quotes', render: (v) => renderDocuments(v, ctx(), 'quote') },
  { p: '/quotes/new', titleKey: 'app.title.new_quote', render: (v, q) => renderDocumentEditor(v, ctx(), 'quote', null, q) },
  { p: '/quotes/:id/edit', titleKey: 'app.title.edit_quote', render: (v, q, id) => renderDocumentEditor(v, ctx(), 'quote', Number(id), q) },
  { p: '/quotes/:id', titleKey: 'app.title.quote', render: (v, q, id) => renderDocumentDetail(v, ctx(), 'quote', Number(id)) },
  { p: '/order-confirmations', titleKey: 'orders.confirmation.plural', render: (v) => renderOrderDocuments(v, ctx(), 'order_confirmation') },
  { p: '/order-confirmations/:id', titleKey: 'orders.kind.order_confirmation', render: (v, q, id) => renderOrderDocument(v, ctx(), 'order_confirmation', Number(id)) },
  { p: '/delivery-notes', titleKey: 'orders.delivery.plural', render: (v) => renderOrderDocuments(v, ctx(), 'delivery_note') },
  { p: '/delivery-notes/:id', titleKey: 'orders.kind.delivery_note', render: (v, q, id) => renderOrderDocument(v, ctx(), 'delivery_note', Number(id)) },
  { p: '/clients', titleKey: 'app.nav.clients', render: (v) => renderClients(v, ctx()) },
  { p: '/clients/:id', titleKey: 'app.title.client', render: (v, q, id) => renderClientDetail(v, ctx(), Number(id)) },
  { p: '/products', titleKey: 'app.nav.products', render: (v) => renderProducts(v, ctx()) },
  { p: '/payments', titleKey: 'app.nav.payments', render: (v) => renderPayments(v, ctx()) },
  { p: '/banks', titleKey: 'app.nav.banks', render: (v) => renderBanks(v, ctx()) },
  { p: '/expenses', titleKey: 'app.nav.expenses', render: (v, q) => renderExpenses(v, ctx(), q) },
  { p: '/cash-book', titleKey: 'app.nav.cash_book', render: (v) => renderCashBook(v, ctx()) },
  { p: '/assets', titleKey: 'app.nav.assets', render: (v, q) => renderAssets(v, ctx(), q) },
  { p: '/dunning', titleKey: 'app.nav.dunning', render: (v) => renderDunning(v, ctx()) },
  { p: '/recurring', titleKey: 'app.title.recurring', render: (v) => renderRecurring(v, ctx()) },
  { p: '/projects', titleKey: 'app.nav.projects', render: (v) => renderProjects(v, ctx()) },
  { p: '/projects/:id', titleKey: 'app.title.project', render: (v, q, id) => renderProjects(v, ctx(), Number(id)) },
  { p: '/tasks', titleKey: 'app.nav.tasks', render: (v) => renderTaskBoard(v, ctx()) },
  { p: '/time', titleKey: 'app.nav.time', render: (v) => renderTime(v, ctx()) },
  { p: '/vendors', titleKey: 'app.title.vendors', render: (v) => renderVendors(v, ctx()) },
  { p: '/reports', titleKey: 'app.nav.reports', render: (v) => renderReports(v, ctx()) },
  { p: '/update-review', titleKey: 'updateReview.title', render: (v) => renderUpdateReview(v, ctx()) },
  { p: '/archive', titleKey: 'app.nav.archive', render: (v) => renderArchive(v, ctx()) },
  { p: '/search', titleKey: 'app.title.search', render: (v, q) => renderSearch(v, ctx(), q) },
  { p: '/settings', titleKey: 'app.nav.settings', render: (v) => renderSettings(v, ctx()) },
  { p: '/tutorial', titleKey: 'tutorial.title', render: (v, q) => renderTutorial(v, ctx(), q) },
].map((r) => {
  const names = [];
  const regex = new RegExp(
    '^' + r.p.replace(/:[^/]+/g, (m) => { names.push(m.slice(1)); return '([^/]+)'; }) + '$'
  );
  return { ...r, names, regex };
});

function ctx() {
  return {
    get user() { return state.user; },
    set user(v) { state.user = v; },
    get company() { return state.company; },
    set company(v) { state.company = v; },
    get role() { return state.role; },
    get permissions() { return state.permissions; },
    can: (mod, level = 'read') =>
      !state.permissions || (level === 'write' ? state.permissions[mod] === 'write' : canRead(mod)),
    /** Draw the menu again after a setting has added or removed an entry. */
    refreshNav: () => { $('.nav', app).innerHTML = navHtml(); setActiveNav(parseHash().path); },
    navigate: (path) => { location.hash = '#' + path; },
  };
}

/** Sign-in page; the public demo has none. @param {string} [locale] language of a demo session that has ended */
function renderSignIn(locale) {
  if (isDemo()) renderDemoEnded(app, locale);
  else renderAuth(app, onAuthSuccess);
}

/** Save language or look: in the profile, in the public demo only for this session. @param {{ locale?: string, look?: string }} change */
const savePreference = (change) => (isDemo() ? api.post('/demo/preferences', change) : api.put('/settings/profile', change));

/** Pages for entering data and for an account of one's own: the public demo leaves them out of the menu. */
const NOT_IN_DEMO = ['/tutorial', '/settings'];

const isPortalPath = (path) => path === '/portal' || path.startsWith('/portal/');

/** Area per group of the navigation and per first path segment. */
const GROUP_AREA = {
  'app.nav.group.overview': 'overview',
  'app.nav.group.sales': 'sales',
  'app.nav.group.finance': 'finance',
  'app.nav.group.work': 'work',
  'app.nav.group.system': 'system',
};
const AREA = {};
{
  let current = 'overview';
  for (const item of NAV) {
    if (item.groupKey) current = GROUP_AREA[item.groupKey] || 'overview';
    else AREA[item.path.split('/')[1]] = current;
  }
}
/** Pages without an entry of their own belong to the one they are reached from. */
const PARENT = { 'order-confirmations': 'quotes', 'delivery-notes': 'invoices' };
const section = (path) => PARENT[path.split('/')[1]] || path.split('/')[1];
const areaOf = (path) => AREA[section(path)] || 'overview';

function parseHash() {
  let raw;
  try {
    raw = decodeURI(location.hash.replace(/^#/, '')) || '/dashboard';
  } catch (_) {
    raw = '/dashboard'; // invalid % escape in the link
  }
  const [path, queryStr] = raw.split('?');
  // `#/` (e.g. a bookmark on the start page) shows the dashboard
  return { path: path && path !== '/' ? path : '/dashboard', query: Object.fromEntries(new URLSearchParams(queryStr || '')) };
}

function setActiveNav(path) {
  $$('.nav a', app).forEach((a) => {
    const target = a.getAttribute('href').replace('#', '').split('/')[1];
    const current = section(path);
    a.classList.toggle('active', target === current);
  });
}

async function route() {
  const { path, query } = parseHash();

  // The customer portal stands alone (its own sign-in, independent of the admin login);
  // sub-paths: #/portal/invite/<token>, #/portal/magic/<token>
  if (isPortalPath(path)) {
    renderPortal(app, query, path);
    return;
  }

  // Accept a team invitation: a page of its own, even without a company or before the login
  if (path.startsWith('/invite/')) {
    renderInvite(app, path.slice('/invite/'.length));
    return;
  }
  if (path.startsWith('/verify/')) {
    renderVerify(app, path.slice('/verify/'.length));
    return;
  }
  if (path.startsWith('/email-confirm/')) {
    renderEmailConfirm(app, path.slice('/email-confirm/'.length));
    return;
  }
  // Forgot password: reachable without a sign-in (#/password-forgot, link from the mail #/password-reset/<token>)
  if (path === '/password-forgot') {
    renderPasswordForgot(app);
    return;
  }
  if (path.startsWith('/password-reset/')) {
    renderPasswordReset(app, path.slice('/password-reset/'.length));
    return;
  }

  if (!state.user) {
    renderSignIn();
    return;
  }

  if (!app.querySelector('.layout')) renderShell();
  // A fresh element per page: a page still loading then draws into the old one instead of over the page opened after it
  const previous = $('#view', app);
  const view = previous.cloneNode(false);
  previous.replaceWith(view);
  watchView(view);

  let matched = null;
  for (const r of ROUTES) {
    const m = path.match(r.regex);
    if (m) {
      matched = { route: r, params: r.names.map((n, i) => m[i + 1]) };
      break;
    }
  }

  if (!matched) {
    view.innerHTML = html`<div class="card card-pad"><h2>${at('app.error.not_found.title')}</h2><p class="muted">${at('app.error.not_found.text', { path })}</p><a class="btn primary" href="#/dashboard">${at('app.error.to_dashboard')}</a></div>`;
    return;
  }

  const navItem = NAV.find((n) => n.path && n.module && n.path.split('/')[1] === path.split('/')[1]);
  if (navItem && !canRead(navItem.module)) {
    const navLabel = at(navItem.labelKey);
    view.innerHTML = html`<div class="card card-pad"><h2>${at('app.error.no_access.title')}</h2><p class="muted">${at('app.error.no_access.text', { name: navLabel })}</p><a class="btn primary" href="#/dashboard">${at('app.error.to_dashboard')}</a></div>`;
    $('#page-title', app).textContent = navLabel;
    return;
  }

  $('#page-title', app).textContent = at(matched.route.titleKey);
  setActiveNav(path);
  $('.layout', app).dataset.area = areaOf(path);
  closeDrawer($('.layout', app));
  view.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
  // `data-path` names the route that has been drawn completely (the tutorial waits for it before it highlights a
  // target)
  delete view.dataset.path;
  view.dataset.dirty = '';
  try {
    await matched.route.render(view, query, ...matched.params);
    if (!view.isConnected) return; // another page has been opened meanwhile
    view.dataset.path = path;
    // If a tour from the tutorial is running, the bar at the bottom checks the step (loading fresh facts)
    updateGuidePill(path, tutorialCan).then(() => updateTutorialBadge());
    updateHelpContext(path);
    // Initialise tooltips for newly rendered views
    initCoreTooltips();
  } catch (e) {
    if (e.status === 401 || !view.isConnected) return;
    console.error(e);
    view.innerHTML = html`<div class="card card-pad"><h2>${at('app.error.title')}</h2><p class="muted">${e.message}</p>
      <button class="btn primary mt-8" id="view-retry">${at('app.error.retry')}</button></div>`;
    $('#view-retry', view).onclick = () => route();
  }
}

/** Label list cells for phones (`table.stack`, no matter when the view redraws) and remember input in forms (search and filters do not count); the language switch then asks first. */
function watchView(/** @type {HTMLElement} */ view) {
  new MutationObserver(() => labelStackTables(view)).observe(view, { childList: true, subtree: true });
  view.addEventListener('input', (e) => {
    if (/** @type {Element} */ (e.target).closest('form') || view.querySelector('#save-doc')) view.dataset.dirty = '1';
  });
}

/** Navigation without menu items that lack a read right or are switched off in the settings; empty groups are dropped. */
function visibleNav() {
  const items = NAV.filter((item) => item.groupKey || (!(isDemo() && NOT_IN_DEMO.includes(item.path)) && canRead(item.module) && (!item.setting || state.company?.[item.setting])));
  return items.filter((item, i) => !item.groupKey || (items[i + 1] && !items[i + 1].groupKey));
}

/** Initials for the user menu (name, otherwise email). */
function initials(user) {
  const src = String(user?.name || user?.email || '?').trim();
  const parts = src.split(/[\s@.]+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[1][0] : '')).toUpperCase();
}

/** Closes all open drop-down menus (`[data-menu-toggle]` + the following `.dropdown-menu`). */
function closeMenus() {
  document.querySelectorAll('.dropdown-menu.open').forEach((m) => {
    m.classList.remove('open');
    m.previousElementSibling?.setAttribute('aria-expanded', 'false');
  });
}

/**
 * Move a right-aligned menu to the right if its button is far to the left (narrow phones). @param {HTMLElement} menu
 */
function keepInViewport(menu) {
  const EDGE = 8;
  menu.style.right = '';
  const { left } = menu.getBoundingClientRect();
  if (left < EDGE) menu.style.right = `${Math.floor(left - EDGE)}px`;
}

/**
 * Drop-down menus in the header and views (e.g. "Weitere" in the document view), delegated for all views:
 * a button `[data-menu-toggle]` opens the following `.dropdown-menu`; a click beside it, an entry, Esc or a
 * page change closes it. At most one menu is open at any time.
 */
wireNumberFields(document);
document.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  const toggle = /** @type {HTMLElement | null} */ (target?.closest('[data-menu-toggle]'));
  if (toggle) {
    const menu = toggle.nextElementSibling;
    const open = !menu?.classList.contains('open');
    closeMenus();
    if (menu && open) {
      menu.classList.add('open');
      toggle.setAttribute('aria-expanded', 'true');
      keepInViewport(/** @type {HTMLElement} */ (menu));
    }
    return;
  }
  const inMenu = target?.closest('.dropdown-menu');
  // A click on an entry (button, link) closes; a click on text or toggles in the menu (language, look) does not
  if (inMenu && !target.closest('.dropdown-item')) return;
  closeMenus();
});
// Keyboard in drop-down menus: arrows, Home and End move through the entries, Esc closes and returns to the button
document.addEventListener('keydown', (e) => {
  const open = document.querySelector('.dropdown-menu.open');
  if (!open) return;
  const toggle = /** @type {HTMLElement | null} */ (open.previousElementSibling);
  if (e.key === 'Escape') {
    if (open.contains(document.activeElement)) toggle?.focus();
    closeMenus();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  if (!open.contains(document.activeElement) && document.activeElement !== toggle) return;
  const items = /** @type {HTMLElement[]} */ ([...open.querySelectorAll('a[href], button:not(:disabled)')]).filter((el) => el.getClientRects().length);
  if (!items.length) return;
  e.preventDefault();
  const at0 = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
  const last = items.length - 1;
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? last : e.key === 'ArrowDown' ? (at0 >= last ? 0 : at0 + 1) : at0 <= 0 ? last : at0 - 1;
  items[next].focus();
});
window.addEventListener('hashchange', closeMenus);
/** Open dialogs (e.g. "Neuer Kunde"). @returns {HTMLElement[]} */
const openModals = () => /** @type {HTMLElement[]} */ ([...document.querySelectorAll('#modal-root .modal-overlay')]);

const confirmDiscard = () => confirmDialog(at('app.discard.text'), { title: at('app.discard.title'), okLabel: at('app.discard.ok') });

// An open dialog belongs to the page being left and closes with it. If there is input in it, the page stays until the
// user confirms discarding it. Registered before `route`, so that stopping arrives there.
window.addEventListener('hashchange', async (e) => {
  const modals = openModals();
  const closeAll = () => modals.forEach((m) => m.dispatchEvent(new Event('bb-close')));
  if (!modals.some((m) => m.dataset.dirty)) return closeAll();
  e.stopImmediatePropagation();
  history.pushState(null, '', e.oldURL);
  if (!(await confirmDiscard())) return;
  closeAll();
  history.back(); // the entry before it is the target; a new entry would confuse the back button
});

/** Rights for tutorial steps. @param {string} mod @param {string} [level] */
const tutorialCan = (mod, level = 'read') => ctx().can(mod, level);

/** Tutorial progress in the sidebar (fetched from the server at most every 20 s, at once after changes). */
let tutorialCheckedAt = 0;
async function updateTutorialBadge(force = false) {
  const badge = document.getElementById('nav-tut-progress');
  if (!badge || !state.user || sidebarHidden()) return; // hidden: no query for an invisible number
  if (force || Date.now() - tutorialCheckedAt > 20000) {
    tutorialCheckedAt = Date.now();
    await loadFacts();
  }
  const sum = await tutorialSummary(tutorialCan);
  if (!sum) { // State not known at the moment: no number instead of "0 %"
    badge.textContent = '';
    badge.title = '';
    return;
  }
  const doneAll = sum.total > 0 && sum.done === sum.total;
  badge.textContent = doneAll ? '' : at('tutorial.sidebar_progress', { percent: sum.percent });
  badge.classList.toggle('done', doneAll);
  badge.title = at('tutorial.overall', { done: sum.done, total: sum.total });
}

// After every save the facts are old: update the sidebar and the bar of the running tour. Bundled, because some
// actions send several requests. Saved input no longer needs a question when leaving.
const PROGRESS_DELAY_MS = 400;
let progressTimer = 0;
let savingLook = false;
window.addEventListener('belegbaum:changed', () => {
  invalidateFacts();
  // The open dialog has saved, otherwise the page: a client created within the document does not save the document
  const modals = openModals();
  const view = document.getElementById('view');
  modals.forEach((m) => { m.dataset.dirty = ''; });
  if (!modals.length && view && !savingLook) view.dataset.dirty = '';
  clearTimeout(progressTimer);
  progressTimer = window.setTimeout(async () => {
    const path = document.getElementById('view')?.dataset.path;
    if (!state.user || !path) return;
    await updateTutorialBadge(true);
    await updateGuidePill(path, tutorialCan);
  }, PROGRESS_DELAY_MS);
});

/** Help menu: "Zu dieser Seite" points to the tutorial chapter that explains the open page. */
function updateHelpContext(path) {
  const link = /** @type {HTMLAnchorElement | null} */ (document.getElementById('help-context'));
  if (!link) return;
  const found = chapterForPath(path);
  link.hidden = !found;
  if (!found) return;
  link.href = `#/tutorial?ch=${found.id}`;
  link.innerHTML = String(html`${icon('help')} <span><span class="help-context-label">${at('tutorial.help.context')}</span>${at('tutorial.chapter_n', { n: found.n })}: ${at(`tutorial.ch.${found.id}.title`)}</span>`);
}

const navHtml = () => html`${visibleNav().map((item) =>
  item.groupKey
    ? html`<div class="group">${at(item.groupKey)}</div>`
    : html`<a href="#${item.path}" data-area="${areaOf(item.path)}" ${item.path === '/tutorial' && sidebarHidden() ? 'hidden' : ''}><span class="ic">${icon(item.icon)}</span> <span class="nav-label">${at(item.labelKey)}</span>${item.path === '/tutorial' ? html`<span class="nav-badge" id="nav-tut-progress"></span>` : ''}</a>`
)}`;

function renderShell() {
  const look = normalizeLook(state.user?.look);
  const demo = isDemo();
  mountNotice(); // again after a change of language
  app.innerHTML = html`
    <div class="layout">
      <aside class="sidebar" id="sidebar">
        <a class="brand" href="#/dashboard"><span class="logo" aria-hidden="true"></span> Belegbaum</a>
        <nav class="nav">
          ${navHtml()}
        </nav>
        <div class="foot">
          <div class="who" id="side-company">${state.company?.name || ''}</div>
          <div class="who-sub" id="side-user">${state.user?.email || ''}</div>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="menu-toggle" id="menu-toggle" aria-expanded="false" aria-controls="sidebar" aria-label="${at('app.topbar.menu')}">${icon('menu')}</button>
          <h1 id="page-title">${at('app.nav.dashboard')}</h1>
          <input class="search" id="global-search" type="search" placeholder="${at('app.topbar.search')}" aria-label="${at('app.topbar.search')}">
          <div class="topbar-actions">
            <a class="btn ghost icon-btn search-link" href="#/search" aria-label="${at('app.topbar.search_open')}">${icon('search')}</a>
            <div class="dropdown" id="help-dropdown">
              <button class="btn ghost icon-btn" id="help-btn" data-menu-toggle aria-expanded="false" aria-label="${at('app.topbar.help')}">${icon('help')}</button>
              <div class="dropdown-menu" id="help-menu">
                ${demo ? '' : html`<a class="dropdown-item help-context" id="help-context" href="#/tutorial" hidden></a>
                <a class="dropdown-item" href="#/tutorial">${icon('map')} ${at('tutorial.help.tutorial')}</a>`}
                <a class="dropdown-item" href="${GUIDE_URL}" target="_blank" rel="noopener">${icon('external-link')} ${at('tutorial.help.guide')}</a>
              </div>
            </div>
            <div class="dropdown" id="user-dropdown">
              <button class="user-btn" id="user-btn" data-menu-toggle aria-expanded="false" aria-label="${at('tutorial.menu.open')}">
                <span class="avatar" aria-hidden="true">${initials(state.user)}</span>
                <span class="user-name">${state.user?.name || state.user?.email || ''}</span>
              </button>
              <div class="dropdown-menu user-menu" id="user-menu">
                <div class="user-menu-head">
                  <strong>${state.user?.name || state.user?.email || ''}</strong>
                  <span class="muted">${state.user?.email || ''}</span>
                  <span class="muted">${state.company?.name || ''}</span>
                </div>
                ${demo ? '' : html`<a class="dropdown-item" href="#/settings?tab=account">${icon('user')} ${at('tutorial.menu.account')}</a>`}
                <div class="user-menu-row">
                  <span class="user-menu-label">${at('tutorial.menu.language')}</span>
                  <div class="seg" role="group" aria-label="${at('tutorial.menu.language')}">
                    ${SUPPORTED_LOCALES.map((l) => html`<button data-locale="${l}" class="${l === getAdminLocale() ? 'active' : ''}" aria-pressed="${l === getAdminLocale() ? 'true' : 'false'}">${LOCALE_NAMES[l]}</button>`)}
                  </div>
                </div>
                <div class="user-menu-row">
                  <span class="user-menu-label">${at('tutorial.menu.look')}</span>
                  <div class="seg" role="group" aria-label="${at('tutorial.menu.look')}">
                    ${LOOKS.map((l) => html`<button data-look="${l}" class="${l === look ? 'active' : ''}" aria-pressed="${l === look ? 'true' : 'false'}">${at(`tutorial.menu.look_${l}`)}</button>`)}
                  </div>
                </div>
                ${demo ? '' : html`<a class="dropdown-item" href="#/portal">${icon('clients')} ${at('tutorial.menu.portal')}</a>`}
                <a class="dropdown-item" href="/docs" target="_blank" rel="noopener">${icon('external-link')} ${at('tutorial.menu.api_docs')}</a>
                ${demo ? '' : html`<button class="dropdown-item" id="logout">${icon('logout')} ${at('tutorial.menu.logout')}</button>`}
              </div>
            </div>
          </div>
        </header>
        <main class="content" id="view"></main>
      </div>
    </div>`;

  wireDrawer($('.layout', app));
  const globalSearch = $('#global-search', app);
  if (globalSearch)
    globalSearch.onkeydown = (e) => {
      if (e.key === 'Enter' && globalSearch.value.trim().length >= 2) {
        location.hash = '#/search?q=' + encodeURIComponent(globalSearch.value.trim());
      }
    };
  const helpMenu = $('#help-menu', app);
  mountFeedbackMenuItem(helpMenu);
  $$('[data-locale]', app).forEach((b) => {
    b.onclick = () => { if (b.dataset.locale !== getAdminLocale()) changeLocale(b.dataset.locale); };
  });
  $$('#user-menu [data-look]', app).forEach((b) => {
    b.onclick = () => changeLook(b.dataset.look);
  });
  const logout = $('#logout', app);
  if (logout) logout.onclick = async () => {
    await api.post('/auth/logout');
    endGuide();
    state.user = null;
    state.company = null;
    document.getElementById('guide-pill')?.remove();
    location.hash = '#/dashboard';
    renderSignIn();
  };
  updateTutorialBadge(true);
}

/** Change the look: apply at once and save in the profile. CSS only; the view stays with its input. */
async function changeLook(value) {
  const look = applyLook(value);
  $$('#user-menu [data-look]', app).forEach((b) => {
    const active = b.dataset.look === look;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  savingLook = true; // saves only the look, not the input of the page
  try {
    await savePreference({ look });
    if (state.user) state.user.look = look;
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    savingLook = false;
  }
}

/** Change the language: save in the profile, redraw shell and view; ask first if there is input. */
async function changeLocale(value) {
  if ($('#view', app)?.dataset.dirty && !(await confirmDiscard())) return;
  const locale = setAdminLocale(value);
  document.title = at('app.doc_title');
  try {
    await savePreference({ locale });
    if (state.user) state.user.locale = locale;
  } catch (e) {
    toast(at('app.toast.language_failed', { message: e.message }), 'error');
  }
  renderShell();
  route();
}

function onAuthSuccess() {
  api.get('/auth/me').then(async (res) => {
    setSession(res.user, res.company, res);
    renderShell();
    await startOnboarding(res.user.id);
    route();
  });
}

/**
 * Onboarding after the page start and after sign-in/registration: welcome screen the first time,
 * after that (or at once) the tooltips.
 * @param {number | string} userId
 */
async function startOnboarding(userId) {
  if (isDemo()) return;
  await loadOnboardStatus(userId);
  if (seenWelcome()) {
    initCoreTooltips();
    return;
  }
  // After "Tutorial starten" redraw the view, so that freshly loaded sample data appears at once
  await showWelcomeScreen((started) => {
    initCoreTooltips();
    if (started && location.hash !== '#/tutorial') location.hash = '#/tutorial';
    else route();
  });
}

function setSession(user, company, me = {}) {
  if (me.demo) setDemo();
  state.user = user;
  state.company = company;
  state.role = me.role || null;
  state.permissions = me.permissions || null;
  initAdminI18n(me.locale || user?.locale || 'de');
  if (user) applyLook(user.look);
  document.title = at('app.doc_title');
  window.__belegbaum = { user, company, currency: company?.currency || 'EUR', role: state.role, permissions: state.permissions };
}

window.addEventListener('hashchange', route);
// "Beispieldaten laden" in empty views: redraw the view afterwards
initDemoButtons(() => route());
// Profile saved (settings → account): apply the new look at once
window.addEventListener('belegbaum:user', (e) => {
  const detail = /** @type {CustomEvent} */ (e).detail || {};
  if (state.user && detail.look) {
    state.user.look = detail.look;
    applyLook(detail.look);
  }
});
// Tick in the tutorial changed: update the display in the sidebar
document.addEventListener('bb-tutorial-progress', () => {
  updateTutorialBadge();
  const path = document.getElementById('view')?.dataset.path;
  if (path) updateGuidePill(path, tutorialCan);
});
// Tutorial shown or hidden in the sidebar (button in the tutorial); help menu and dashboard still lead there
document.addEventListener('bb-tutorial-sidebar', () => {
  const link = /** @type {HTMLElement | null} */ (document.querySelector('.nav a[href="#/tutorial"]'));
  if (link) link.hidden = sidebarHidden();
  updateTutorialBadge(true); // visible again: load the number later
});
// Clickable table rows (`data-href`) without inline handlers – a prerequisite for the Content-Security-Policy.
// Elements with `data-stop` (e.g. checkboxes, action buttons) do not trigger navigation.
document.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target || target.closest('[data-stop]')) return;
  const row = /** @type {HTMLElement | null} */ (target.closest('[data-href]'));
  if (row && row.dataset.href) location.hash = row.dataset.href;
});
window.addEventListener('belegbaum:unauthorized', () => {
  if (state.user) {
    state.user = null;
    renderSignIn(getAdminLocale());
  }
});

// ---- Bootstrap ----
(async function bootstrap() {
  applyLook(storedLook());
  mountNotice();
  const { path, query } = parseHash();

  // Customer portal (its own sign-in)
  if (isPortalPath(path)) {
    renderPortal(app, query, path);
    return;
  }

  // Public document view (without login)
  if (path.startsWith('/public/')) {
    const parts = path.split('/');
    const kind = parts[2];
    const token = parts[3];
    if ((kind === 'invoice' || kind === 'quote') && token) {
      renderPublicDocument(app, kind, token);
      return;
    }
  }

  // Without a login: browser language as a suggestion (default German); after the login users.locale applies
  initAdminI18n(detectBrowserLocale());
  document.title = at('app.doc_title');
  if (path.startsWith('/invite/')) {
    renderInvite(app, path.slice('/invite/'.length));
    return;
  }
  if (path.startsWith('/verify/')) {
    renderVerify(app, path.slice('/verify/'.length));
    return;
  }
  if (path.startsWith('/email-confirm/')) {
    renderEmailConfirm(app, path.slice('/email-confirm/'.length));
    return;
  }
  // Forgot password: reachable without a sign-in (#/password-forgot, link from the mail #/password-reset/<token>)
  if (path === '/password-forgot') {
    renderPasswordForgot(app);
    return;
  }
  if (path.startsWith('/password-reset/')) {
    renderPasswordReset(app, path.slice('/password-reset/'.length));
    return;
  }
  try {
    // optional=1: without a sign-in the answer is `{ user: null }` instead of a 401 error
    const res = await api.get('/auth/me?optional=1');
    if (!res.user) {
      await loadInstance();
      // First visit to the public demo; `?demo`: the browser has just been there and did not keep the session
      if (isDemo() && !new URLSearchParams(location.search).has('demo')) location.replace('/demo');
      else renderSignIn();
      return;
    }
    setSession(res.user, res.company, res);
    renderShell();
    await startOnboarding(res.user.id);
    await route();
  } catch (e) {
    // Only "not signed in" leads to the sign-in; overload or a server error do not end a valid session
    if (!e.status || e.status === 401) {
      renderSignIn();
      return;
    }
    app.innerHTML = html`<div class="auth-wrap"><div class="auth-card"><h2>${at('app.error.title')}</h2>
      <p class="muted">${e.message}</p><button class="btn primary" id="boot-retry">${at('app.error.retry')}</button></div></div>`;
    $('#boot-retry', app).onclick = () => location.reload();
  }
})();
