// Order confirmations and delivery notes: list, detail page (a draft is edited right there) and the card on quote and invoice.
import { api, downloadPdf } from '../api.js';
import { $, $$, money, unitPrice, number, date, statusBadge, toast, confirmDialog, emptyState, debounce, qs, html, icon } from '../ui.js';
import { checkForm, fieldValue, numeric } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/orders.js';

/** `module`: right for the document type, `parent`: the list it belongs to. */
const KIND = {
  order_confirmation: { base: '/order-confirmations', module: 'quotes', parent: '/quotes' },
  delivery_note: { base: '/delivery-notes', module: 'invoices', parent: '/invoices' },
};
const TEXT = {
  order_confirmation: {
    plural: 'orders.confirmation.plural', empty: 'orders.confirmation.empty', value: 'orders.confirmation.empty_value', parent: 'orders.confirmation.to_parent',
    create: 'orders.confirmation.create', created: 'orders.confirmation.created', issue: 'orders.confirmation.issue_confirm',
    delivery_date: 'orders.confirmation.delivery_date', hint: 'orders.confirmation.hint',
  },
  delivery_note: {
    plural: 'orders.delivery.plural', empty: 'orders.delivery.empty', value: 'orders.delivery.empty_value', parent: 'orders.delivery.to_parent',
    create: 'orders.delivery.create', created: 'orders.delivery.created', issue: 'orders.delivery.issue_confirm',
    delivery_date: 'orders.delivery.delivery_date', hint: 'orders.delivery.hint',
  },
};
const ot = (/** @type {string} */ kind, /** @type {string} */ key, vars = undefined) => at(TEXT[kind][key], vars);
const PAGE = 50;

const spinner = () => html`<div class="empty"><span class="spinner"></span></div>`;
const sourceText = (/** @type {any} */ d) => at(d.source_kind === 'quote' ? 'orders.source.quote' : 'orders.source.invoice', { number: d.source_number });

/** Quantity with as many decimals as it has. */
const amount = (/** @type {number} */ n) => number(n, (String(n).split('.')[1] || '').length);

/** Run a request and show its error; `null` if it failed. */
async function attempt(/** @type {() => Promise<any>} */ run) {
  try {
    return (await run()) ?? true;
  } catch (e) {
    toast(/** @type {Error} */ (e).message, 'error');
    return null;
  }
}

/** Link from the list of quotes or invoices to the documents made from them. */
export function orderListLink(/** @type {any} */ ctx, /** @type {'quote' | 'invoice'} */ source) {
  const kind = source === 'quote' ? 'order_confirmation' : 'delivery_note';
  return ctx.can(KIND[kind].module) ? html`<a class="btn" href="#${KIND[kind].base}">${ot(kind, 'plural')}</a>` : '';
}

/**
 * What can be created from a quote or an invoice.
 * @param {any} ctx
 * @param {'quote' | 'invoice'} source
 * @param {any} d
 */
export function orderActions(ctx, source, d) {
  const possible = source === 'quote'
    ? d.status !== 'expired'
    : d.status !== 'cancelled' && !d.is_deposit && !d.is_legacy && ['invoice', 'proforma'].includes(d.invoice_type || 'invoice');
  if (!possible) return [];
  const confirmed = (d.order_documents || []).some((/** @type {any} */ x) => x.kind === 'order_confirmation' && x.status !== 'cancelled');
  return [
    source === 'quote' && !confirmed && ctx.can('quotes', 'write')
      ? html`<button class="dropdown-item" role="menuitem" data-order="order_confirmation">${icon('check')} ${ot('order_confirmation', 'create')}</button>` : '',
    ctx.can('invoices', 'write') && (source === 'invoice' || ['approved', 'converted'].includes(d.status) || ctx.can('quotes', 'write'))
      ? html`<button class="dropdown-item" role="menuitem" data-order="delivery_note">${icon('truck')} ${ot('delivery_note', 'create')}</button>` : '',
  ].filter(Boolean);
}

