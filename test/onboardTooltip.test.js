'use strict';

/**
 * Onboarding info boxes (public/js/onboard.js, registerTooltip): appear on hover and disappear again when the mouse
 * leaves the target (before, they stayed and piled up in the sidebar).
 * Runs in jsdom; the ES module is loaded by dynamic import.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!DOCTYPE html><html><body><nav class="sidebar"></nav></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
for (const [k, v] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  location: dom.window.location,
  localStorage: dom.window.localStorage,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
})) {
  Object.defineProperty(global, k, { value: v, configurable: true, writable: true });
}

const { document } = dom.window;
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'onboard.js')).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tips = () => document.querySelectorAll('.onboard-tooltip');
const fire = (el, type) => el.dispatchEvent(new dom.window.Event(type, { bubbles: false }));

/** Creates a sidebar link like the ones the core info boxes address. */
function link(href) {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = href;
  document.querySelector('.sidebar').appendChild(a);
  return a;
}

test('the tooltip closes when leaving the target and appears again on the next hover', async () => {
  const { registerTooltip } = await load();
  const a = link('#/banks');
  registerTooltip('t-leave', { selector: 'a[href="#/banks"]', textKey: 'onboard.tooltip.bank_import' });

  fire(a, 'mouseenter');
  assert.equal(tips().length, 1, 'visible on hover');
  fire(a, 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0, 'gone again after leaving');

  fire(a, 'mouseenter');
  assert.equal(tips().length, 1, 'there again on the next hover');
  fire(a, 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0);
});

test('the mouse on the tooltip itself keeps it open, leaving the box closes it', async () => {
  const { registerTooltip } = await load();
  const a = link('#/dunning');
  registerTooltip('t-hold', { selector: 'a[href="#/dunning"]', textKey: 'onboard.tooltip.dunning' });

  fire(a, 'mouseenter');
  fire(a, 'mouseleave');
  const tip = tips()[0];
  fire(tip, 'mouseenter');
  await sleep(400);
  assert.equal(tips().length, 1, 'stays as long as the mouse is on the box (× can be reached)');
  fire(tip, 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0);
});

test('moving across several links: at most one tooltip open', async () => {
  const { registerTooltip } = await load();
  const hrefs = ['#/projects', '#/expenses', '#/reports'];
  for (const h of hrefs) link(h);
  for (const h of hrefs) registerTooltip(`t-many${h}`, { selector: `a[href="${h}"]`, textKey: 'onboard.tooltip.projects' });

  for (const h of hrefs) fire(document.querySelector(`a[href="${h}"]`), 'mouseenter');
  assert.equal(tips().length, 1, 'the new one replaces the old one');
  fire(document.querySelector('a[href="#/reports"]'), 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0);
});

test('× hides the tooltip for good; a change of page closes an open one', async () => {
  const { registerTooltip } = await load();
  const a = link('#/invoices/new');
  registerTooltip('t-dismiss', { selector: 'a[href="#/invoices/new"]', textKey: 'onboard.tooltip.invoice_create' });

  fire(a, 'mouseenter');
  /** @type {any} */ (tips()[0].querySelector('.onboard-tooltip-dismiss')).click();
  assert.equal(tips().length, 0);
  fire(a, 'mouseenter');
  assert.equal(tips().length, 0, 'not again after ×');

  const b = link('#/settings');
  registerTooltip('t-hash', { selector: 'a[href="#/settings"]', textKey: 'onboard.tooltip.period_lock' });
  fire(b, 'mouseenter');
  assert.equal(tips().length, 1);
  dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  assert.equal(tips().length, 0, 'a change of page tidies up');
});

test('focus on the target: a click on × does not close it on losing the focus but hides it for good', async () => {
  const { registerTooltip } = await load();
  const a = link('#/clients');
  registerTooltip('t-focus', { selector: 'a[href="#/clients"]', textKey: 'onboard.tooltip.einvoice' });

  a.focus();
  assert.equal(tips().length, 1, 'focus shows the box');
  const tip = tips()[0];
  fire(tip, 'mouseenter');
  /** @type {any} */ (tip.querySelector('.onboard-tooltip-dismiss')).focus(); // Loss of focus at the target
  await sleep(400);
  assert.equal(tips().length, 1, 'the box waits for the click');
  /** @type {any} */ (tip.querySelector('.onboard-tooltip-dismiss')).click();
  assert.equal(tips().length, 0);
  assert.equal(localStorage.getItem('bb-onboard:tooltip:t-focus:v1:null'), '1', 'remembered as seen');

  const b = link('#/products');
  registerTooltip('t-blur', { selector: 'a[href="#/products"]', textKey: 'onboard.tooltip.einvoice' });
  b.focus();
  b.blur();
  await sleep(400);
  assert.equal(tips().length, 0, 'focus gone without the mouse on the box: closes');
});
