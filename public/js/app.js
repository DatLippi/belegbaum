import { api } from './api.js';
import { mountNotice, mountFeedback, mountFeedbackMenuItem, unmountFeedback } from './instance.js';
import { $, $$, html, toast, icon, labelStackTables } from './ui.js';
import { renderAuth, renderVerify, renderEmailConfirm, renderPasswordForgot, renderPasswordReset } from './views/auth.js';
import { loadOnboardStatus, showWelcomeScreen, initCoreTooltips, seenWelcome, startTour, initDemoButtons } from './onboard.js';
import { renderDashboard } from './views/dashboard.js';
import { renderClients, renderClientDetail } from './views/clients.js';
import { renderProducts } from './views/products.js';
import { renderDocuments, renderDocumentDetail, renderDocumentEditor } from './views/documents.js';
import { renderPayments } from './views/payments.js';
import { renderExpenses } from './views/expenses.js';
import { renderReports } from './views/reports.js';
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
import {
  at, initAdminI18n, setAdminLocale, detectBrowserLocale, getAdminLocale, SUPPORTED_LOCALES, LOCALE_NAMES,
} from './i18n/admin.js';
import './i18n/locales/app.js';
import { applyLook, storedLook } from './look.js';

const app = $('#app');
const state = { user: null, company: null, role: null, permissions: null };
window.__belegbaum = { user: null, company: null, currency: 'EUR', role: null, permissions: null };

/**
 * Leserecht auf ein Modul laut `/auth/me` (Server erzwingt die Rechte ohnehin; hier nur
 * zum Ausblenden). Ohne Rechteangabe (ältere Server) wird nichts ausgeblendet.
 */
function canRead(mod) {
  if (!mod || !state.permissions) return true;
  return state.permissions[mod] === 'read' || state.permissions[mod] === 'write';
}

/** @type {Array<{ groupKey?: string, path?: string, labelKey?: string, icon?: import('./ui.js').IconName, module?: string }>} */
const NAV = [
  { groupKey: 'app.nav.group.overview' },
  { path: '/dashboard', labelKey: 'app.nav.dashboard', icon: 'dashboard' },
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
  { p: '/invoices/:id', titleKey: 'app.title.invoice', render: (v, q, id) => renderDocumentDetail(v, ctx(), 'invoice', Number(id)) },
  { p: '/quotes', titleKey: 'app.nav.quotes', render: (v) => renderDocuments(v, ctx(), 'quote') },
  { p: '/quotes/new', titleKey: 'app.title.new_quote', render: (v, q) => renderDocumentEditor(v, ctx(), 'quote', null, q) },
  { p: '/quotes/:id/edit', titleKey: 'app.title.edit_quote', render: (v, q, id) => renderDocumentEditor(v, ctx(), 'quote', Number(id), q) },
  { p: '/quotes/:id', titleKey: 'app.title.quote', render: (v, q, id) => renderDocumentDetail(v, ctx(), 'quote', Number(id)) },
  { p: '/clients', titleKey: 'app.nav.clients', render: (v) => renderClients(v, ctx()) },
  { p: '/clients/:id', titleKey: 'app.title.client', render: (v, q, id) => renderClientDetail(v, ctx(), Number(id)) },
  { p: '/products', titleKey: 'app.nav.products', render: (v) => renderProducts(v, ctx()) },
  { p: '/payments', titleKey: 'app.nav.payments', render: (v) => renderPayments(v, ctx()) },
  { p: '/banks', titleKey: 'app.nav.banks', render: (v) => renderBanks(v, ctx()) },
  { p: '/expenses', titleKey: 'app.nav.expenses', render: (v) => renderExpenses(v, ctx()) },
  { p: '/dunning', titleKey: 'app.nav.dunning', render: (v) => renderDunning(v, ctx()) },
  { p: '/recurring', titleKey: 'app.title.recurring', render: (v) => renderRecurring(v, ctx()) },
  { p: '/projects', titleKey: 'app.nav.projects', render: (v) => renderProjects(v, ctx()) },
  { p: '/projects/:id', titleKey: 'app.title.project', render: (v, q, id) => renderProjects(v, ctx(), Number(id)) },
  { p: '/tasks', titleKey: 'app.nav.tasks', render: (v) => renderTaskBoard(v, ctx()) },
  { p: '/time', titleKey: 'app.nav.time', render: (v) => renderTime(v, ctx()) },
  { p: '/vendors', titleKey: 'app.title.vendors', render: (v) => renderVendors(v, ctx()) },
  { p: '/reports', titleKey: 'app.nav.reports', render: (v) => renderReports(v, ctx()) },
  { p: '/archive', titleKey: 'app.nav.archive', render: (v) => renderArchive(v, ctx()) },
  { p: '/search', titleKey: 'app.title.search', render: (v, q) => renderSearch(v, ctx(), q) },
  { p: '/settings', titleKey: 'app.nav.settings', render: (v) => renderSettings(v, ctx()) },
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
    navigate: (path) => { location.hash = '#' + path; },
  };
}

