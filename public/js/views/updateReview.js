// "Check after the update": which older documents an error of an earlier version touched, and what to do (src/updateReview.js).
import { api } from '../api.js';
import { $, $$, money, date, html, icon, toast, emptyState } from '../ui.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/currency.js';
import '../i18n/locales/updateReview.js';

const LIST_URL = 'https://github.com/DatLippi/belegbaum/blob/main/docs/nach-dem-update.md';
/** Entries shown before the list has to be opened. */
const SHORT = 8;

const counted = (key, count) => at(count === 1 ? `${key}_one` : key, { count });
const summary = () => api.get('/reports/update-review/summary').then((r) => r.data).catch(() => ({ total: 0, open: 0 }));

/** Puts the note on open points into `target`. It loads on its own, so the page does not wait for it. */
export async function fillReviewNote(target, ctx) {
  if (!target || !ctx.can('reports')) return;
  const { open } = await summary();
  if (open) target.innerHTML = html`<div class="export-note" data-review><p>${counted('updateReview.note', open)} <a href="#/update-review">${at('updateReview.note_link')}</a></p></div>`;
}

/** On the reports the way to the page stays, also once every point is settled. */
export async function fillReviewLink(target) {
  const { total } = await summary();
  if (total) target.innerHTML = html`<p class="mt-16 mb-0"><a href="#/update-review">${at('updateReview.reports_link')}</a></p>`;
}

const invoiceLink = (id, number) => html`<a href="#/invoices/${id}">${number}</a>`;

/** @returns {{ what: any, details: any[] }} the entry with its link, and what else helps to recognise it */
function describe(d, cur) {
  const amount = d.amount == null ? null : money(d.amount, cur);
  switch (d.type) {
    case 'invoice':
      return { what: invoiceLink(d.id, d.number), details: [] };
    case 'payment':
      return {
        what: d.invoice_id
          ? html`<a href="#/invoices/${d.invoice_id}">${at('updateReview.doc.payment_for', { number: d.number, invoice: d.invoice_number })}</a>`
          : html`<a href="#/payments">${at('updateReview.doc.payment_free', { number: d.number })}</a>`,
        details: [d.from_id && html`<a href="#/invoices/${d.from_id}">${at('updateReview.doc.from', { number: d.from_number })}</a>`],
      };
    case 'expense':
      return { what: html`<a href="#/expenses?rate=missing">${at('updateReview.doc.expense', { number: d.number })}</a>`, details: [] };
    case 'bank':
      return {
        what: html`<a href="#/banks">${d.number}</a>`,
        details: [d.right_amount == null ? amount : at('updateReview.doc.right_amount', { amount, right: money(d.right_amount, cur) })],
      };
    case 'cash':
      return { what: html`<a href="#/cash-book">${at('updateReview.doc.cash', { number: d.number })}</a>`, details: [d.name, amount] };
    case 'time':
      return { what: html`<a href="#/time">${d.number}</a>`, details: [at('updateReview.doc.right_date', { date: date(d.right_date) })] };
    case 'product':
      return {
        what: html`<a href="#/products">${d.number}</a>`,
        details: [at(d.missing > 0 ? 'updateReview.doc.stock_low' : 'updateReview.doc.stock_high', { quantity: Math.abs(d.missing).toLocaleString(at('currency.number_locale'), { maximumFractionDigits: 3 }) })],
      };
    case 'log':
      return {
        what: html`<a href="#/payments">${d.number || at('updateReview.doc.unnumbered')}</a>`,
        details: [d.name, at('updateReview.doc.missing', { amount, missing: money(d.missing, cur) })],
      };
    default: // recurring, recurring_quote, recurring_expense
      return { what: html`<a href="#/recurring">${d.number}</a>`, details: [] };
  }
}

const entry = (cur) => (d) => {
  const { what, details } = describe(d, cur);
  return html`<li>${what}${[d.date && date(d.date), ...details].filter(Boolean).map((x) => html`<span class="muted"> · ${x}</span>`)}</li>`;
};

