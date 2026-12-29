'use strict';

/**
 * Customer portal on phones (public/js/views/portal.js): the CSS hides the sidebar on narrow screens, so without a menu button
 * clients reach neither their invoices nor the sign-out. Runs in jsdom with a stubbed API.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div><div id="modal-root"></div><div id="toast-root"></div></body></html>', { url: 'http://localhost/#/portal' });
for (const k of ['window', 'document', 'navigator', 'location', 'history', 'localStorage', 'HTMLElement', 'Element', 'Event', 'CustomEvent', 'MutationObserver']) {
  Object.defineProperty(global, k, { value: k === 'window' ? dom.window : dom.window[k], configurable: true, writable: true });
}
const { document } = dom.window;

const invoice = {
  id: 7, number: 'RE-0007', invoice_date: '2026-12-01', due_date: '2026-12-15', effective_status: 'sent',
  invoice_type: 'invoice', total: 119, balance: 119, payable: 119, currency: 'EUR',
};
const ANSWERS = {
  '/api/portal/me': { company: { name: 'Example Ltd', currency: 'EUR', locale: 'en' }, client: { name: 'Client Ltd', email: 'client@example.org' } },
  '/api/portal/summary': { data: { open: 119, paid: 0, invoice_count: 1 } },
  '/api/portal/invoices': { data: [invoice] },
  '/api/portal/quotes': { data: [] },
  '/api/portal/payments': { data: [] },
};
global.fetch = /** @type {any} */ (async (/** @type {string} */ url) => new Response(JSON.stringify(ANSWERS[url] ?? {}), { headers: { 'content-type': 'application/json' } }));

const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
const $ = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (document.querySelector(sel));
const isOpen = () => $('.sidebar').classList.contains('open');

/** Portal of a signed-in client. */
async function openPortal() {
  const { renderPortal } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'views', 'portal.js')).href);
  await renderPortal($('#app'));
  await settle();
}

test('Portal menu: the button opens the sidebar, moves the focus into it and says so to screen readers', async () => {
  await openPortal();
  const toggle = $('.topbar .menu-toggle');
  assert.ok(toggle, 'menu button in the header');
  assert.equal(toggle.getAttribute('aria-label'), 'Menu');
  assert.equal($(`#${toggle.getAttribute('aria-controls')}`), $('.sidebar'));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  assert.ok(isOpen());
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(document.activeElement, $('[data-tab="dashboard"]'));
});

test('Portal menu: every area and the sign-out can be reached with the keyboard', async () => {
  await openPortal();
  const tabs = /** @type {HTMLAnchorElement[]} */ ([...document.querySelectorAll('.sidebar [data-tab]')]);
  assert.deepEqual(tabs.map((a) => a.dataset.tab), ['dashboard', 'invoices', 'quotes', 'payments', 'profile']);
  for (const a of tabs) assert.ok(a.hasAttribute('href'), `${a.dataset.tab}: a link without href gets no focus`);
  assert.equal($('.sidebar #portal-logout').tagName, 'BUTTON');
});

test('Portal menu: Esc and a click beside it close the menu, the focus returns to the button', async () => {
  await openPortal();
  const toggle = $('.menu-toggle');
  toggle.click();
  document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(isOpen(), false);
  assert.equal(document.activeElement, toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  $('#portal-view').click();
  assert.equal(isOpen(), false);
});

test('Portal menu: choosing invoices closes the menu and shows them as labelled cards with the pay button', async () => {
  await openPortal();
  $('.menu-toggle').click();
  $('[data-tab="invoices"]').click();
  await settle();
  assert.equal(isOpen(), false);
  assert.equal($('[data-tab="invoices"]').getAttribute('aria-current'), 'page');
  assert.equal($('[data-tab="dashboard"]').hasAttribute('aria-current'), false);
  assert.ok($('#portal-view table').classList.contains('stack'));
  const cells = [...document.querySelectorAll('#portal-view tbody td')];
  assert.deepEqual(cells.map((td) => td.getAttribute('data-label')), [null, 'Date', 'Date of supply', 'Due', 'Status', 'Total', 'Balance', '']);
  assert.ok($('[data-pay="7"]').closest('td')?.classList.contains('stack-foot'), 'the pay button has a row of its own');
});