/** Handlers for the buttons of `orderActions`. A quote that is still open is marked as accepted first, after a question. */
export function bindOrderActions(/** @type {any} */ root, /** @type {'quote' | 'invoice'} */ source, /** @type {any} */ d, /** @type {() => any} */ redraw) {
  $$('[data-order]', root).forEach((/** @type {any} */ btn) => {
    btn.onclick = async () => {
      const kind = btn.dataset.order;
      const open = source === 'quote' && !['approved', 'converted'].includes(d.status);
      if (open && !(await confirmDialog(at('orders.accept_first', { number: d.number }), { danger: false, okLabel: at('orders.accept_ok') }))) return;
      btn.disabled = true;
      let accepted = false;
      const done = await attempt(async () => {
        if (open) {
          await api.post(`/quotes/${d.id}/status`, { status: 'approved' });
          accepted = true;
        }
        return (await api.post(KIND[kind].base, { [`${source}_id`]: d.id })).data;
      });
      btn.disabled = false;
      // The quote stays accepted even if the document could not be created: show that
      if (!done && accepted) await attempt(redraw);
      if (!done) return;
      toast(ot(kind, 'created', { number: done.number }), 'success');
      location.hash = `#${KIND[kind].base}/${done.id}`;
    };
  });
}

/** Card on a quote or an invoice with the documents of the same order. */
export function orderCard(/** @type {any} */ d) {
  const list = d.order_documents || [];
  if (!list.length) return '';
  return html`<div class="card card-pad mt-16">
    <div class="section-title"><h2>${at('orders.card.title')}</h2></div>
    <div class="table-wrap"><table class="stack stack-full">
      <thead><tr><th>${at('orders.col.number')}</th><th>${at('common.field.type')}</th><th>${at('common.field.date')}</th><th>${at('common.field.status')}</th></tr></thead>
      <tbody>${list.map((/** @type {any} */ x) => html`<tr>
        <td class="stack-title nowrap"><a href="#${KIND[x.kind].base}/${x.id}">${x.number}</a></td>
        <td>${at(`orders.kind.${x.kind}`)}</td><td>${date(x.document_date)}</td><td>${statusBadge(x.status)}</td>
      </tr>`)}</tbody>
    </table></div>
  </div>`;
}

/* ============================ LIST ============================ */