function documents(point, cur) {
  if (!point.count) return '';
  const row = entry(cur);
  const rest = point.documents.slice(SHORT);
  return html`<p class="review-count">${counted('updateReview.documents', point.count)}</p>
    <ul class="review-docs">${point.documents.slice(0, SHORT).map(row)}</ul>
    ${rest.length ? html`<details class="review-more"><summary>${at('updateReview.more', { count: rest.length })}</summary>
      <ul class="review-docs">${rest.map(row)}</ul>
      ${point.count > point.documents.length ? html`<p class="muted">${at('updateReview.cut', { shown: point.documents.length, count: point.count })}</p>` : ''}
    </details>` : ''}`;
}

const card = (point, cur, write) => html`<article class="card card-pad review-point" data-point="${point.id}">
    <h3>${at(`updateReview.check.${point.id}.title`)}</h3>
    <p>${at(`updateReview.check.${point.id}.text`)}</p>
    <p><strong>${at('updateReview.todo')}</strong> ${at(`updateReview.check.${point.id}.todo`)}</p>
    ${documents(point, cur)}
    <div class="review-foot">
      <p class="muted">${at('updateReview.affects', { list: point.reports.map((r) => at(`updateReview.report.${r}`)).join(', ') })}<br>${at('updateReview.fixed', { version: point.fixed })}${point.done_at ? html` · ${at('updateReview.done_at', { date: date(point.done_at) })}` : ''}</p>
      ${write ? html`<button class="btn sm" data-settle="${point.id}" data-value="${point.done_at ? 'false' : 'true'}">${point.done_at ? at('updateReview.undo') : html`${icon('check')} ${at('updateReview.done')}`}</button>` : ''}
    </div>
  </article>`;

export async function renderUpdateReview(container, ctx) {
  container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
  const cur = ctx.company.currency;
  const write = ctx.can('reports', 'write');
  let d;
  try {
    d = (await api.get('/reports/update-review')).data;
  } catch (e) {
    container.innerHTML = html`<div class="card card-pad">${at('common.error.prefix', { message: e.message })}</div>`;
    return;
  }

  const draw = () => {
    const open = d.points.filter((p) => !p.done_at);
    const done = d.points.filter((p) => p.done_at);
    const group = (key, points) => (points.length ? html`<section class="review-group"><h2>${at(key)}</h2>${points.map((p) => card(p, cur, write))}</section>` : '');
    const hidden = d.hidden ? html`<p class="muted">${counted('updateReview.hidden', d.hidden)}</p>` : '';
    const limits = html`<p class="muted">${at('updateReview.limits')} <a href="${LIST_URL}" target="_blank" rel="noopener noreferrer">${at('updateReview.limits_link')}</a>.</p>`;
    container.innerHTML = html`<div class="review">
      ${d.points.length
        ? html`<div class="review-intro"><p>${at('updateReview.intro')}</p>${open.length ? html`<p>${at('updateReview.locked')}</p>` : html`<p><strong>${at('updateReview.all_done')}</strong></p>`}</div>`
        : d.hidden ? '' : html`<div class="card">${emptyState(at('updateReview.empty'), { valueProp: at('updateReview.empty_text') })}</div>`}
      ${group('updateReview.group.tax', open.filter((p) => p.tax))}
      ${group('updateReview.group.other', open.filter((p) => !p.tax))}
      ${group('updateReview.group.done', done)}
      ${hidden}${limits}
    </div>`;
    $$('[data-settle]', container).forEach((b) => (b.onclick = () => settle(/** @type {HTMLButtonElement} */ (b))));
  };

  const settle = async (button) => {
    const id = button.dataset.settle;
    const value = button.dataset.value === 'true';
    button.disabled = true;
    try {
      await api.put(`/reports/update-review/${id}`, { done: value });
      d.points.find((p) => p.id === id).done_at = value ? new Date().toISOString() : null;
      // The point moves to another group: the keyboard goes on with the next one
      const next = button.closest('.review-point').nextElementSibling?.getAttribute('data-point') || id;
      // Another page may be open by now, in the same element
      if (!button.isConnected) return;
      draw();
      /** @type {HTMLElement | null} */ ($(`[data-point="${next}"] [data-settle]`, container))?.focus({ preventScroll: true });
      toast(at(value ? 'updateReview.toast.done' : 'updateReview.toast.undo'), 'success');
    } catch (e) {
      toast(e.message, 'error');
      button.disabled = false;
    }
  };

  draw();
}
