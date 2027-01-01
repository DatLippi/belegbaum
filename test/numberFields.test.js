'use strict';

/**
 * Number fields (public/js/numberText.js, public/js/numberInput.js): what people write in German and English gives the amount they
 * mean, or a question. And every field for money, quantities and rates goes through them.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', 'public/js');
const load = (/** @type {string} */ file) => import(pathToFileURL(path.join(ROOT, file)).href);
/** @type {any} */
let text;
/** @type {any} */
let input;
/** @type {any} */
let ui;
/** @type {any} */
let i18n;
/** @type {Document} */
let doc;

test.before(async () => {
  const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
  doc = window.document;
  Object.assign(globalThis, { window, document: doc, Event: window.Event, FormData: window.FormData });
  text = await load('numberText.js');
  input = await load('numberInput.js');
  ui = await load('ui.js');
  i18n = await load('i18n/admin.js');
  input.wireNumberFields(doc);
});
test.beforeEach(() => {
  i18n.initAdminI18n('de');
  doc.body.innerHTML = '';
});

/** @returns {HTMLInputElement} */
function field(value = /** @type {any} */ (''), options = {}) {
  doc.body.innerHTML = String(ui.html`<form><label><span>Betrag</span><input ${input.numeric(value, options)} name="amount"></label></form>`);
  return /** @type {HTMLInputElement} */ (doc.querySelector('input'));
}
function type(/** @type {HTMLInputElement} */ el, /** @type {string} */ value) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const BOTH = [
  ['', ''], ['0', '0'], ['450', '450'], ['1234', '1234'], ['450,50', '450.5'], ['450.50', '450.5'], ['450,5', '450.5'],
  ['1.234,56', '1234.56'], ['1,234.56', '1234.56'], ['1.234.567,89', '1234567.89'], ['1,234,567.89', '1234567.89'],
  ['1.234.567', '1234567'], ['1,234,567', '1234567'], ['1 234,56', '1234.56'], ['1\u00a0234.56', '1234.56'], ["1'234.56", '1234.56'], ['12 345', '12345'],
  ['1.234,56 €', '1234.56'], ['€1,234.56', '1234.56'], ['450,50 EUR', '450.5'], [',5', '0.5'], ['5,', '5'], ['0,50', '0.5'], ['007', '7'],
  ['-450,50', '-450.5'], ['−1.234,56', '-1234.56'], ['-0', '0'], ['1234,50', '1234.5'], ['12,3400', '12.34'],
];
for (const locale of ['de', 'en']) {
  test(`reads both notations the same way, interface in ${locale}`, () => {
    i18n.initAdminI18n(locale);
    for (const [entered, value] of BOTH) assert.deepEqual(text.parseNumber(entered), { value }, `"${entered}"`);
  });
  test(`asks instead of guessing in a field with two decimals, interface in ${locale}`, () => {
    i18n.initAdminI18n(locale);
    for (const entered of ['1.234', '1,234']) assert.deepEqual(text.parseNumber(entered), { problem: 'ambiguous', readings: ['1234'] });
    assert.deepEqual(text.parseNumber('-12.500'), { problem: 'ambiguous', readings: ['-12500', '-12.5'] });
  });
}

test('with three decimals only the decimal separator of the interface language is clear', () => {
  assert.deepEqual(text.parseNumber('1,234', 4), { value: '1.234' });
  assert.deepEqual(text.parseNumber('1.234', 4), { problem: 'ambiguous', readings: ['1234', '1.234'] });
  i18n.initAdminI18n('en');
  assert.deepEqual(text.parseNumber('1.234', 4), { value: '1.234' });
  assert.deepEqual(text.parseNumber('1,234', 4), { problem: 'ambiguous', readings: ['1234', '1.234'] });
  assert.deepEqual(text.parseNumber('0,123', 4), { value: '0.123' }, 'nobody groups after a zero');
});

test('refuses what is no number and too many decimals', () => {
  for (const entered of [' ', '\u00a0', 'abc', '12a', '1.23.4', '1234.567,89', '1,23,456', '12.34,56', '.', ',', '-', '€', '1e5', '1 23', '--5']) {
    assert.deepEqual(text.parseNumber(entered), { problem: 'unreadable' }, `"${entered}"`);
  }
  assert.deepEqual(text.parseNumber('0,005'), { problem: 'decimals' });
  assert.deepEqual(text.parseNumber('19,5555', 3), { problem: 'decimals' });
});

test('a stored value stays as it is, in the notation of the interface', () => {
  assert.equal(field(1234.5).value, '1234,5');
  assert.equal(field(1.234).value, '1,234');
  assert.equal(input.fieldValue(field(1.234)), '1.234', 'older entry with more decimals');
  i18n.initAdminI18n('en');
  assert.equal(field(1234.5).value, '1234.5');
});

