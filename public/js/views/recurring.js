import { api } from '../api.js';
import { $, $$, money, date, statusBadge, toast, openModal, confirmDialog, formToObject, emptyState, html, todayIso, icon } from '../ui.js';
import { checkNumbers, numberOf, numeric } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/recurring.js';
import { isSmallBusiness } from '../invoiceCheck.js';
import { CATEGORIES, categoryLabel } from './expenses.js';
import { bindVatCase, showsVatCase, vatCaseFields } from '../vatCase.js';
import { loadSnippets, snippetLabel, bindSnippets } from '../snippets.js';

const FREQ = {
  daily: 'recurring.freq.daily',
  weekly: 'recurring.freq.weekly',
  monthly: 'recurring.freq.monthly',
  quarterly: 'recurring.freq.quarterly',
  yearly: 'recurring.freq.yearly',
};
const FREQS = Object.keys(FREQ);
/** Label of the frequency (unknown values stay unchanged). */
const freqLabel = (f) => (FREQ[f] ? at(FREQ[f]) : f);

const SERVICE_PERIODS = ['current', 'previous', 'date', ''];

/** Item rows as in the document editor: wrapped and labelled on phones (app.css, .item-row-short). */
export function itemRows(items = []) {
  return html`${(items.length ? items : [{ description: '', quantity: 1, unit_price: 0, tax_rate: 19 }]).map(
      (it) => html`
    <div class="item-row item-row-short">
      <input class="item-desc" data-f="description" aria-label="${at('common.field.description')}" placeholder="${at('common.field.description')}" value="${it.description || ''}">
      <label class="item-f"><span>${at('common.field.quantity')}</span><input ${numeric(it.quantity ?? 1, { decimals: 4 })} data-f="quantity"></label>
      <label class="item-f"><span>${at('recurring.form.col_unit_price')}</span><input ${numeric(it.unit_price ?? 0, { decimals: 6 })} data-f="unit_price"></label>
      <label class="item-f"><span>${at('recurring.form.col_vat')}</span><input ${numeric(it.tax_rate ?? 19, { decimals: 3 })} data-f="tax_rate"></label>
      <button type="button" class="btn ghost sm" data-del-row title="${at('common.action.remove')}" aria-label="${at('common.action.remove')}">✕</button>
    </div>`
  )}`;
}

