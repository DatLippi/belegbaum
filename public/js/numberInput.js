// Input fields for amounts, quantities, rates and exchange rates: `<input ${numeric(value, { min: 0 })} name="amount">`. Read them only
// with formToObject(), fieldValue() or numberOf(), write them with setNumber(). test/numberFields.test.js refuses other ways.
import { at } from './i18n/admin.js';
import { html } from './ui.js';
import { applies, fieldValue, formatNumber, numberOf, problemText, readField } from './numberText.js';

export { fieldValue, numberOf };

/**
 * Attributes of a number field, including its value. `inputmode` brings up the number pad on phones.
 * @param {any} value  number or text with a point as decimal separator; null, undefined and '' leave the field empty
 * @param {{ decimals?: number, min?: number, max?: number, text?: string }} [options]  `decimals` like the column in the
 *   database; `text` was typed before the field was drawn again and is not clear yet
 */
export function numeric(value, { decimals = 2, min, max, text } = {}) {
  const shown = formatNumber(value);
  return html`type="text" inputmode="decimal" autocomplete="off" data-number="${decimals}"${min === undefined ? '' : html` data-min="${min}"`}${max === undefined ? '' : html` data-max="${max}"`} data-raw="${value ?? ''}" data-shown="${shown}" value="${text ?? shown}"`;
}

/** Fill a number field from the program. */
export function setNumber(/** @type {HTMLInputElement} */ input, /** @type {any} */ value) {
  input.dataset.raw = String(value ?? '');
  input.dataset.shown = formatNumber(value);
  input.value = input.dataset.shown;
  clearHint(input);
}

const isNumberField = (/** @type {any} */ el) => !!el?.matches?.('input[data-number]');
/** @type {WeakMap<HTMLInputElement, { box: HTMLElement, describedBy: string | null }>} */
const hints = new WeakMap();
let hintId = 0;

function clearHint(/** @type {HTMLInputElement} */ input) {
  const hint = hints.get(input);
  if (!hint) return;
  hint.box.remove();
  hints.delete(input);
  input.removeAttribute('aria-invalid');
  if (hint.describedBy) input.setAttribute('aria-describedby', hint.describedBy);
  else input.removeAttribute('aria-describedby');
}

/** Shows or removes the message below the field; `true` if the field is fine. */
function review(/** @type {HTMLInputElement} */ input) {
  clearHint(input);
  if (!applies(input)) return true;
  const read = readField(input);
  if (read.problem === undefined) return true;
  const box = document.createElement('small');
  box.className = 'number-hint';
  box.id = `number-hint-${++hintId}`;
  box.setAttribute('role', 'alert');
  box.innerHTML = String(html`<span>${problemText(input, read)}</span>${(read.readings || []).map((r) => html` <button type="button" class="btn sm" data-reading="${r}" aria-label="${at('numbers.take', { value: formatNumber(r) })}">${formatNumber(r)}</button>`)}`);
  for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (box.querySelectorAll('[data-reading]'))) {
    button.onclick = (e) => {
      e.preventDefault(); // the field may be inside a <label>
      if (input.readOnly) return;
      setNumber(input, button.dataset.reading);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.focus();
    };
  }
  hints.set(input, { box, describedBy: input.getAttribute('aria-describedby') });
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), box.id].filter(Boolean).join(' '));
  input.after(box);
  return false;
}

/**
 * Before saving: are all number fields below `root` clear? If not, the messages appear and the first field gets the focus.
 * @param {ParentNode} root
 */
export function checkNumbers(root) {
  const wrong = [.../** @type {NodeListOf<HTMLInputElement>} */ (root.querySelectorAll('input[data-number]'))].filter((input) => !review(input));
  for (const input of wrong) {
    const closed = /** @type {HTMLDetailsElement | null} */ (input.closest('details:not([open])'));
    if (closed) closed.open = true;
  }
  wrong[0]?.focus();
  return !wrong.length;
}

/** `reportValidity()` of the browser plus the number fields, which it knows nothing about. */
export const checkForm = (/** @type {HTMLFormElement} */ form) => form.reportValidity() && checkNumbers(form);

/** Once per page: messages when a field is left, and no form is submitted with a number that is not clear. */
export function wireNumberFields(/** @type {Document} */ doc) {
  doc.addEventListener('change', (e) => {
    if (isNumberField(e.target)) review(/** @type {HTMLInputElement} */ (e.target));
  });
  // While typing a message only disappears: "1.234" is on the way to "1.234,56"
  doc.addEventListener('input', (e) => {
    const input = /** @type {HTMLInputElement} */ (e.target);
    if (isNumberField(input) && readField(input).problem === undefined) clearHint(input);
  });
  doc.addEventListener('submit', (e) => {
    if (checkNumbers(/** @type {HTMLFormElement} */ (e.target))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}