export async function renderOrderDocuments(/** @type {any} */ container, /** @type {any} */ ctx, /** @type {string} */ kind) {
  const meta = KIND[kind];
  const state = { q: '', status: '', limit: PAGE, offset: 0 };
  const priced = kind === 'order_confirmation';

  container.innerHTML = html`
    <div class="toolbar">
      <a class="btn" href="#${meta.parent}">${icon('back')} ${ot(kind, 'parent')}</a>
      <input class="search" id="order-search" aria-label="${at('orders.list.search')}" placeholder="${at('orders.list.search')}">
      <div class="pill-tabs">
        ${['', 'draft', 'issued', 'cancelled'].map((s) => html`<button data-status="${s}" class="${s ? '' : 'active'}">${s ? at(`common.status.${s}`) : at('common.word.all')}</button>`)}
      </div>
    </div>
    <div id="order-list">${spinner()}</div>`;
  const listEl = $('#order-list', container);

  let request = 0;
  const draw = async () => {
    const mine = ++request;
    const res = await api.get(`${meta.base}${qs(state)}`);
    if (mine !== request || !listEl.isConnected) return; // a newer search has overtaken this one
    const rows = res.data;
    const columns = priced ? 6 : 5;
    listEl.innerHTML = html`
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('orders.col.number')}</th><th>${at('common.field.client')}</th><th>${at('orders.col.source')}</th><th>${at('common.field.date')}</th><th>${at('common.field.status')}</th>${priced ? html`<th class="num">${at('common.word.total')}</th>` : ''}</tr></thead>
        <tbody>${rows.length ? rows.map((/** @type {any} */ d) => html`<tr class="row-link" data-href="#${meta.base}/${d.id}">
          <td class="nowrap stack-title"><strong>${d.number}</strong></td><td>${d.client_name}</td><td>${sourceText(d)}</td>
          <td>${date(d.document_date)}</td><td>${statusBadge(d.status)}</td>${priced ? html`<td class="num">${money(d.total, d.currency)}</td>` : ''}
        </tr>`) : html`<tr><td colspan="${columns}">${state.q || state.status
          ? emptyState(at('orders.list.no_match'))
          : emptyState(ot(kind, 'empty'), { illustration: 'invoice', valueProp: ot(kind, 'value'), actionHtml: html`<a class="btn primary" href="#${meta.parent}">${ot(kind, 'parent')}</a>` })}</td></tr>`}</tbody>
      </table></div></div>
      ${res.total > PAGE ? html`<div class="flex-between mt-16">
        <span class="muted">${at('orders.list.range', { from: state.offset + 1, to: state.offset + rows.length, total: res.total })}</span>
        <div class="btn-group">
          <button class="btn" data-page="-1" ${state.offset ? '' : 'disabled'}>${icon('back')} ${at('common.action.back')}</button>
          <button class="btn" data-page="1" ${state.offset + PAGE < res.total ? '' : 'disabled'}>${at('orders.list.next')} ${icon('arrow')}</button>
        </div>
      </div>` : ''}`;
    $$('[data-page]', listEl).forEach((/** @type {any} */ b) => {
      b.onclick = () => { state.offset = Math.max(0, state.offset + PAGE * Number(b.dataset.page)); void attempt(draw); };
    });
  };

  const search = debounce((/** @type {string} */ v) => { state.q = v.trim(); state.offset = 0; void attempt(draw); }, 350);
  $('#order-search', container).oninput = (/** @type {any} */ e) => search(e.target.value);
  $$('[data-status]', container).forEach((/** @type {any} */ b) => {
    b.onclick = () => {
      $$('[data-status]', container).forEach((/** @type {any} */ x) => x.classList.toggle('active', x === b));
      state.status = b.dataset.status;
      state.offset = 0;
      void attempt(draw);
    };
  });
  await draw();
}

/* ============================ DETAIL ============================ */

