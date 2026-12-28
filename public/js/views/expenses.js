import { api, downloadFile } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, emptyState, html, todayIso, icon } from '../ui.js';
import { at } from '../i18n/admin.js';
import { demoButton } from '../onboard.js';
import '../i18n/locales/expenses.js';

// Categories are stored as German values (API/database); only the display is translated.
export const CATEGORIES = [
  'Bürobedarf', 'Reisekosten', 'Bewirtung', 'Fahrzeugkosten', 'Telefon/Internet',
  'Software/Abos', 'Weiterbildung', 'Miete', 'Material', 'Fremdleistungen', 'Werbung',
  'Versicherungen/Beiträge', 'Steuer- und Rechtsberatung', 'Umsatzsteuer ans Finanzamt', 'Sonstiges',
];
const CATEGORY_KEY = {
  'Bürobedarf': 'expenses.category.office',
  'Reisekosten': 'expenses.category.travel',
  'Bewirtung': 'expenses.category.hospitality',
  'Fahrzeugkosten': 'expenses.category.vehicle',
  'Telefon/Internet': 'expenses.category.telecom',
  'Software/Abos': 'expenses.category.software',
  'Weiterbildung': 'expenses.category.training',
  'Miete': 'expenses.category.rent',
  'Material': 'expenses.category.materials',
  'Fremdleistungen': 'expenses.category.services',
  'Werbung': 'expenses.category.advertising',
  'Versicherungen/Beiträge': 'expenses.category.insurance',
  'Steuer- und Rechtsberatung': 'expenses.category.advice',
  'Umsatzsteuer ans Finanzamt': 'expenses.category.vat_payment',
  'Sonstiges': 'expenses.category.other',
};

/** Display name of a stored category (unknown values entered freely stay unchanged). */
export function categoryLabel(category) {
  const key = CATEGORY_KEY[category];
  return key ? at(key) : category;
}

/** Day of payment for the form: open = empty, not stated (new or older expenses) = the document date as a suggestion. */
const paidValue = (e) => (e.payment_open ? '' : String(e.payment_date || e.expense_date || todayIso()).slice(0, 10));

/** Only what was changed: the payment of an old expense can be entered even if its document date is locked. */
function changedFields(expense, data) {
  const same = (key) => (typeof data[key] === 'number'
    ? data[key] === Number(expense[key] || 0)
    : typeof data[key] === 'boolean'
      ? data[key] === !!expense[key]
      : String(data[key] ?? '').replace(/\r\n/g, '\n') === String(expense[key] ?? '').replace(/\r\n/g, '\n'));
  // Not stated and not stated remain different: saving confirms the suggested day
  return Object.fromEntries(Object.entries(data).filter(([key]) => !same(key) || (key === 'payment_date' && !data[key] && !expense.payment_open)));
}

function expenseForm(e = {}, clients = []) {
  const catOptions = CATEGORIES.map((c) => html`<option value="${c}" ${e.category === c ? 'selected' : ''}>${categoryLabel(c)}</option>`);
  const clientOptions = clients.map((c) => html`<option value="${c.id}" ${String(c.id) === String(e.client_id) ? 'selected' : ''}>${c.name}</option>`);
  return html`
    <form id="expense-form">
      <div class="form-row-3">
        <div class="field"><label>${at('common.field.date')}</label><input type="date" name="expense_date" value="${(e.expense_date || todayIso()).slice(0, 10)}"></div>
        <div class="field"><label>${at('expenses.form.amount')}</label><input type="number" step="0.01" name="amount" value="${e.amount ?? ''}" required></div>
        <div class="field"><label>${at('expenses.form.tax_amount')}</label><input type="number" step="0.01" name="tax_amount" value="${e.tax_amount ?? 0}"></div>
      </div>
      <div class="field"><label for="exp-paid">${at('expenses.form.paid')}</label><input type="date" id="exp-paid" name="payment_date" aria-describedby="exp-paid-hint" value="${paidValue(e)}">
        <small class="muted" id="exp-paid-hint">${at(e.id && !e.payment_date && !e.payment_open ? 'expenses.form.paid_assumed' : 'expenses.form.paid_hint')}</small></div>
      <div class="form-row-3">
        <div class="field"><label>${at('expenses.form.vendor')}</label><input name="vendor" value="${e.vendor}"></div>
        <div class="field"><label>${at('expenses.form.document_number')}</label><input name="document_number" value="${e.document_number || ''}" placeholder="${at('expenses.form.document_number_ph')}"></div>
        <div class="field"><label>${at('common.field.category')}</label><select name="category"><option value="">${at('expenses.form.none_category')}</option>${catOptions}</select></div>
      </div>
      <div class="field"><label>${at('expenses.form.client')}</label><select name="client_id"><option value="">${at('expenses.form.none_client')}</option>${clientOptions}</select></div>
      <div class="field"><label class="inline"><input type="checkbox" name="billable" style="width:auto" ${e.billable ? 'checked' : ''}> ${at('expenses.form.billable')}</label></div>
      <div class="field"><label>${at('expenses.form.notes')}</label><textarea name="notes">${e.notes}</textarea></div>
    </form>`;
}

