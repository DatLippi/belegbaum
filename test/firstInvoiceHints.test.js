'use strict';

/**
 * Hints on the way to the first invoice, in jsdom with a replaced server: the mail dialog of a blocked installation, leaving the
 * tutorial while it loads, and the highlight of "Zeig es mir" on a slow connection.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const dom = new JSDOM(`<!DOCTYPE html><html><head><script src="/vendor/driver.js.iife.js"></script></head><body>
  <main id="view"></main><div id="modal-root"></div><div id="toast-root"></div></body></html>`, { url: 'http://localhost/', pretendToBeVisual: true });
for (const k of ['window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'HTMLElement', 'HTMLInputElement', 'Element', 'Event', 'CustomEvent', 'MutationObserver']) {
  Object.defineProperty(global, k, { value: k === 'window' ? dom.window : dom.window[k], configurable: true, writable: true });
}
const { document } = dom.window;
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
dom.window.scrollTo = () => {};
dom.window.HTMLElement.prototype.getBoundingClientRect = () => /** @type {any} */ ({ width: 10, height: 10, top: 0, left: 0 });
after(() => dom.window.close());

/** Answers by address (without the query). @type {Record<string, () => any>} */
let answers = {};
global.fetch = /** @type {any} */ (async (/** @type {string} */ url) => {
  const key = String(url).split('?')[0];
  if (!answers[key]) return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify(await answers[key]()), { headers: { 'content-type': 'application/json' } });
});
const load = (/** @type {string} */ file) => import(pathToFileURL(path.join(__dirname, '..', 'public/js', file)).href);
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const modal = (/** @type {string} */ sel) => document.querySelector(`#modal-root ${sel}`);

test('a blocked installation does not advise to set up a mail server', async () => {
  const { openMailDialog } = await load('views/documents.js');
  const { forgetInstance } = await load('instance.js');
  const open = async (/** @type {boolean} */ offline, /** @type {boolean} */ server, issues = false) => {
    const root = /** @type {HTMLElement} */ (document.getElementById('modal-root'));
    root.innerHTML = '';
    forgetInstance();
    answers = {
      '/api/instance': () => ({ offline }),
      '/api/invoices/1/email': () => ({ data: { to: 'kunde@example.org', mail_server: server, templates: [], subject: 'S', body: 'B' } }),
    };
    await openMailDialog({ id: 1, number: 'RE-1' }, { issues, settings: true, busy() {}, onSent() {} });
    return root.textContent || '';
  };
  for (const server of [false, true]) {
    assert.match(await open(true, server), /verschickt keine E-Mails/);
    assert.equal(modal('[data-setup]'), null, 'no way to settings that would not help');
    assert.ok(modal('[data-pdf]'), 'the PDF to send by hand');
  }
  await open(true, false, true);
  /** @type {HTMLElement} */ (modal('[data-close]')).click();
  assert.equal(modal('.modal-overlay'), null);
  assert.match(await open(false, false), /kein Mailserver eingerichtet/);
  assert.ok(modal('[data-setup]'));
  await open(false, true);
  assert.ok(modal('#mail-form'));
  /** @type {HTMLElement} */ (document.getElementById('modal-root')).innerHTML = '';
});

test('leaving the tutorial while it loads keeps the completion page for the next visit', async () => {
  const { renderTutorial } = await load('views/tutorial.js');
  const { startMission, missionStarted } = await load('tutorial/guide.js');
  const { CHAPTERS, MISSION } = await load('tutorial/chapters.js');
  const steps = CHAPTERS.flatMap((/** @type {any} */ c) => c.steps).filter((/** @type {any} */ s) => MISSION.includes(s.id));
  const facts = Object.fromEntries(steps.filter((/** @type {any} */ s) => s.fact).map((/** @type {any} */ s) => [s.fact, 1]));
  localStorage.setItem('bb-tutorial:manual:v1:' + (await load('tutorial/guide.js')).scopeId(), JSON.stringify(MISSION));
  const view = () => {
    const el = document.createElement('div');
    document.getElementById('view')?.replaceChildren(el);
    return el;
  };
  for (const slow of ['/api/onboard/progress', '/api/invoices']) {
    startMission();
    const left = view();
    answers = { '/api/onboard/progress': () => ({ facts }), '/api/invoices': () => ({ data: [] }) };
    const answer = answers[slow];
    answers[slow] = () => { left.remove(); return answer(); };
    await renderTutorial(left, {});
    assert.equal(missionStarted(), true, `left during ${slow}`);
    assert.equal(left.innerHTML, '');
    answers[slow] = answer;
    const back = view();
    await renderTutorial(back, {});
    assert.ok(back.querySelector('.tut-finish'), 'shown on the next visit');
    assert.equal(missionStarted(), false, 'and only once');
  }
});

test('the highlight does not cover a dialog that is already open', async () => {
  const { spotlight } = await load('onboard.js');
  let shown = 0;
  /** @type {any} */ (dom.window).driver = { js: { driver: () => ({ drive() { shown++; }, destroy() {} }) } };
  const view = /** @type {HTMLElement} */ (document.getElementById('view'));
  const root = /** @type {HTMLElement} */ (document.getElementById('modal-root'));
  const spot = { route: '/clients', target: '#new-client', title: 'T', text: 'X', backHash: '#/tutorial' };
  const start = () => {
    view.innerHTML = '';
    view.removeAttribute('data-path');
    return spotlight(spot);
  };
  const draw = () => { view.innerHTML = '<button id="new-client"></button>'; view.dataset.path = '/clients'; };
  const openDialog = () => { root.innerHTML = '<div class="modal-overlay"></div>'; };

  let running = start();
  draw();
  openDialog(); // faster than the search for the target
  assert.equal(await running, false);
  root.innerHTML = '';

  running = start();
  draw();
  await sleep(120); // the target is found, the page is just scrolling there
  openDialog();
  assert.equal(await running, false);
  assert.equal(shown, 0);
  root.innerHTML = '';

  running = start();
  draw();
  assert.equal(await running, true);
  assert.equal(shown, 1);
});
