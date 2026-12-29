'use strict';

/**
 * Customer portal (public/js/views/portal.js): menu on phones, quote dialog, payments. The CSS hides the sidebar on narrow screens, so without a menu button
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
  '/api/portal/quotes': { data: [{ id: 3, number: 'AN-0003', quote_date: '2026-12-01', status: 'sent', total: 107.1, currency: 'EUR' }] },
  '/api/portal/quotes/3': {
    data: {
      id: 3, number: 'AN-0003', status: 'sent', currency: 'EUR', tax_mode: 'standard', subtotal: 100, discount_total: 10, tax_total: 17.1, total: 107.1,
      items: [{ description: 'Design', quantity: 2, unit_price: 50, tax_rate: 19, line_total: 100 }],
    },
  },
  '/api/portal/payments': {
    data: [
      { number: 'ZA-1', payment_date: '2026-12-02', invoice_number: 'RE-0001', amount: 10, method: 'bank_transfer' },
      { number: 'ZA-2', payment_date: '2026-12-03', invoice_number: 'RE-0001', amount: 10, method: 'voucher' },
    ],
  },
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

/** Rows of the totals in the open quote dialog. */
async function quoteTotals() {
  await openPortal();
  $('[data-tab="quotes"]').click();
  await settle();
  // jsdom has no canvas: a quote that is already accepted shows the same totals without the signature field
  $('[data-q="3"]').click();
  await settle();
  const rows = [...document.querySelectorAll('.modal .totals-box .row')].map((r) => [...r.children].map((c) => c.textContent?.replace(/\s/g, ' ')));
  const text = $('.modal').textContent || '';
  $('.modal-overlay').dispatchEvent(new dom.window.Event('bb-close'));
  return { rows, text };
}

test('Portal quote: subtotal, discount and VAT explain the total before the client accepts', async () => {
  const quote = ANSWERS['/api/portal/quotes/3'].data;
  quote.status = 'approved';
  const { rows, text } = await quoteTotals();
  assert.deepEqual(rows.map((r) => r[0]), ['Subtotal', 'Discount', 'VAT', 'Total']);
  const amounts = rows.map((r) => Number(r[1].replace(/[^\d-]/g, '')) / 100);
  assert.deepEqual(amounts, [100, -10, 17.1, 107.1]);
  assert.match(text, /19%/);
});

test('Portal quote of a small business: no VAT, but the note', async () => {
  Object.assign(ANSWERS['/api/portal/quotes/3'].data, { status: 'approved', tax_mode: 'small_business', discount_total: 0, tax_total: 0, total: 100 });
  const { rows, text } = await quoteTotals();
  assert.deepEqual(rows.map((r) => r[0]), ['Subtotal', 'Total']);
  assert.match(text, /section 19/);
});

test('Portal payments: readable payment methods, an unknown one stays as it is', async () => {
  await openPortal();
  $('[data-tab="payments"]').click();
  await settle();
  const methods = [...document.querySelectorAll('#portal-view tbody tr')].map((tr) => tr.lastElementChild?.textContent);
  assert.deepEqual(methods, ['Bank transfer', 'voucher']);
});
