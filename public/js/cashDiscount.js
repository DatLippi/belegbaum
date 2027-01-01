// Cash discount (Skonto) in the payment dialogs and in the invoice editor. The server decides what is allowed
// (src/cashDiscount.js); the calculation here is only the preview while typing.
import { money, date, html, todayIso } from './ui.js';
import { numeric, setNumber } from './numberInput.js';
import { at } from './i18n/admin.js';
import './i18n/locales/discount.js';

const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Percentage without superfluous decimals, in the number format of the interface. */
const percentText = (n) => Number(n).toLocaleString(at('discount.number_locale'), { maximumFractionDigits: 2 });

/**
 * Preview of the terms in the editor: last day, discount and reduced amount; `null` while something is missing. `exempt` is
 * the part of the total without a discount (dunning fees).
 */
export function discountPreview({ percent, days, total, exempt = 0, invoiceDate }) {
  const p = Number(percent);
  const d = Number(days);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(invoiceDate || ''));
  if (!m || !(p > 0) || !Number.isInteger(d) || d < 1) return null;
  // In whole cents like the server, floats alone round 1.025 down
  const amount = Math.round((Math.round((Number(total) - exempt) * 100) * Math.round(p * 100)) / 10000) / 100;
  return { percent: p, until: todayIso(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + d)), amount, payable: cents(total - amount) };
}

/** Payment terms such as "ohne Abzug" contradict a discount on the same invoice. Same rule in src/cashDiscount.js. */
export const excludesDiscount = (terms) => /ohne\s+(jeden\s+)?abzug|rein\s+netto|without\s+(any\s+)?deduction|strictly\s+net/i.test(String(terms || ''));

/** "2 % bis 07.01.2027: 116,62 € statt 119,00 €" */
export const offerText = (offer, total, cur) =>
  at('discount.offer', { percent: percentText(offer.percent), until: date(offer.until), payable: money(offer.payable, cur), total: money(total, cur) });

/** Field for the discount in a payment dialog; the line below names what was agreed on the invoice. */
export const discountField = () => html`<div class="field">
    <label for="pay-discount">${at('discount.field')}</label>
    <input ${numeric('', { min: 0 })} name="cash_discount" id="pay-discount" aria-describedby="pay-discount-hint">
    <p class="muted mt-8 mb-0" id="pay-discount-hint" role="status"></p>
    <button type="button" class="btn sm mt-8" id="pay-discount-apply" hidden>${at('discount.apply')}</button>
  </div>`;

/**
 * Connects the field with the chosen invoice.
 * @param {HTMLElement} body  dialog with `amount`, `payment_date` and the field from discountField()
 * @param {string} fallbackCurrency
 * @returns {(invoice?: Record<string, any> | null) => void} call it when another invoice is chosen
 */
export function bindDiscount(body, fallbackCurrency) {
  const input = (/** @type {string} */ name) => /** @type {HTMLInputElement} */ (body.querySelector(`[name=${name}]`));
  const hint = /** @type {HTMLElement} */ (body.querySelector('#pay-discount-hint'));
  const apply = /** @type {HTMLButtonElement} */ (body.querySelector('#pay-discount-apply'));
  let invoice = /** @type {Record<string, any> | null} */ (null);
  const show = () => {
    const offer = invoice && invoice.cash_discount;
    const usable = !!offer && offer.available;
    apply.hidden = !usable;
    if (!usable) {
      hint.textContent = at(invoice ? 'discount.none_agreed' : 'discount.pick_invoice');
      return;
    }
    const late = input('payment_date').value > offer.until;
    hint.textContent = `${offerText(offer, invoice?.total, invoice?.currency || fallbackCurrency)}${late ? ` ${at('discount.late')}` : ''}`;
  };
  apply.onclick = () => {
    const offer = invoice?.cash_discount;
    if (!offer) return;
    setNumber(input('amount'), offer.payable.toFixed(2));
    setNumber(input('cash_discount'), offer.amount.toFixed(2));
  };
  input('payment_date').addEventListener('change', show);
  return (next = null) => {
    // A discount entered for one invoice must not end up on another one
    if (invoice && next !== invoice) setNumber(input('cash_discount'), '');
    invoice = next;
    input('cash_discount').disabled = !invoice;
    show();
  };
}
