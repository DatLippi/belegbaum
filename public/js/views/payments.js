import { api } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, emptyState, METHOD_LABEL, html, todayIso, icon } from '../ui.js';
import { checkForm, numeric } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import { bindDiscount, discountField } from '../cashDiscount.js';
import { isForeign, skippedNote } from '../currency.js';
import '../i18n/locales/payments.js';

export async function renderPayments(container, ctx) {
  const cur = ctx.company.currency;
  let q = '';

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [res, clients] = await Promise.all([
      api.get(`/payments${q ? '?q=' + encodeURIComponent(q) : ''}`),
      api.get('/clients'),
    ]);
    const rows = res.data;
    // In the company currency; payments on invoices without an exchange rate are missing
    const total = rows.reduce((s, p) => s + (p.rate_missing ? 0 : p.amount * (p.exchange_rate || 1)), 0);
    const left = rows.filter((p) => p.rate_missing).map((p) => ({ type: 'payment', id: p.id, number: p.invoice_number, invoice_id: p.invoice_id, reason: 'currency' }));

    container.innerHTML = html`
      <div class="toolbar">
        <input class="search" id="pay-search" placeholder="${at('payments.list.search_ph')}" value="${q}">
        <div style="flex:1"></div>
        <span class="chip">${at('payments.list.total')} <strong>${money(total, cur)}</strong></span>
        <button class="btn primary" id="new-payment">${icon('plus')} ${at('payments.create.title')}</button>
      </div>
      ${left.length ? skippedNote(left) : ''}
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('payments.col.number')}</th><th>${at('common.field.client')}</th><th>${at('payments.col.invoice')}</th><th>${at('common.field.date')}</th><th>${at('payments.col.method')}</th><th>${at('payments.col.reference')}</th><th class="num">${at('common.field.amount')}</th><th></th></tr></thead>
        <tbody>
          ${rows.length ? rows.map((p) => html`
            <tr>
              <td><strong>${p.number}</strong></td>
              <td>${p.client_name}</td>
              <td>${p.invoice_number ? html`<a href="#/invoices/${p.invoice_id}">${p.invoice_number}</a>` : html`<span class="muted">${at('payments.list.without_invoice')}</span> <button class="btn sm" data-assign="${p.id}">${at('payments.assign.open')}</button>`}</td>
              <td>${date(p.payment_date)}</td>
              <td>${METHOD_LABEL[p.method] || p.method}</td>
              <td class="muted">${p.transaction_reference || ''}</td>
              <td class="num">${money(p.amount, p.currency || cur)}${p.cash_discount > 0 ? html`<div class="muted">${at('discount.taken', { amount: money(p.cash_discount, p.currency || cur) })}</div>` : ''}</td>
              <td class="right"><button class="btn ghost sm" data-del="${p.id}">${icon('trash', at('common.action.delete'))}</button></td>
            </tr>`) : html`<tr><td colspan="8">${emptyState(at('payments.list.empty'))}</td></tr>`}
        </tbody>
      </table></div></div>`;

    $('#pay-search', container).oninput = (e) => {
      q = e.target.value;
      clearTimeout(window.__payT);
      window.__payT = setTimeout(draw, 350);
    };
    $('#new-payment', container).onclick = () => openPaymentCreate(clients.data, cur, draw, { discount: !!ctx.company.cash_discount_enabled });
    $$('[data-assign]', container).forEach((b) => {
      b.onclick = () => openPaymentAssign(rows.find((r) => r.id === Number(b.dataset.assign)), cur, draw);
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        const p = rows.find((r) => r.id === Number(b.dataset.del));
        if (await confirmDialog(at('payments.confirm.delete', { number: p.number, amount: money(p.amount, p.currency || cur) }))) {
          try {
            await api.del(`/payments/${p.id}`);
            toast(at('payments.toast.deleted'), 'success');
          } catch (err) {
            toast(err.message, 'error');
          }
          draw();
        }
      };
    });
  };

  await draw();
}

