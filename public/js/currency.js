// Documents in another currency than the company: exchange rate of an invoice, converted amount of an expense, and the note about what
// the reports leave out. Same rules as on the server (src/companyCurrency.js).
import { api } from './api.js';
import { money, date, html, icon, openModal, toast } from './ui.js';
import { checkForm, numberOf, numeric } from './numberInput.js';
import { at } from './i18n/admin.js';
import './i18n/locales/currency.js';

const code = (value) => String(value || '').trim().toUpperCase();
export const isForeign = (companyCurrency, currency) => !!code(currency) && code(currency) !== (code(companyCurrency) || 'EUR');
/** The server stores 1 when no rate was given. */
export const rateMissing = (companyCurrency, doc) => isForeign(companyCurrency, doc.currency) && Number(doc.exchange_rate) === 1;

/** The usual currencies, plus that of the company and of the document. */
export function currencyOptions(selected, companyCurrency) {
  const all = [...new Set(['EUR', 'CHF', 'USD', 'GBP', code(companyCurrency), code(selected)])].filter(Boolean);
  const current = code(selected) || code(companyCurrency) || 'EUR';
  return all.map((x) => html`<option value="${x}" ${x === current ? 'selected' : ''}>${x}</option>`);
}

/** Links to what a report left out (`skipped`), for a list of notes; null if nothing is missing. */
export function skippedText(skipped = []) {
  const missing = skipped.filter((s) => s.reason === 'currency');
  if (!missing.length) return null;
  const expenses = new Set(missing.filter((s) => s.type === 'expense').map((s) => s.id)).size;
  // An invoice and its payments need the same rate: name it once
  const invoices = [...new Map(missing.filter((s) => s.type !== 'expense').map((s) => [s.invoice_id || s.number, s])).values()];
  const links = invoices.slice(0, 10).map((s) => (s.invoice_id ? html`<a href="#/invoices/${s.invoice_id}">${s.number}</a>` : html`${s.number}`));
  if (invoices.length > 10) links.push(html`${at('currency.skipped_more', { count: invoices.length - 10 })}`);
  if (expenses) links.push(html`<a href="#/expenses?rate=missing">${at(expenses === 1 ? 'currency.skipped_expense' : 'currency.skipped_expenses', { count: expenses })}</a>`);
  return html`${at('currency.skipped')} ${links.map((l, i) => html`${i ? ', ' : ''}${l}`)}`;
}

/** The same as a box of its own, empty if nothing is missing. */
export function skippedNote(skipped) {
  const text = skippedText(skipped);
  return text ? html`<div class="export-note" data-skipped><p>${text}</p></div>` : '';
}

/** Sums of documents without a rate in their own currency, below the figure they are missing in. */
export const withoutRateText = (rows, field) => {
  const list = (rows || []).filter((r) => r[field]).map((r) => money(r[field], r.currency)).join(' + ');
  return list ? html`<div class="sub">${at('currency.without_rate', { amount: list })}</div>` : '';
};

/** Latest rate from the settings, null if there is none. */
export const storedRate = (currency) => api.get(`/exchange-rates/${encodeURIComponent(currency)}`).then((r) => r.data).catch(() => null);

export const rateText = (doc, companyCurrency) => at('currency.rate_value', { from: doc.currency, rate: Number(doc.exchange_rate).toLocaleString(at('currency.number_locale'), { maximumFractionDigits: 6 }), to: companyCurrency });

/** Dialog for the rate of an invoice, also after it was issued or paid. */
export async function openRateModal(doc, companyCurrency, onSaved) {
  const missing = rateMissing(companyCurrency, doc);
  const stored = missing ? await storedRate(doc.currency) : null;
  const value = missing ? (stored ? stored.rate : '') : Number(doc.exchange_rate);
  openModal({
    title: `${at('currency.rate')} · ${doc.number}`,
    bodyHtml: html`<form id="rate-form"><div class="field">
        <label for="rate-input">${at('currency.rate_label', { from: doc.currency, to: companyCurrency })}</label>
        <input ${numeric(value, { decimals: 6, min: 0.000001 })} id="rate-input" required aria-describedby="rate-preview rate-hint">
        <p class="mt-8 mb-0" id="rate-preview" role="status"></p>
        <p class="muted mt-8 mb-0" id="rate-hint">${stored ? `${at('currency.rate_stored', { date: date(stored.rate_date) })} ` : ''}${at('currency.rate_hint', { to: companyCurrency })} ${at('currency.rate_vat')}</p>
      </div></form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('common.action.save')}</button>`,
    onMount({ el, close, body }) {
      const form = /** @type {HTMLFormElement} */ (body.querySelector('form'));
      const input = /** @type {HTMLInputElement} */ (body.querySelector('#rate-input'));
      const save = /** @type {HTMLButtonElement} */ (el.querySelector('[data-save]'));
      const show = () => {
        const rate = numberOf(input);
        body.querySelector('#rate-preview').textContent = rate > 0
          ? at('currency.preview', { amount: money(doc.total, doc.currency), converted: money(doc.total * rate, companyCurrency) })
          : '';
      };
      input.oninput = show;
      show();
      el.querySelector('[data-cancel]').onclick = close;
      const submit = async () => {
        if (!checkForm(form)) return;
        save.disabled = true;
        try {
          await api.put(`/invoices/${doc.id}/exchange-rate`, { exchange_rate: numberOf(input) });
          toast(at('currency.rate_saved'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
          save.disabled = false;
        }
      };
      save.onclick = submit;
      form.onsubmit = (e) => { e.preventDefault(); submit(); };
    },
  });
}

/** Note on an invoice whose rate is missing, with the button for it. */
export const rateNote = (canWrite) => html`<div class="export-note" id="rate-missing"><p>${at('currency.rate_missing')}</p>
    ${canWrite ? html`<p><button class="btn sm" data-rate>${icon('edit')} ${at('currency.rate_enter')}</button></p>` : ''}</div>`;