const isPortalPath = (path) => path === '/portal' || path.startsWith('/portal/');

/** Bereich (Leitsystem-Farbe) je Gruppe der Navigation und je erstem Pfadsegment. */
const GROUP_BEREICH = {
  'app.nav.group.overview': 'uebersicht',
  'app.nav.group.sales': 'verkauf',
  'app.nav.group.finance': 'finanzen',
  'app.nav.group.work': 'arbeit',
  'app.nav.group.system': 'system',
};
const BEREICH = {};
{
  let current = 'uebersicht';
  for (const item of NAV) {
    if (item.groupKey) current = GROUP_BEREICH[item.groupKey] || 'uebersicht';
    else BEREICH[item.path.split('/')[1]] = current;
  }
}
const bereichOf = (path) => BEREICH[path.split('/')[1]] || 'uebersicht';

function parseHash() {
  let raw;
  try {
    raw = decodeURI(location.hash.replace(/^#/, '')) || '/dashboard';
  } catch (_) {
    raw = '/dashboard'; // ungültiges %-Escape im Link
  }
  const [path, queryStr] = raw.split('?');
  // `#/` (z. B. ein Lesezeichen auf die Startseite) zeigt das Dashboard
  return { path: path && path !== '/' ? path : '/dashboard', query: Object.fromEntries(new URLSearchParams(queryStr || '')) };
}

function setActiveNav(path) {
  $$('.nav a', app).forEach((a) => {
    const target = a.getAttribute('href').replace('#', '').split('/')[1];
    const current = path.split('/')[1];
    a.classList.toggle('active', target === current);
  });
}

async function route() {
  const { path, query } = parseHash();

  // Kundenportal ist eigenständig (eigene Anmeldung, unabhängig vom Admin-Login);
  // Unterpfade: #/portal/invite/<token>, #/portal/magic/<token>
  if (isPortalPath(path)) {
    renderPortal(app, query, path);
    return;
  }

  // Team-Einladung annehmen: eigene Seite, auch ohne Firma bzw. vor dem Login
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
  // Passwort vergessen: ohne Anmeldung erreichbar (#/password-forgot, Link aus der Mail #/password-reset/<token>)
  if (path === '/password-forgot') {
    renderPasswordForgot(app);
    return;
  }
  if (path.startsWith('/password-reset/')) {
    renderPasswordReset(app, path.slice('/password-reset/'.length));
    return;
  }

  if (!state.user) {
    renderAuth(app, onAuthSuccess);
    return;
  }

  if (!app.querySelector('.layout')) renderShell();
  const view = $('#view', app);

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
  $('.layout', app).dataset.bereich = bereichOf(path);
  $('#sidebar', app)?.classList.remove('open');
  view.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
  try {
    await matched.route.render(view, query, ...matched.params);
    // Tooltips für neu gerenderte Views initialisieren
    initCoreTooltips();
  } catch (e) {
    if (e.status === 401) return;
    console.error(e);
    view.innerHTML = html`<div class="card card-pad"><h2>${at('app.error.title')}</h2><p class="muted">${e.message}</p>
      <button class="btn primary mt-8" id="view-retry">${at('app.error.retry')}</button></div>`;
    $('#view-retry', view).onclick = () => route();
  }
}

/** Navigation ohne Menüpunkte ohne Leserecht; leere Gruppen entfallen. */
function visibleNav() {
  const items = NAV.filter((item) => item.groupKey || canRead(item.module));
  return items.filter((item, i) => !item.groupKey || (items[i + 1] && !items[i + 1].groupKey));
}

function renderShell() {
  app.innerHTML = html`
    <div class="layout">
      <aside class="sidebar" id="sidebar">
        <a class="brand" href="#/dashboard"><span class="logo" aria-hidden="true"></span> Belegbaum</a>
        <nav class="nav">
          ${visibleNav().map((item) =>
            item.groupKey
              ? html`<div class="group">${at(item.groupKey)}</div>`
              : html`<a href="#${item.path}" data-bereich="${bereichOf(item.path)}"><span class="ic">${icon(item.icon)}</span> ${at(item.labelKey)}</a>`
          )}
        </nav>
        <div class="foot">
          <div class="who" id="side-company">${state.company?.name || ''}</div>
          <div class="who-sub" id="side-user">${state.user?.email || ''}</div>
          <a href="#/portal" class="foot-link">${at('app.sidebar.portal')}</a>
          <a href="/docs" target="_blank" rel="noopener" class="foot-link">${at('app.sidebar.api_docs')}</a>
          <div><button class="btn ghost sm" id="logout">${at('app.sidebar.logout')}</button></div>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="menu-toggle" id="menu-toggle" aria-label="${at('app.topbar.menu')}">${icon('menu')}</button>
          <h1 id="page-title">${at('app.nav.dashboard')}</h1>
          <input class="search" id="global-search" placeholder="${at('app.topbar.search')}" style="max-width:240px">
          <div class="flex-between">
            <select id="lang-switch" class="lang-switch" aria-label="${at('app.topbar.language')}">
              ${SUPPORTED_LOCALES.map((l) => html`<option value="${l}" ${l === getAdminLocale() ? 'selected' : ''}>${LOCALE_NAMES[l]}</option>`)}
            </select>
            <div class="topbar-actions">
              <div class="dropdown" id="help-dropdown">
                <button class="btn ghost" id="help-btn" aria-label="${at('app.topbar.help')}">${icon('help')}</button>
                <div class="dropdown-menu" id="help-menu" role="menu">
                  <button class="dropdown-item" data-tour>${icon('play')} ${at('onboard.tour.title')}</button>
                  <button class="dropdown-item" data-welcome>${icon('refresh')} ${at('onboard.welcome.reopen')}</button>
                  <a class="dropdown-item" href="/docs" target="_blank" rel="noopener">${icon('external-link')} ${at('app.sidebar.api_docs')}</a>
                </div>
              </div>
              <span class="chip">${state.user?.name || state.user?.email || ''}</span>
            </div>
          </div>
        </header>
        <main class="content" id="view"></main>
      </div>
    </div>`;

  // Listen mit `table.stack` bekommen ihre Spaltennamen in jede Zelle, egal wann die Ansicht neu zeichnet
  const view = $('#view', app);
  new MutationObserver(() => labelStackTables(view)).observe(view, { childList: true, subtree: true });
  $('#menu-toggle', app).onclick = () => $('#sidebar', app).classList.toggle('open');
  const globalSearch = $('#global-search', app);
  if (globalSearch)
    globalSearch.onkeydown = (e) => {
      if (e.key === 'Enter' && globalSearch.value.trim().length >= 2) {
        location.hash = '#/search?q=' + encodeURIComponent(globalSearch.value.trim());
      }
    };
  $('#lang-switch', app).onchange = (e) => changeLocale(e.target.value);
  // Help dropdown
  const helpBtn = $('#help-btn', app);
  const helpMenu = $('#help-menu', app);
  mountFeedbackMenuItem(helpMenu);
  mountFeedback($('.topbar-actions', app));
  if (helpBtn && helpMenu) {
    helpBtn.onclick = (e) => {
      e.stopPropagation();
      helpMenu.classList.toggle('open');
    };
    document.addEventListener('click', () => helpMenu.classList.remove('open'));
    helpMenu.onclick = (e) => e.stopPropagation();
    const tourBtn = helpMenu.querySelector('[data-tour]');
    if (tourBtn) tourBtn.onclick = () => { helpMenu.classList.remove('open'); startTour(); };
    const welcomeBtn = helpMenu.querySelector('[data-welcome]');
    if (welcomeBtn) welcomeBtn.onclick = () => { helpMenu.classList.remove('open'); showWelcomeScreen(); };
  }
  $('#logout', app).onclick = async () => {
    await api.post('/auth/logout');
    state.user = null;
    state.company = null;
    location.hash = '#/dashboard';
    renderAuth(app, onAuthSuccess);
  };
}

/** Sprache wechseln: sofort anwenden, im Benutzerprofil speichern, Shell und Ansicht neu zeichnen. */
async function changeLocale(value) {
  const locale = setAdminLocale(value);
  document.title = at('app.doc_title');
  try {
    await api.put('/settings/profile', { locale });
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
 * Onboarding nach Seitenstart und nach Anmeldung/Registrierung: Willkommens-Screen beim ersten Mal,
 * danach (oder sofort) die Tooltips.
 * @param {number | string} userId
 */
async function startOnboarding(userId) {
  await loadOnboardStatus(userId);
  if (seenWelcome()) {
    initCoreTooltips();
    return;
  }
  // Nach „Loslegen“ die Ansicht neu zeichnen, damit frisch geladene Beispieldaten sofort erscheinen
  await showWelcomeScreen(() => {
    initCoreTooltips();
    route();
  });
}

function setSession(user, company, me = {}) {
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
// „Beispieldaten laden“ in leeren Ansichten: danach die Ansicht neu zeichnen
initDemoButtons(() => route());
// Profil gespeichert (Einstellungen → Konto): neue Optik sofort anwenden
window.addEventListener('belegbaum:user', (e) => {
  const detail = /** @type {CustomEvent} */ (e).detail || {};
  if (state.user && detail.look) {
    state.user.look = detail.look;
    applyLook(detail.look);
  }
});
// Klickbare Tabellenzeilen (`data-href`) ohne Inline-Handler – Voraussetzung für die Content-Security-Policy.
// Elemente mit `data-stop` (z. B. Checkboxen, Aktions-Buttons) lösen keine Navigation aus.
document.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target || target.closest('[data-stop]')) return;
  const row = /** @type {HTMLElement | null} */ (target.closest('[data-href]'));
  if (row && row.dataset.href) location.hash = row.dataset.href;
});
window.addEventListener('belegbaum:unauthorized', () => {
  if (state.user) {
    state.user = null;
    unmountFeedback();
    renderAuth(app, onAuthSuccess);
  }
});

// ---- Bootstrap ----
(async function bootstrap() {
  applyLook(storedLook());
  mountNotice();
  const { path, query } = parseHash();

  // Kundenportal (eigene Anmeldung)
  if (isPortalPath(path)) {
    renderPortal(app, query, path);
    return;
  }

  // Öffentliche Belegansicht (ohne Login)
  if (path.startsWith('/public/')) {
    const parts = path.split('/');
    const kind = parts[2];
    const token = parts[3];
    if ((kind === 'invoice' || kind === 'quote') && token) {
      renderPublicDocument(app, kind, token);
      return;
    }
  }

  // Ohne Login: Browsersprache als Vorschlag (Standard Deutsch); nach dem Login gilt users.locale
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
  // Passwort vergessen: ohne Anmeldung erreichbar (#/password-forgot, Link aus der Mail #/password-reset/<token>)
  if (path === '/password-forgot') {
    renderPasswordForgot(app);
    return;
  }
  if (path.startsWith('/password-reset/')) {
    renderPasswordReset(app, path.slice('/password-reset/'.length));
    return;
  }
  try {
    // optional=1: ohne Anmeldung kommt `{ user: null }` statt eines 401-Fehlers
    const res = await api.get('/auth/me?optional=1');
    if (!res.user) {
      renderAuth(app, onAuthSuccess);
      return;
    }
    setSession(res.user, res.company, res);
    renderShell();
    await startOnboarding(res.user.id);
    await route();
  } catch (e) {
    // Nur „nicht angemeldet“ führt zur Anmeldung; Überlast oder ein Serverfehler beenden keine gültige Sitzung
    if (!e.status || e.status === 401) {
      renderAuth(app, onAuthSuccess);
      return;
    }
    app.innerHTML = html`<div class="auth-wrap"><div class="auth-card"><h2>${at('app.error.title')}</h2>
      <p class="muted">${e.message}</p><button class="btn primary" id="boot-retry">${at('app.error.retry')}</button></div></div>`;
    $('#boot-retry', app).onclick = () => location.reload();
  }
})();
