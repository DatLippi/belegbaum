'use strict';

/**
 * Onboarding-Infoboxen (public/js/onboard.js, registerTooltip): erscheinen beim Überfahren und verschwinden wieder,
 * wenn die Maus das Ziel verlässt (O420: vorher blieben sie stehen und sammelten sich in der Seitenleiste).
 * Läuft in jsdom; das ES-Modul wird per dynamischem Import geladen.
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

/** Legt einen Seitenleisten-Link an, wie ihn die Kern-Infoboxen ansteuern. */
function link(href) {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = href;
  document.querySelector('.sidebar').appendChild(a);
  return a;
}

test('Infobox schließt beim Verlassen des Ziels und erscheint beim nächsten Überfahren wieder', async () => {
  const { registerTooltip } = await load();
  const a = link('#/banks');
  registerTooltip('t-leave', { selector: 'a[href="#/banks"]', textKey: 'onboard.tooltip.bank_import' });

  fire(a, 'mouseenter');
  assert.equal(tips().length, 1, 'beim Überfahren sichtbar');
  fire(a, 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0, 'nach dem Verlassen wieder weg');

  fire(a, 'mouseenter');
  assert.equal(tips().length, 1, 'beim nächsten Überfahren wieder da');
  fire(a, 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0);
});

test('Maus auf die Infobox selbst hält sie offen, Verlassen der Box schließt sie', async () => {
  const { registerTooltip } = await load();
  const a = link('#/dunning');
  registerTooltip('t-hold', { selector: 'a[href="#/dunning"]', textKey: 'onboard.tooltip.dunning' });

  fire(a, 'mouseenter');
  fire(a, 'mouseleave');
  const tip = tips()[0];
  fire(tip, 'mouseenter');
  await sleep(400);
  assert.equal(tips().length, 1, 'bleibt, solange die Maus auf der Box ist (× erreichbar)');
  fire(tip, 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0);
});

test('Über mehrere Links fahren: höchstens eine Infobox offen', async () => {
  const { registerTooltip } = await load();
  const hrefs = ['#/projects', '#/expenses', '#/reports'];
  for (const h of hrefs) link(h);
  for (const h of hrefs) registerTooltip(`t-many${h}`, { selector: `a[href="${h}"]`, textKey: 'onboard.tooltip.projects' });

  for (const h of hrefs) fire(document.querySelector(`a[href="${h}"]`), 'mouseenter');
  assert.equal(tips().length, 1, 'die neue ersetzt die alte');
  fire(document.querySelector('a[href="#/reports"]'), 'mouseleave');
  await sleep(400);
  assert.equal(tips().length, 0);
});

test('× blendet die Infobox für immer aus; Seitenwechsel schließt eine offene', async () => {
  const { registerTooltip } = await load();
  const a = link('#/invoices/new');
  registerTooltip('t-dismiss', { selector: 'a[href="#/invoices/new"]', textKey: 'onboard.tooltip.invoice_create' });

  fire(a, 'mouseenter');
  /** @type {any} */ (tips()[0].querySelector('.onboard-tooltip-dismiss')).click();
  assert.equal(tips().length, 0);
  fire(a, 'mouseenter');
  assert.equal(tips().length, 0, 'nach × nicht mehr');

  const b = link('#/settings');
  registerTooltip('t-hash', { selector: 'a[href="#/settings"]', textKey: 'onboard.tooltip.period_lock' });
  fire(b, 'mouseenter');
  assert.equal(tips().length, 1);
  dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  assert.equal(tips().length, 0, 'Seitenwechsel räumt auf');
});

test('Fokus auf dem Ziel: Klick aufs × schließt nicht schon beim Fokusverlust, sondern blendet aus', async () => {
  const { registerTooltip } = await load();
  const a = link('#/clients');
  registerTooltip('t-focus', { selector: 'a[href="#/clients"]', textKey: 'onboard.tooltip.einvoice' });

  a.focus();
  assert.equal(tips().length, 1, 'Fokus zeigt die Box');
  const tip = tips()[0];
  fire(tip, 'mouseenter');
  /** @type {any} */ (tip.querySelector('.onboard-tooltip-dismiss')).focus(); // Fokusverlust am Ziel
  await sleep(400);
  assert.equal(tips().length, 1, 'Box wartet auf den Klick');
  /** @type {any} */ (tip.querySelector('.onboard-tooltip-dismiss')).click();
  assert.equal(tips().length, 0);
  assert.equal(localStorage.getItem('bb-onboard:tooltip:t-focus:v1:null'), '1', 'als gesehen gemerkt');

  const b = link('#/products');
  registerTooltip('t-blur', { selector: 'a[href="#/products"]', textKey: 'onboard.tooltip.einvoice' });
  b.focus();
  b.blur();
  await sleep(400);
  assert.equal(tips().length, 0, 'Fokus weg ohne Maus auf der Box: schließt');
});