export async function renderExpenses(container, ctx) {
  const cur = ctx.company.currency;
  let q = '';
  const clients = (await api.get('/clients')).data;

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const res = await api.get(`/expenses${q ? '?q=' + encodeURIComponent(q) : ''}`);
    const rows = res.data;

    container.innerHTML = html`
      <div class="toolbar">
        <input class="search" id="exp-search" placeholder="${at('expenses.list.search_ph')}" value="${q}">
        <div style="flex:1"></div>
        <span class="chip">${at('expenses.list.total')} <strong>${money(res.total, cur)}</strong></span>
        <button class="btn" id="import-einvoice" title="${at('expenses.list.import_title')}">${at('expenses.list.import')}</button>
        <input type="file" id="einvoice-file" accept=".xml,.pdf,application/xml,text/xml,application/pdf" hidden>
        <button class="btn primary" id="new-exp">${icon('plus')} ${at('expenses.list.new')}</button>
      </div>
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('common.field.date')}</th><th>${at('common.field.vendor')}</th><th>${at('common.field.category')}</th><th>${at('common.field.client')}</th><th class="num">${at('expenses.list.col.tax')}</th><th class="num">${at('common.field.amount')}</th><th></th></tr></thead>
        <tbody>
          ${rows.length ? rows.map((e) => html`
            <tr>
              <td>${date(e.expense_date)}${e.payment_open ? html` <span class="badge sent" style="margin-inline-start:6px">${at('expenses.list.open')}</span>` : ''}</td>
              <td><strong>${e.vendor || '–'}</strong>${e.document_number ? html` <span class="muted">${e.document_number}</span>` : ''}
                ${e.einvoice ? html` <button class="badge converted" data-einvoice="${e.id}" title="${at('expenses.list.einvoice_show')}">${at('expenses.list.einvoice')}</button>` : ''}</td>
              <td>${e.category ? html`<span class="badge neutral">${categoryLabel(e.category)}</span>` : ''}</td>
              <td>${e.client_name || '–'}</td>
              <td class="num">${money(e.tax_amount, cur)}</td>
              <td class="num">${money(e.amount, cur)}</td>
              <td class="right">
                <button class="btn ghost sm" data-edit="${e.id}">${icon('edit', at('common.action.edit'))}</button>
                <button class="btn ghost sm" data-del="${e.id}">${icon('trash', at('common.action.delete'))}</button>
              </td>
            </tr>`) : html`<tr><td colspan="7">${emptyState(at('expenses.list.empty'), {
            illustration: 'expense',
            valueProp: at('common.empty.value.expenses'),
            actionHtml: html`<button class="btn primary" id="new-exp-empty">${icon('plus')} ${at('expenses.list.new')}</button>`,
            secondaryAction: demoButton('expense'),
          })}</td></tr>`}
        </tbody>
      </table></div></div>`;

    $('#exp-search', container).oninput = (e) => {
      q = e.target.value;
      clearTimeout(window.__expT);
      window.__expT = setTimeout(draw, 350);
    };
    $('#new-exp', container).onclick = () => openExpenseModal(null, clients, draw);
    const fileInput = /** @type {HTMLInputElement} */ ($('#einvoice-file', container));
    $('#import-einvoice', container).onclick = () => fileInput.click();
    fileInput.onchange = () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (file) previewEinvoice(file, draw);
    };
    $$('[data-einvoice]', container).forEach((b) => {
      b.onclick = () => showEinvoice(rows.find((r) => r.id === Number(b.dataset.einvoice)));
    });
    $$('[data-edit]', container).forEach((b) => {
      b.onclick = () => openExpenseModal(rows.find((r) => r.id === Number(b.dataset.edit)), clients, draw);
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        const e = rows.find((r) => r.id === Number(b.dataset.del));
        if (await confirmDialog(at('expenses.confirm.delete'))) {
          await api.del(`/expenses/${e.id}`);
          toast(at('expenses.toast.deleted'), 'success');
          draw();
        }
      };
    });
  };
  await draw();
}