test('forms send a point as decimal separator, never an unclear number', () => {
  const el = field();
  type(el, '1.234,56');
  assert.deepEqual(ui.formToObject(el.form), { amount: '1234.56' });
  assert.equal(input.numberOf(el), 1234.56);
  type(el, '');
  assert.deepEqual(ui.formToObject(el.form), { amount: '' });
  assert.equal(input.numberOf(el), null);
  type(el, '1.234');
  assert.throws(() => ui.formToObject(el.form), /nicht eindeutig/);
  assert.ok(Number.isNaN(input.numberOf(el)));
  el.closest('label').hidden = true;
  assert.deepEqual(ui.formToObject(el.form), { amount: '' }, 'a hidden field does not apply');
});

test('the message offers the readings, and the chosen one counts', () => {
  const el = field('', { decimals: 4 });
  type(el, '1.234');
  const buttons = [...doc.querySelectorAll('.number-hint button')];
  assert.deepEqual(buttons.map((b) => b.textContent), ['1234', '1,234']);
  assert.equal(el.getAttribute('aria-invalid'), 'true');
  assert.equal(input.checkNumbers(doc), false);
  /** @type {HTMLButtonElement} */ (doc.querySelectorAll('.number-hint button')[0]).click();
  assert.equal(input.numberOf(el), 1234);
  assert.equal(doc.querySelector('.number-hint'), null);
  assert.equal(el.hasAttribute('aria-invalid'), false);
  assert.equal(input.checkNumbers(doc), true);
});

test('limits apply, and a form with an unclear number is not submitted', () => {
  const el = field('', { min: 0, max: 100 });
  let submitted = 0;
  el.form.addEventListener('submit', (e) => { e.preventDefault(); submitted++; });
  const submit = () => el.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  for (const [entered, count] of /** @type {[string, number][]} */ ([['-1', 0], ['100,01', 0], ['1.234', 0], ['100', 1]])) {
    type(el, entered);
    submit();
    assert.equal(submitted, count, entered);
  }
});

test('a VAT case that locks the tax field also ends the question about its number', async () => {
  const { bindVatCase } = await load('vatCase.js');
  doc.body.innerHTML = String(ui.html`<form><select id="vat-case"><option value="" selected></option><option value="reverse_charge"></option></select>
    <div class="field"><select id="vat-case-rate"></select></div><small id="vat-case-hint"></small><input ${input.numeric(0)} name="tax_amount"></form>`);
  const tax = /** @type {HTMLInputElement} */ (doc.querySelector('[name=tax_amount]'));
  const kind = /** @type {HTMLSelectElement} */ (doc.querySelector('#vat-case'));
  const choose = (/** @type {string} */ value) => { kind.value = value; kind.dispatchEvent(new Event('change', { bubbles: true })); };
  bindVatCase(tax.form);
  type(tax, '1.234');
  choose('reverse_charge');
  assert.equal(input.numberOf(tax), 0);
  assert.equal(doc.querySelector('.number-hint'), null);
  choose('');
  assert.equal(tax.value, '1.234', 'what was typed comes back');
  assert.equal(input.checkNumbers(doc), false, 'and is still not clear');
});

/* ---------- No field past the common way ---------- */

/** Whole numbers: days, counts, levels, years, ports and the next document number. */
const WHOLE = /(?:name|id|data-f)="(?:interval_count|valid_days|due_days|remaining_cycles|minutes|rb-limit|useful_life|opening_year|level|days_after_due|f-cd-days|cash_discount_days|payment_terms_days|reminder_before_days|\w+_next_number|smtp_port|port)"/;
/** Names that stand for money, quantities and rates. */
const AMOUNT = /(?:name|id|data-f)="[\w-]*(?:amount|price|quantity|percent|cost|budget|discount|fee|rate|counted)"/;

const sources = /** @type {string[]} */ (fs.readdirSync(ROOT, { recursive: true }))
  .filter((f) => f.endsWith('.js') && !f.startsWith('i18n'))
  .map((f) => ({ file: f, code: fs.readFileSync(path.join(ROOT, f), 'utf8') }));
/** Input tags of a template; an inserted value may contain ">". */
const tags = (/** @type {string} */ code) => code.match(/<input\b(?:\$\{(?:[^{}]|\{[^{}]*\})*\}|[^<>$])*>/g) || [];

test('every field for money, quantities and rates uses numeric()', () => {
  let amounts = 0;
  for (const { file, code } of sources) {
    for (const tag of tags(code)) {
      if (tag.includes('type="number"')) assert.match(tag, WHOLE, `${file}: use numeric() from numberInput.js instead of type="number": ${tag}`);
      if (tag.includes('${numeric(')) amounts++;
      else if (!/type="(?:checkbox|radio|hidden|date)"/.test(tag)) assert.doesNotMatch(tag, AMOUNT, `${file}: amount without numeric(): ${tag}`);
    }
    assert.equal((code.match(/type="number"/g) || []).length - tags(code).filter((t) => t.includes('type="number"')).length, 0,
      `${file}: type="number" outside a readable input tag`);
    assert.doesNotMatch(code, /\? 'number' :|\.type = 'number'|'type', 'number'/, `${file}: type "number" set by code`);
  }
  assert.ok(amounts >= 46, `only ${amounts} fields found, the search no longer works`);
});