export async function renderOrderDocument(/** @type {any} */ container, /** @type {any} */ ctx, /** @type {string} */ kind, /** @type {number} */ id) {
  const meta = KIND[kind];
  container.innerHTML = spinner();
  const d = (await api.get(`${meta.base}/${id}`)).data;
  const priced = kind === 'order_confirmation';
  const canWrite = ctx.can(meta.module, 'write');
  const editing = d.status === 'draft' && canWrite;
  const redraw = () => renderOrderDocument(container, ctx, kind, id);

  const sourcePath = d.source_kind === 'quote' ? 'quotes' : 'invoices';
  const sourceId = d.source_kind === 'quote' ? d.quote_id : d.invoice_id;
  const source = sourceId && ctx.can(sourcePath) ? html`<a href="#/${sourcePath}/${sourceId}">${sourceText(d)}</a>` : sourceText(d);
  const row = (/** @type {string} */ label, /** @type {any} */ value) => html`<div class="flex-between" style="padding:5px 0"><span class="muted">${label}</span><strong>${value}</strong></div>`;
  const input = (/** @type {string} */ name, /** @type {string} */ label, type = 'text') =>
    html`<div class="field"><label for="o-${name}">${label}</label><input id="o-${name}" name="${name}" type="${type}" value="${d[name] || ''}" ${name === 'document_date' ? 'required' : ''}></div>`;
  const area = (/** @type {string} */ name, /** @type {string} */ label, placeholder = '') =>
    html`<div class="field"><label for="o-${name}">${label}</label><textarea id="o-${name}" name="${name}" maxlength="5000" placeholder="${placeholder}">${d[name] || ''}</textarea></div>`;

  const quantity = (/** @type {any} */ it) => editing && !priced
    ? html`<input ${numeric(it.quantity, { decimals: 4, min: 0 })} required data-quantity="${it.id}" aria-label="${at('orders.quantity_of', { item: it.description })}" style="width:110px;text-align:right">`
    : amount(it.quantity);
  const itemsTable = html`<div class="table-wrap"><table class="${priced ? 'items-stack' : ''}">
    <thead><tr><th>#</th><th>${at('common.field.description')}</th><th class="num">${at('common.field.quantity')}</th>${priced ? html`<th class="num">${at('common.field.price')}</th><th class="num">${at('orders.col.vat')}</th><th class="num">${at('common.field.amount')}</th>` : ''}</tr></thead>
    <tbody>${d.items.map((/** @type {any} */ it, /** @type {number} */ i) => html`<tr>
      <td>${i + 1}</td><td style="white-space:normal">${it.description}</td><td class="num" data-label="${at('common.field.quantity')}">${quantity(it)}</td>
      ${priced ? html`<td class="num" data-label="${at('common.field.price')}">${unitPrice(it.unit_price, d.currency)}</td><td class="num" data-label="${at('orders.col.vat')}">${it.tax_rate}%</td><td class="num">${money(it.line_total, d.currency)}</td>` : ''}
    </tr>`)}</tbody>
  </table></div>`;

  const total = (/** @type {string} */ label, /** @type {string} */ value, cls = '') => html`<div class="row ${cls}"><span>${label}</span><span>${value}</span></div>`;
  const totals = priced ? html`<div class="totals-box mt-16">
    ${total(at('orders.totals.subtotal'), money(d.subtotal, d.currency))}
    ${d.discount_total > 0 ? total(at('orders.totals.discount'), `- ${money(d.discount_total, d.currency)}`) : ''}
    ${total(at('orders.totals.vat'), money(d.tax_total, d.currency))}
    ${total(at('common.word.total'), money(d.total, d.currency), 'total')}
  </div>` : '';

  const texts = priced ? ['notes', 'terms'] : ['delivery_address', 'notes'];
  const details = editing ? html`
      <div class="form-row">${input('document_date', at('common.field.date'), 'date')}${input('delivery_date', ot(kind, 'delivery_date'), 'date')}</div>
      ${input('po_number', at('orders.field.po_number'))}
      ${priced ? '' : area('delivery_address', at('orders.field.delivery_address'), at('orders.field.delivery_address_ph'))}
      ${area('notes', at('orders.field.notes'))}
      ${priced ? html`${area('terms', at('orders.field.terms'))}${area('footer', at('orders.field.footer'))}` : ''}`
    : html`
      ${row(at('common.field.date'), date(d.document_date))}
      ${d.delivery_date ? row(ot(kind, 'delivery_date'), date(d.delivery_date)) : ''}
      ${d.po_number ? row(at('orders.field.po_number'), d.po_number) : ''}
      ${texts.filter((f) => d[f]).map((f) => html`<div class="mt-16"><h3 style="font-size:13px">${at(`orders.field.${f}`)}</h3><p class="muted mb-0" style="white-space:pre-line">${d[f]}</p></div>`)}`;

  container.innerHTML = html`
    <form id="order-form">
    <div class="flex-between doc-head">
      <div>
        <a href="#${meta.base}" class="muted">${icon('back')} ${ot(kind, 'plural')}</a>
        <h2 style="margin:8px 0 2px">${d.number} ${statusBadge(d.status)}</h2>
        <div class="muted">${at('orders.for')} <a href="#/clients/${d.client_id}">${d.client ? d.client.name : ''}</a> · ${source}</div>
      </div>
      <div class="action-bar">
        ${editing ? html`<button type="button" class="btn primary" id="order-issue">${icon('check')} ${at('orders.issue')}</button>
          <button class="btn" type="submit">${at('common.action.save')}</button>` : ''}
        <button type="button" class="btn${editing ? '' : ' primary'}" id="order-pdf">${icon('download')} PDF</button>
        ${editing ? html`<button type="button" class="btn" id="order-delete">${icon('trash')} ${at('common.action.delete')}</button>` : ''}
        ${d.status === 'issued' && canWrite ? html`<button type="button" class="btn" id="order-cancel">${at('orders.cancel')}</button>` : ''}
      </div>
    </div>
    <div class="grid cols-2 mt-16 doc-body">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('orders.items')}</h2></div>
        ${itemsTable}${totals}
        ${editing ? html`<p class="muted mb-0">${ot(kind, 'hint')}</p>` : ''}
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('common.action.details')}</h2></div>
        ${details}
      </div>
    </div>
    </form>`;

  const form = /** @type {any} */ ($('#order-form', container));
  const values = () => ({
    ...Object.fromEntries(new FormData(form)),
    ...(priced ? {} : { items: $$('[data-quantity]', form).map((/** @type {any} */ el) => ({ id: Number(el.dataset.quantity), quantity: fieldValue(el) })) }),
  });
  let saved = JSON.stringify(values());
  let version = d.updated_at;
  /** Save the draft if something was changed; `false` if that is not possible. */
  const save = async () => {
    if (!editing) return true;
    if (!checkForm(form)) return false;
    const body = values();
    if (JSON.stringify(body) === saved) return true;
    const res = await attempt(() => api.put(`${meta.base}/${id}`, { ...body, expected_updated_at: version }));
    if (!res) return false;
    saved = JSON.stringify(body);
    version = res.data.updated_at;
    return true;
  };
  /** Nothing may start twice while a request is on its way. */
  const busy = async (/** @type {() => Promise<any>} */ run) => {
    const buttons = $$('.action-bar .btn', form);
    buttons.forEach((/** @type {any} */ b) => { b.disabled = true; });
    try {
      await run();
    } finally {
      buttons.forEach((/** @type {any} */ b) => { b.disabled = false; });
    }
  };
  const on = (/** @type {string} */ selector, /** @type {() => Promise<any>} */ run) => {
    const btn = $(selector, form);
    if (btn) btn.onclick = () => busy(run);
  };

  form.onsubmit = (/** @type {Event} */ e) => {
    e.preventDefault();
    if (editing) void busy(async () => { if (await save()) toast(at('common.state.saved'), 'success'); });
  };
  // The PDF shows what is on the screen: save first
  on('#order-pdf', async () => { if (await save()) await attempt(() => downloadPdf(`${meta.base}/${id}/pdf`, `${d.number}.pdf`)); });
  const setStatus = async (/** @type {string} */ status, /** @type {string} */ done) => {
    if (!(await attempt(() => api.post(`${meta.base}/${id}/status`, { status, expected_updated_at: version })))) return;
    toast(done, 'success');
    await redraw();
  };
  on('#order-issue', async () => {
    if (!checkForm(form)) return;
    if (!(await confirmDialog(ot(kind, 'issue', { number: d.number }), { danger: false, okLabel: at('orders.issue') }))) return;
    if (await save()) await setStatus('issued', at('orders.toast.issued', { number: d.number }));
  });
  on('#order-cancel', async () => {
    if (await confirmDialog(at('orders.cancel_confirm', { number: d.number }), { okLabel: at('orders.cancel') })) await setStatus('cancelled', at('orders.toast.cancelled', { number: d.number }));
  });
  on('#order-delete', async () => {
    if (!(await confirmDialog(at('orders.delete_confirm', { number: d.number }))) || !(await attempt(() => api.del(`${meta.base}/${id}`, { expected_updated_at: version })))) return;
    toast(at('common.state.deleted'), 'success');
    location.hash = sourceId && ctx.can(sourcePath) ? `#/${sourcePath}/${sourceId}` : `#${meta.base}`;
  });
}