/** kind: 'invoice' (invoices) or 'quote' (quotes, endpoint /recurring-quotes). */
function openRecurringModal(rec, { clients, snippets }, onSaved, kind = 'invoice') {
  const isEdit = !!rec;
  const isQuote = kind === 'quote';
  const base = isQuote ? '/recurring-quotes' : '/recurring';
  openModal({
    title: at(isEdit ? 'recurring.modal.title_edit' : isQuote ? 'recurring.modal.title_quote' : 'recurring.modal.title_invoice'),
    wide: true,
    bodyHtml: html`
      <form id="rec-form">
        <div class="form-row-3">
          <div class="field"><label>${at('recurring.form.client')}</label><select name="client_id">${clients
            .map((c) => html`<option value="${c.id}" ${String(c.id) === String(rec?.client_id) ? 'selected' : ''}>${c.name}</option>`)}</select></div>
          <div class="field"><label>${at('recurring.form.frequency')}</label><select name="frequency">${FREQS
            .map((v) => html`<option value="${v}" ${rec?.frequency === v ? 'selected' : ''}>${freqLabel(v)}</option>`)}</select></div>
          <div class="field"><label>${at('recurring.form.interval')}</label><input type="number" name="interval_count" value="${rec?.interval_count ?? 1}" min="1"></div>
        </div>
        <div class="form-row-3">
          <div class="field"><label>${at('recurring.form.start')}</label><input type="date" name="start_date" value="${(rec?.start_date || todayIso()).slice(0, 10)}" ${isEdit ? 'disabled' : ''}></div>
          ${isQuote
            ? html`<div class="field"><label>${at('recurring.form.valid_days')}</label><input type="number" name="valid_days" value="${rec?.valid_days ?? 30}"></div>`
            : html`<div class="field"><label>${at('recurring.form.due_days')}</label><input type="number" name="due_days" value="${rec?.due_days ?? 14}"></div>`}
          <div class="field"><label>${at('recurring.form.cycles')}</label><input type="number" name="remaining_cycles" value="${rec?.remaining_cycles ?? 0}"></div>
        </div>
        ${isQuote ? '' : html`<div class="field"><label for="rec-service">${at('recurring.form.service_period')}</label><select id="rec-service" name="service_period">${SERVICE_PERIODS
          .map((v) => html`<option value="${v}" ${(rec ? rec.service_period : 'current') === v ? 'selected' : ''}>${at(`recurring.service.${v || 'none'}`)}</option>`)}</select></div>`}
        <div class="field"><label><input type="checkbox" name="${isQuote ? 'mark_sent' : 'auto_send'}" style="width:auto" ${(isQuote ? rec?.mark_sent : rec?.auto_send) ? 'checked' : ''}> ${at(isQuote ? 'recurring.form.mark_sent_quote' : 'recurring.form.mark_sent_invoice')}</label></div>
        <div class="section-title mt-16"><h3 style="margin:0">${at('recurring.form.items')}</h3><button type="button" class="btn sm" id="rec-add-item">${icon('plus')} ${at('recurring.form.add_item')}</button></div>
        <div id="rec-items">${itemRows(rec?.items)}</div>
        ${isSmallBusiness(window.__belegbaum.company) ? html`<p class="muted">${at('common.small_business.rate_hint')}</p>` : ''}
        <div class="field mt-16">${snippetLabel({ id: 'rec-notes', label: at('recurring.form.notes'), field: 'notes', snippets })}<textarea id="rec-notes" name="notes">${rec?.notes}</textarea></div>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at(isEdit ? 'common.action.save' : 'recurring.form.create')}</button>`,
    onMount({ el, close, body }) {
      const itemsRoot = body.querySelector('#rec-items');
      bindSnippets(body, snippets);
      const bind = (row) => {
        row.querySelector('[data-del-row]').onclick = () => {
          if (itemsRoot.querySelectorAll('.item-row').length > 1) row.remove();
        };
      };
      itemsRoot.querySelectorAll('.item-row').forEach(bind);
      body.querySelector('#rec-add-item').onclick = () => {
        itemsRoot.insertAdjacentHTML('beforeend', String(itemRows([{ description: '', quantity: 1, unit_price: 0, tax_rate: 19 }])));
        bind(itemsRoot.querySelector('.item-row:last-child'));
      };
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        if (!checkNumbers(body)) return;
        const data = formToObject(body.querySelector('form'));
        if (isQuote) {
          data.mark_sent = body.querySelector('[name=mark_sent]').checked;
          data.valid_days = Number(data.valid_days);
        } else {
          data.auto_send = body.querySelector('[name=auto_send]').checked;
          data.due_days = Number(data.due_days);
        }
        data.interval_count = Number(data.interval_count);
        data.remaining_cycles = Number(data.remaining_cycles);
        data.items = $$('.item-row', itemsRoot).map((row) => ({
          description: row.querySelector('[data-f=description]').value,
          quantity: numberOf(row.querySelector('[data-f=quantity]')) || 0,
          unit_price: numberOf(row.querySelector('[data-f=unit_price]')) || 0,
          tax_rate: numberOf(row.querySelector('[data-f=tax_rate]')) || 0,
        }));
        try {
          isEdit ? await api.put(`${base}/${rec.id}`, data) : await api.post(base, data);
          toast(at('recurring.toast.saved'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

export async function renderRecurring(container, ctx) {
  const cur = ctx.company.currency;
  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [rows, recQuotes, clients, recExp, snippets] = await Promise.all([
      api.get('/recurring').then((r) => r.data),
      api.get('/recurring-quotes').then((r) => r.data),
      api.get('/clients').then((r) => r.data),
      api.get('/recurring-expenses').then((r) => r.data).catch(() => []),
      loadSnippets(),
    ]);
    const choices = { clients, snippets };
    container.innerHTML = html`
      <div class="toolbar">
        <div style="flex:1"></div>
        <button class="btn" id="run-rec">${at('recurring.list.run')}</button>
        <button class="btn primary" id="new-rec">${icon('plus')} ${at('recurring.list.new')}</button>
      </div>
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('common.field.client')}</th><th>${at('recurring.list.col.frequency')}</th><th>${at('recurring.list.col.next_run')}</th><th>${at('recurring.list.col.cycles')}</th><th>${at('recurring.list.col.generated')}</th><th>${at('common.field.status')}</th><th></th></tr></thead>
        <tbody>${rows.length ? rows.map((r) => html`<tr>
          <td><strong>${r.client_name}</strong></td>
          <td>${freqLabel(r.frequency)}${r.interval_count > 1 ? ' ×' + r.interval_count : ''}</td>
          <td>${date(r.next_run_date)}</td>
          <td>${r.remaining_cycles > 0 ? at('recurring.list.cycles_open', { n: r.remaining_cycles }) : '∞'}</td>
          <td>${r.generated_count}</td>
          <td>${statusBadge(r.status === 'active' ? 'sent' : 'cancelled')} ${r.auto_send ? html`<span class="badge neutral">${at('recurring.list.auto')}</span>` : ''}${r.service_period ? '' : html` <span class="badge neutral" style="margin-left:8px">${at('recurring.list.no_service_period')}</span>`}</td>
          <td class="right"><button class="btn ghost sm" data-edit="${r.id}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-del="${r.id}">${icon('trash', at('common.action.delete'))}</button></td>
        </tr>`) : html`<tr><td colspan="7">${emptyState(at('recurring.list.empty'))}</td></tr>`}</tbody>
      </table></div></div>

      <div class="card card-pad mt-24">
        <div class="section-title"><h2>${at('recurring.quotes.title')}</h2>
          <span><button class="btn sm" id="run-recq">${at('recurring.quotes.run')}</button> <button class="btn sm" id="new-recq">${icon('plus')} ${at('recurring.quotes.new')}</button></span></div>
        <div class="table-wrap"><table class="stack stack-full">
          <thead><tr><th>${at('common.field.client')}</th><th>${at('recurring.list.col.frequency')}</th><th>${at('recurring.list.col.next_run')}</th><th>${at('recurring.list.col.cycles')}</th><th>${at('recurring.list.col.generated')}</th><th>${at('common.field.status')}</th><th></th></tr></thead>
          <tbody>${recQuotes.length ? recQuotes.map((r) => html`<tr>
            <td><strong>${r.client_name}</strong></td>
            <td>${freqLabel(r.frequency)}${r.interval_count > 1 ? ' ×' + r.interval_count : ''}</td>
            <td>${date(r.next_run_date)}</td>
            <td>${r.remaining_cycles > 0 ? at('recurring.list.cycles_open', { n: r.remaining_cycles }) : '∞'}</td>
            <td>${r.generated_count}</td>
            <td>${statusBadge(r.status === 'active' ? 'sent' : 'cancelled')}${r.last_error ? html` <span class="badge overdue" title="${r.last_error}">${at('recurring.quotes.error')}</span>` : ''}</td>
            <td class="right"><button class="btn ghost sm" data-edit-q="${r.id}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-del-q="${r.id}">${icon('trash', at('common.action.delete'))}</button></td>
          </tr>`) : html`<tr><td colspan="7" class="muted">${at('recurring.quotes.empty')}</td></tr>`}</tbody>
        </table></div>
      </div>

      <div class="card card-pad mt-24">
        <div class="section-title"><h2>${at('recurring.expenses.title')}</h2><button class="btn sm" id="new-recexp">${icon('plus')} ${at('recurring.expenses.new')}</button></div>
        <div class="table-wrap"><table class="stack stack-full">
          <thead><tr><th>${at('common.field.vendor')}</th><th>${at('common.field.category')}</th><th class="num">${at('common.field.amount')}</th><th>${at('recurring.list.col.frequency')}</th><th>${at('recurring.expenses.col.next')}</th><th></th></tr></thead>
          <tbody>${recExp.length ? recExp.map((r) => html`<tr>
            <td class="stack-title">${r.vendor || '–'}</td><td>${r.category ? categoryLabel(r.category) : '–'}</td>
            <td class="num">${money(r.amount, r.currency || cur)}</td>
            <td>${freqLabel(r.frequency)}</td><td>${date(r.next_run_date)}</td>
            <td class="right"><button class="btn ghost sm" data-delrexp="${r.id}">${icon('trash', at('common.action.delete'))}</button></td>
          </tr>`) : html`<tr><td colspan="6" class="muted">${at('recurring.expenses.empty')}</td></tr>`}</tbody>
        </table></div>
      </div>`;
    $('#new-recexp', container).onclick = () =>
      import('../ui.js').then(({ openModal }) =>
        openModal({
          title: at('recurring.expenses.modal_title'),
          bodyHtml: html`<form>
            <div class="form-row"><div class="field"><label>${at('common.field.vendor')}</label><input name="vendor"></div><div class="field"><label>${at('common.field.category')}</label><select name="category"><option value="">–</option>${CATEGORIES.map((c) => html`<option value="${c}">${categoryLabel(c)}</option>`)}</select></div></div>
            <div class="form-row-3"><div class="field"><label>${at('recurring.expenses.amount')}</label><input ${numeric('')} name="amount"></div>
            <div class="field"><label>${at('recurring.expenses.tax_amount')}</label><input ${numeric(0)} name="tax_amount"></div>
            <div class="field"><label>${at('recurring.form.frequency')}</label><select name="frequency">${FREQS.map((v) => html`<option value="${v}" ${v === 'monthly' ? 'selected' : ''}>${freqLabel(v)}</option>`)}</select></div></div>
            ${showsVatCase(ctx.company) ? vatCaseFields() : ''}
            <div class="field"><label>${at('recurring.list.col.next_run')}</label><input type="date" name="next_run_date" value="${todayIso()}"></div>
          </form>`,
          footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('recurring.form.create')}</button>`,
          onMount({ el, body, close }) {
            el.querySelector('[data-cancel]').onclick = close;
            bindVatCase(body.querySelector('form'));
            el.querySelector('[data-save]').onclick = async () => {
              if (!checkNumbers(body)) return;
              await api.post('/recurring-expenses', formToObject(body.querySelector('form')));
              toast(at('recurring.toast.created'), 'success');
              close();
              draw();
            };
          },
        })
      );
    $$('[data-delrexp]', container).forEach((b) => (b.onclick = async () => { await api.del(`/recurring-expenses/${b.dataset.delrexp}`); draw(); }));
    $('#new-rec', container).onclick = () => openRecurringModal(null, choices, draw);
    $('#new-recq', container).onclick = () => openRecurringModal(null, choices, draw, 'quote');
    $('#run-recq', container).onclick = async () => {
      const res = await api.post('/recurring-quotes/run');
      toast(
        res.data.errors.length
          ? at('recurring.quotes.toast_generated_errors', { count: res.data.created_count, errors: res.data.errors.length })
          : at('recurring.quotes.toast_generated', { count: res.data.created_count }),
        res.data.errors.length ? 'error' : 'success'
      );
      draw();
    };
    $$('[data-edit-q]', container).forEach((b) => {
      b.onclick = async () => openRecurringModal((await api.get(`/recurring-quotes/${b.dataset.editQ}`)).data, choices, draw, 'quote');
    });
    $$('[data-del-q]', container).forEach((b) => {
      b.onclick = async () => {
        if (await confirmDialog(at('recurring.quotes.confirm_delete'))) {
          await api.del(`/recurring-quotes/${b.dataset.delQ}`);
          draw();
        }
      };
    });
    $('#run-rec', container).onclick = async () => {
      const res = await api.post('/recurring/run');
      toast(at('recurring.toast.generated', { count: res.data.created_count }), 'success');
      draw();
    };
    $$('[data-edit]', container).forEach((b) => {
      b.onclick = async () => {
        const rec = (await api.get(`/recurring/${b.dataset.edit}`)).data;
        openRecurringModal(rec, choices, draw);
      };
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        if (await confirmDialog(at('recurring.confirm.delete'))) {
          await api.del(`/recurring/${b.dataset.del}`);
          toast(at('common.state.deleted'), 'success');
          draw();
        }
      };
    });
  };
  await draw();
  void cur;
}