/** Items, tax and totals of an e-invoice that was read (preview and detail view). */
function einvoiceDetails(inv) {
  const c = inv.currency;
  const s = inv.seller;
  const bank = [
    inv.payment.iban || '–',
    inv.payment.bic ? at('expenses.details.bic', { bic: inv.payment.bic }) : '',
    inv.payment.reference ? at('expenses.details.reference', { reference: inv.payment.reference }) : '',
  ].filter(Boolean).join(' · ');
  return html`
    <table class="kv">
      <tr><th>${at('expenses.details.format')}</th><td>${inv.is_credit ? at('expenses.details.format_value_credit', { format: inv.format }) : inv.format}</td></tr>
      <tr><th>${at('expenses.details.number')}</th><td><strong>${inv.number}</strong></td></tr>
      <tr><th>${at('expenses.details.date')}</th><td>${inv.due_date ? at('expenses.details.date_due', { date: date(inv.issue_date), due: date(inv.due_date) }) : date(inv.issue_date)}</td></tr>
      <tr><th>${at('expenses.details.vendor')}</th><td>${s.name}<br><span class="muted">${[s.address1, [s.postal_code, s.city].filter(Boolean).join(' '), s.country].filter(Boolean).join(', ')}</span></td></tr>
      <tr><th>${at('expenses.details.tax_ids')}</th><td>${s.vat_number || s.tax_number || '–'}</td></tr>
      <tr><th>${at('expenses.details.bank')}</th><td>${bank}</td></tr>
      ${inv.payment_terms ? html`<tr><th>${at('expenses.details.terms')}</th><td>${inv.payment_terms}</td></tr>` : ''}
      <tr><th>${at('expenses.details.totals')}</th><td>${money(inv.totals.tax_basis, c)} / ${money(inv.totals.tax_total, c)} / <strong>${money(inv.totals.grand_total, c)}</strong></td></tr>
      ${inv.totals.payable !== inv.totals.grand_total ? html`<tr><th>${at('expenses.details.payable')}</th><td>${money(inv.totals.payable, c)}</td></tr>` : ''}
    </table>
    ${inv.lines.length ? html`<div class="table-wrap mt-16"><table>
      <thead><tr><th>${at('expenses.details.col.position')}</th><th class="num">${at('common.field.quantity')}</th><th class="num">${at('expenses.details.col.unit_price')}</th><th class="num">${at('expenses.details.col.vat')}</th><th class="num">${at('expenses.details.col.net')}</th></tr></thead>
      <tbody>${inv.lines.slice(0, 50).map((l) => html`<tr><td>${l.description}</td><td class="num">${l.quantity}</td><td class="num">${money(l.unit_price, c)}</td><td class="num">${l.tax_category} ${l.tax_rate} %</td><td class="num">${money(l.net_amount, c)}</td></tr>`)}</tbody>
    </table></div>` : ''}
    ${inv.warnings.length ? html`<ul id="einvoice-warnings" class="mt-16">${inv.warnings.map((w) => html`<li style="color:var(--warning)">${w}</li>`)}</ul>` : ''}`;
}