/** Assigns money received without an invoice to an open invoice of the client. */
async function openPaymentAssign(p, cur, onSaved) {
  /** @type {any[]} */
  let invs;
  try {
    invs = (await api.get(`/invoices?client_id=${p.client_id}&status=unpaid`)).data
      .filter((i) => i.invoice_type !== 'credit' && i.balance > 0 && !isForeign(cur, i.currency));
  } catch (e) {
    toast(e.message, 'error');
    return;
  }
  const amount = money(p.amount, cur);
  openModal({
    title: at('payments.assign.title'),
    bodyHtml: html`
      <p>${at('payments.assign.intro', { number: p.number, amount, client: p.client_name })}</p>
      ${invs.length ? html`<div class="field"><label for="assign-invoice">${at('payments.col.invoice')}</label><select id="assign-invoice">${invs.map(
        (i) => html`<option value="${i.id}">${at('payments.create.invoice_option', { number: i.number, amount: money(i.balance, cur) })}</option>`
      )}</select></div>` : html`<p class="muted mb-0">${at('payments.assign.none')}</p>`}`,
    footerHtml: html`<button class="btn" data-cancel>${invs.length ? at('common.action.cancel') : at('common.action.close')}</button>${invs.length ? html`<button class="btn primary" data-save>${at('payments.assign.open')}</button>` : ''}`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      const save = el.querySelector('[data-save]');
      if (save) save.onclick = async () => {
        try {
          await api.put(`/payments/${p.id}`, { invoice_id: Number(body.querySelector('#assign-invoice').value) });
          toast(at('payments.assign.toast', { number: p.number }), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

/**
 * Records a payment. What fits no open invoice is only recorded after a question, as money received without an invoice.
 * @param {any} data
 * @param {string} cur  currency of the company
 * @param {boolean} foreignOpen  the client has an open invoice in another currency
 * @returns {Promise<any>} the answer of the server, `null` if the user declined
 */
async function recordPayment(data, cur, foreignOpen) {
  try {
    return (await api.post('/payments', data)).data;
  } catch (e) {
    if (e.data?.code !== 'unallocated') throw e;
    const text = at('payments.rest.text', { rest: money(e.data.unallocated, cur), amount: money(data.amount, cur) });
    const yes = await confirmDialog(html`${text} ${foreignOpen ? at('payments.rest.foreign') : ''} ${at('payments.rest.question')}`, { danger: false, okLabel: at('payments.rest.ok'), title: at('payments.rest.title') });
    return yes ? (await api.post('/payments', { ...data, allow_unallocated: true })).data : null;
  }
}

export async function openPaymentCreate(clients, cur, onSaved, preset = {}) {
  const clientOptions = clients
    .map((c) => html`<option value="${c.id}" ${String(c.id) === String(preset.client_id) ? 'selected' : ''}>${c.name}</option>`);
  const methods = Object.entries(METHOD_LABEL).map(([v, l]) => html`<option value="${v}">${l}</option>`);

  openModal({
    title: at('payments.create.title'),
    bodyHtml: html`
      <form id="pay-create">
        <div class="form-row">
          <div class="field"><label>${at('payments.create.client')}</label><select name="client_id" id="pay-client">${clientOptions}</select></div>
          <div class="field"><label>${at('payments.create.amount')}</label><input ${numeric('')} name="amount" required></div>
        </div>
        <div class="form-row">
          <div class="field"><label>${at('common.field.date')}</label><input type="date" name="payment_date" value="${todayIso()}"></div>
          <div class="field"><label>${at('payments.create.method')}</label><select name="method">${methods}</select></div>
        </div>
        <div class="field"><label>${at('payments.create.invoice')}</label><select name="invoice_id" id="pay-invoice"><option value="">${at('payments.create.invoice_auto')}</option></select></div>
        ${preset.discount ? discountField() : ''}
        <div class="field"><label>${at('payments.create.reference')}</label><input name="transaction_reference"></div>
        <div class="field"><label>${at('payments.create.notes')}</label><textarea name="notes"></textarea></div>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('payments.create.submit')}</button>`,
    onMount({ el, close, body }) {
      const clientSel = body.querySelector('#pay-client');
      const invoiceSel = body.querySelector('#pay-invoice');
      const showDiscount = preset.discount ? bindDiscount(body, cur) : null;
      /** @type {any[]} */
      let invs = [];
      const pickInvoice = () => showDiscount?.(invs.find((i) => String(i.id) === invoiceSel.value) || null);
      const loadInvoices = async () => {
        const cid = clientSel.value;
        if (!cid) return;
        invs = (await api.get(`/invoices?client_id=${cid}&status=unpaid`)).data;
        invoiceSel.innerHTML = String(html`<option value="">${at('payments.create.invoice_auto')}</option>${invs.map(
          (i) => html`<option value="${i.id}">${at('payments.create.invoice_option', { number: i.number, amount: money(i.balance, i.currency || cur) })}</option>`
        )}`);
        pickInvoice();
      };
      invoiceSel.onchange = pickInvoice;
      clientSel.onchange = loadInvoices;
      loadInvoices();

      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const form = body.querySelector('form');
        if (!checkForm(form)) return;
        const data = formToObject(form);
        data.amount = Number(data.amount);
        data.client_id = Number(data.client_id);
        if (data.invoice_id) data.invoice_id = Number(data.invoice_id);
        try {
          const res = await recordPayment(data, cur, invs.some((i) => i.invoice_type !== 'credit' && i.balance > 0 && isForeign(cur, i.currency)));
          if (!res) return;
          toast(res.unallocated_payment_id
            ? at('payments.toast.created_rest', { amount: money(data.amount, cur), rest: money(res.remaining, cur) })
            : at('payments.toast.created', { amount: money(data.amount, cur) }), 'success');
          close();
          if (onSaved) onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}
