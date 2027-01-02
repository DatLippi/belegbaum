import { api } from '../api.js';
import { $, money, unitPrice, date, emptyState, html, legacyBadge } from '../ui.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/search.js';
import { categoryLabel } from './expenses.js';

export async function renderSearch(container, ctx, query = {}) {
  const q = query.q || '';
  const cur = ctx.company.currency;

  container.innerHTML = html`
    <div class="toolbar">
      <input class="search" id="search-q" placeholder="${at('search.placeholder')}" value="${q}">
      <button class="btn primary" id="search-go">${at('common.action.search')}</button>
    </div>
    <div id="search-results"></div>`;

  const go = () => {
    const v = $('#search-q', container).value.trim();
    if (v.length >= 2) location.hash = `#/search?q=${encodeURIComponent(v)}`;
  };
  $('#search-go', container).onclick = go;
  $('#search-q', container).onkeydown = (e) => {
    if (e.key === 'Enter') go();
  };
  $('#search-q', container).focus();

  const box = $('#search-results', container);
  if (q.length < 2) {
    box.innerHTML = html`<div class="card card-pad"><p class="muted" style="margin:0">${at('search.min_chars')}</p></div>`;
    return;
  }

  box.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
  const { results } = (await api.get(`/search?q=${encodeURIComponent(q)}`)).data;

  const block = (title, link, headers, rows) => {
    if (!rows || !rows.length) return '';
    const head = headers.map((h) => html`<th class="${h.num ? 'num' : ''}">${h.label}</th>`);
    const body = rows
      .map(
        (r) => html`<tr class="row-link" data-href="${link(r)}">${headers
          .map((h, i) => html`<td class="${h.num ? 'num' : ''}${i ? '' : ' stack-title'}">${h.value(r)}</td>`)}</tr>`
      );
    return html`<div class="card mt-16"><div class="section-title" style="padding:14px 16px 0"><h2>${title} <span class="badge neutral">${rows.length}</span></h2></div>
      <div class="table-wrap"><table class="stack"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></div>`;
  };

  const parts = [
    block(at('search.group.clients'), (r) => `#/clients/${r.id}`, [
      { label: at('common.field.name'), value: (r) => html`<strong>${r.name}</strong>` },
      { label: at('common.field.email'), value: (r) => r.email || '' },
      { label: at('common.field.city'), value: (r) => r.city || '' },
    ], results.clients),
    block(at('search.group.invoices'), (r) => `#/invoices/${r.id}`, [
      { label: at('search.col.number'), value: (r) => html`<strong>${r.number}</strong>${legacyBadge(r)}` },
      { label: at('common.field.client'), value: (r) => r.client_name || '' },
      { label: at('common.field.date'), value: (r) => date(r.invoice_date) },
      { label: at('search.col.total'), num: true, value: (r) => money(r.total, r.currency || cur) },
    ], results.invoices),
    block(at('search.group.quotes'), (r) => `#/quotes/${r.id}`, [
      { label: at('search.col.number'), value: (r) => html`<strong>${r.number}</strong>` },
      { label: at('common.field.client'), value: (r) => r.client_name || '' },
      { label: at('common.field.date'), value: (r) => date(r.quote_date) },
      { label: at('search.col.total'), num: true, value: (r) => money(r.total, r.currency || cur) },
    ], results.quotes),
    ...[['order_confirmations', '/order-confirmations'], ['delivery_notes', '/delivery-notes']].map(([group, base]) => block(at(`search.group.${group}`), (r) => `#${base}/${r.id}`, [
      { label: at('search.col.number'), value: (r) => html`<strong>${r.number}</strong>` },
      { label: at('common.field.client'), value: (r) => r.client_name || '' },
      { label: at('common.field.date'), value: (r) => date(r.document_date) },
    ], results[group])),
    block(at('search.group.payments'), () => `#/payments`, [
      { label: at('search.col.number'), value: (r) => r.number },
      { label: at('common.field.client'), value: (r) => r.client_name || '' },
      { label: at('common.field.date'), value: (r) => date(r.payment_date) },
      { label: at('common.field.amount'), num: true, value: (r) => money(r.amount, r.currency || cur) },
    ], results.payments),
    block(at('search.group.expenses'), () => `#/expenses`, [
      { label: at('common.field.vendor'), value: (r) => r.vendor || '' },
      { label: at('common.field.category'), value: (r) => (r.category ? categoryLabel(r.category) : '') },
      { label: at('common.field.date'), value: (r) => date(r.expense_date) },
      { label: at('common.field.amount'), num: true, value: (r) => money(r.amount, r.currency || cur) },
    ], results.expenses),
    block(at('search.group.products'), () => `#/products`, [
      { label: at('search.col.product'), value: (r) => html`<strong>${r.name}</strong>` },
      { label: at('search.col.unit'), value: (r) => r.unit || '' },
      { label: at('common.field.price'), num: true, value: (r) => unitPrice(r.price, cur) },
    ], results.products),
  ].filter(Boolean);

  // emptyState() escapes the message itself (it was escaped twice before)
  box.innerHTML = html`${parts.length ? parts : html`<div class="card card-pad">${emptyState(at('search.empty', { q }))}</div>`}`;
}