/** Read a file (preview without saving), then confirm → expense, vendor and archived original. */
async function previewEinvoice(file, onSaved) {
  const form = new FormData();
  form.append('file', file);
  let preview;
  try {
    preview = (await api.upload('/expenses/einvoice?dry_run=1', form)).data;
  } catch (e) {
    return toast(e.message, 'error');
  }
  const { invoice: inv, vendor, duplicate, expense } = preview;
  const matchKey = { vat_number: 'expenses.preview.match.vat_number', name: 'expenses.preview.match.name' }[vendor.match];
  const vendorInfo = vendor.id
    ? at('expenses.preview.vendor_existing', { name: vendor.name, by: matchKey ? at(matchKey) : vendor.match })
    : at('expenses.preview.vendor_new', { name: vendor.name });
  openModal({
    title: at('expenses.preview.title', { number: inv.number }),
    wide: true,
    bodyHtml: html`
      ${duplicate ? html`<p id="einvoice-duplicate" style="color:var(--danger)"><strong>${at('expenses.preview.duplicate_label')}</strong> ${at('expenses.preview.duplicate_rest', { id: duplicate.id, date: date(duplicate.expense_date) })}</p>` : ''}
      ${einvoiceDetails(inv)}
      <p class="muted mt-16">${at('expenses.preview.summary_before')} <strong>${money(expense.amount, inv.currency)}</strong> ${at('expenses.preview.summary_after', { tax: money(expense.tax_amount, inv.currency), date: date(expense.expense_date), vendor: vendorInfo })}</p>
      <form id="einvoice-form">
        <div class="form-row">
          <div class="field"><label>${at('common.field.category')}</label><select name="category"><option value="">${at('expenses.form.none_category')}</option>${CATEGORIES.map((c) => html`<option value="${c}">${categoryLabel(c)}</option>`)}</select></div>
          <div class="field"><label for="einvoice-paid">${at('expenses.form.paid')}</label><input type="date" id="einvoice-paid" name="payment_date" aria-describedby="einvoice-paid-hint">
            <small class="muted" id="einvoice-paid-hint">${at('expenses.form.paid_hint')}</small></div>
        </div>
        <div class="field"><label>${at('expenses.form.notes')}</label><textarea name="notes" rows="2">${expense.notes}</textarea></div>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-import ${duplicate ? 'disabled' : ''}>${at('expenses.preview.import')}</button>`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      const btn = /** @type {HTMLButtonElement} */ (el.querySelector('[data-import]'));
      btn.onclick = async () => {
        btn.disabled = true;
        const data = formToObject(body.querySelector('form'));
        const commit = new FormData();
        commit.append('file', file);
        commit.append('category', data.category || '');
        commit.append('notes', data.notes || '');
        commit.append('payment_date', data.payment_date || '');
        try {
          const res = (await api.upload('/expenses/einvoice', commit)).data;
          toast(res.vendor.created
            ? at('expenses.preview.toast_saved_vendor', { number: inv.number, vendor: res.vendor.name })
            : at('expenses.preview.toast_saved', { number: inv.number }), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
          btn.disabled = false;
        }
      };
    },
  });
}

/** Detail view of a recorded e-invoice with a download of the original. */
function showEinvoice(expense) {
  const inv = expense.einvoice;
  const original = inv.original || {};
  openModal({
    title: at('expenses.show.title', { number: inv.number }),
    wide: true,
    bodyHtml: html`${einvoiceDetails(inv)}
      <p class="muted mt-16">${at('expenses.show.original_before', { filename: original.filename || '–' })} <code>${String(original.sha256 || '').slice(0, 16)}…</code> ${at('expenses.show.original_after')}</p>`,
    footerHtml: html`<button class="btn" data-close>${at('common.action.close')}</button><button class="btn primary" data-original>${at('expenses.show.download_original')}</button>`,
    onMount({ el, close }) {
      el.querySelector('[data-close]').onclick = close;
      el.querySelector('[data-original]').onclick = () =>
        downloadFile(`/expenses/${expense.id}/einvoice`, original.filename || at('expenses.show.download_name', { id: expense.id })).catch((e) => toast(e.message, 'error'));
    },
  });
}

function openExpenseModal(expense, clients, onSaved) {
  const isEdit = !!expense;
  openModal({
    title: at(isEdit ? 'expenses.modal.edit_title' : 'expenses.modal.new_title'),
    wide: true,
    bodyHtml: expenseForm(expense || {}, clients),
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at(isEdit ? 'common.action.save' : 'expenses.modal.create')}</button>`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      const day = /** @type {HTMLInputElement} */ (body.querySelector('[name=expense_date]'));
      const paid = /** @type {HTMLInputElement} */ (body.querySelector('[name=payment_date]'));
      // As long as nobody stated a payment day, the suggestion follows the document date
      let follow = !isEdit || (!expense.payment_date && !expense.payment_open);
      paid.onchange = () => { follow = false; };
      day.onchange = () => { if (follow) paid.value = day.value; };
      el.querySelector('[data-save]').onclick = async () => {
        const form = body.querySelector('form');
        if (!form.reportValidity()) return;
        const data = formToObject(form);
        data.amount = Number(data.amount);
        data.tax_amount = Number(data.tax_amount) || 0;
        data.billable = form.querySelector('[name=billable]').checked;
        if (!data.client_id) data.client_id = null;
        if (!data.payment_date) data.payment_date = null;
        try {
          isEdit ? await api.put(`/expenses/${expense.id}`, changedFields(expense, data)) : await api.post('/expenses', data);
          toast(at(isEdit ? 'expenses.toast.updated' : 'expenses.toast.created'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}
