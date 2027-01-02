import { api, downloadFile } from '../api.js';
import { $, $$, money, unitPrice, date, toast, openModal, confirmDialog, formToObject, emptyState, html, todayIso, icon, METHOD_LABEL } from '../ui.js';
import { checkForm, checkNumbers, numberOf, numeric } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import { demoButton } from '../onboard.js';
import { mountReceipts } from '../receipts.js';
import { currencyOptions, isForeign } from '../currency.js';
import { bindVatCase, showsVatCase, vatCaseFields } from '../vatCase.js';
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

/** The day after an ISO date, in calendar days. */
function dayAfter(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return todayIso(new Date(y, m - 1, d + 1));
}

/** Field for what an expense in another currency cost in that of the company. */
const baseField = (value, company, { hidden = false, credit = false } = {}) => html`<div class="field" data-base style="grid-column:span 2" ${hidden ? 'hidden' : ''}>
    <label for="exp-base">${at('currency.base', { to: company.currency })}</label><input ${numeric(value ?? '')} id="exp-base" name="base_amount" aria-describedby="exp-base-hint">
    <small class="muted" id="exp-base-hint">${at('currency.base_hint')}${credit ? ` ${at('currency.base_hint_credit')}` : ''}</small></div>`;

function expenseForm(e = {}, clients = [], company = {}) {
  const catOptions = CATEGORIES.map((c) => html`<option value="${c}" ${e.category === c ? 'selected' : ''}>${categoryLabel(c)}</option>`);
  const clientOptions = clients.map((c) => html`<option value="${c.id}" ${String(c.id) === String(e.client_id) ? 'selected' : ''}>${c.name}</option>`);
  const paid = html`<div class="field"><label for="exp-paid">${at('expenses.form.paid')}</label><input type="date" id="exp-paid" name="payment_date" aria-describedby="exp-paid-hint" value="${paidValue(e)}">
        <small class="muted" id="exp-paid-hint">${at(e.id && !e.payment_date && !e.payment_open ? 'expenses.form.paid_assumed' : 'expenses.form.paid_hint')}</small></div>`;
  // Only the cash book needs it so far
  const showMethod = company.cash_book || e.payment_method;
  const method = html`<div class="field"><label for="exp-method">${at('expenses.form.method')}</label><select id="exp-method" name="payment_method" aria-describedby="exp-method-hint"><option value="">${at('expenses.form.method_none')}</option>${Object.entries(METHOD_LABEL).map(([v, l]) => html`<option value="${v}" ${v === e.payment_method ? 'selected' : ''}>${l}</option>`)}</select>
        <small class="muted" id="exp-method-hint">${at('expenses.form.method_hint')}</small></div>`;
  return html`
    <form id="expense-form">
      <div class="field receipts" id="exp-receipts"></div>
      <div class="form-row-3">
        <div class="field"><label>${at('common.field.date')}</label><input type="date" name="expense_date" value="${(e.expense_date || todayIso()).slice(0, 10)}"></div>
        <div class="field"><label>${at('expenses.form.amount')}</label><input ${numeric(e.amount ?? '')} name="amount" required></div>
        <div class="field"><label>${at('expenses.form.tax_amount')}</label><input ${numeric(e.tax_amount ?? 0)} name="tax_amount"></div>
      </div>
      <div class="form-row-3">
        <div class="field"><label for="exp-currency">${at('common.field.currency')}</label><select id="exp-currency" name="currency">${currencyOptions(e.currency, company.currency)}</select></div>
        ${baseField(e.base_amount, company, { hidden: !isForeign(company.currency, e.currency) })}
      </div>
      ${showsVatCase(company, e) ? vatCaseFields(e) : ''}
      ${showMethod ? html`<div class="form-row">${paid}${method}</div>` : paid}
      <div class="form-row-3">
        <div class="field"><label>${at('expenses.form.vendor')}</label><input name="vendor" value="${e.vendor}"></div>
        <div class="field"><label>${at('expenses.form.document_number')}</label><input name="document_number" value="${e.document_number || ''}" placeholder="${at('expenses.form.document_number_ph')}"></div>
        <div class="field"><label>${at('common.field.category')}</label><select name="category"><option value="">${at('expenses.form.none_category')}</option>${catOptions}</select></div>
      </div>
      <div class="field"><label>${at('expenses.form.client')}</label><select name="client_id"><option value="">${at('expenses.form.none_client')}</option>${clientOptions}</select></div>
      <div class="field"><label class="inline"><input type="checkbox" name="billable" style="width:auto" ${e.billable ? 'checked' : ''}> ${at('expenses.form.billable')}</label></div>
      <div class="field" id="exp-no-receipt"><label class="inline"><input type="checkbox" name="no_receipt" style="width:auto" ${e.no_receipt ? 'checked' : ''}> ${at('expenses.form.no_receipt')}</label></div>
      <div class="field"><label>${at('expenses.form.notes')}</label><textarea name="notes">${e.notes}</textarea></div>
    </form>`;
}

export async function renderExpenses(container, ctx, { rate = '' } = {}) {
  const cur = ctx.company.currency;
  const lock = ctx.company.lock_date ? String(ctx.company.lock_date).slice(0, 10) : '';
  // Receipts can only be added after the lock date, so only those are listed as missing
  const missingFilter = `receipt=missing${lock ? `&from=${dayAfter(lock)}` : ''}`;
  let q = '';
  let onlyMissing = false;
  // From the note in a report: expenses in another currency without the converted amount
  let noRate = rate === 'missing';
  const clients = (await api.get('/clients')).data;

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const query = [q ? `q=${encodeURIComponent(q)}` : '', onlyMissing ? missingFilter : '', noRate ? 'rate=missing' : ''].filter(Boolean).join('&');
    const [res, missing, drafts, unconverted] = await Promise.all([
      api.get(`/expenses${query ? `?${query}` : ''}`),
      api.get(`/expenses?${missingFilter}&limit=1`),
      api.get('/expenses/drafts'),
      api.get('/expenses?rate=missing&limit=1'),
    ]);
    const rows = res.data;
    const open = (expense, opts = {}) => openExpenseModal(expense, clients, draw, { lock, company: ctx.company, ...opts });

    container.innerHTML = html`
      <div class="toolbar">
        <input class="search" id="exp-search" placeholder="${at('expenses.list.search_ph')}" value="${q}">
        <div class="pill-tabs">
          <button data-receipts="all" class="${onlyMissing || noRate ? '' : 'active'}" aria-pressed="${!onlyMissing && !noRate}">${at('expenses.list.all')}</button>
          <button data-receipts="missing" class="${onlyMissing ? 'active' : ''}" aria-pressed="${onlyMissing}">${at('expenses.list.missing', { count: missing.count })}</button>
          ${unconverted.count || noRate ? html`<button data-receipts="rate" class="${noRate ? 'active' : ''}" aria-pressed="${noRate}">${at('expenses.list.no_rate', { count: unconverted.count })}</button>` : ''}
        </div>
        <div style="flex:1"></div>
        <span class="chip">${at('expenses.list.total')} <strong>${money(res.total, cur)}</strong></span>
        <button class="btn" id="import-einvoice" title="${at('expenses.list.import_title')}">${at('expenses.list.import')}</button>
        <input type="file" id="einvoice-file" accept=".xml,.pdf,application/xml,text/xml,application/pdf" hidden>
        <button class="btn primary" id="new-exp">${icon('plus')} ${at('expenses.list.new')}</button>
      </div>
      ${drafts.data.length ? html`<div class="card card-pad" id="exp-drafts">
        <div class="section-title"><h2>${at('expenses.drafts.title', { count: drafts.data.length })}</h2></div>
        <p class="muted mt-0">${at('expenses.drafts.intro')}</p>
        <ul class="expense-drafts">${drafts.data.map((d) => html`<li>
          <div><strong>${d.subject || d.files[0].filename}</strong><br>
            <span class="muted">${[d.sender_name || d.sender_address, date(d.received_at || d.created_at), at(d.files.length === 1 ? 'expenses.drafts.file' : 'expenses.drafts.files', { count: d.files.length })].filter(Boolean).join(' · ')}</span></div>
          <div class="btn-group"><button class="btn" data-dismiss="${d.id}">${at('expenses.drafts.dismiss')}</button><button class="btn primary" data-draft="${d.id}">${at('expenses.drafts.accept')}</button></div>
        </li>`)}</ul>
      </div>` : ''}
      ${onlyMissing && lock ? html`<p class="muted">${at('expenses.list.missing_locked', { date: date(lock) })}</p>` : ''}
      <div class="card" id="exp-list"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('common.field.date')}</th><th>${at('common.field.vendor')}</th><th>${at('common.field.category')}</th><th>${at('common.field.client')}</th><th class="num">${at('expenses.list.col.tax')}</th><th class="num">${at('common.field.amount')}</th><th></th></tr></thead>
        <tbody>
          ${rows.length ? rows.map((e) => html`
            <tr>
              <td>${date(e.expense_date)}${e.payment_open ? html` <span class="badge sent" style="margin-inline-start:6px">${at('expenses.list.open')}</span>` : ''}</td>
              <td><strong>${e.vendor || '–'}</strong>${e.document_number ? html` <span class="muted">${e.document_number}</span>` : ''}
                ${e.einvoice ? html` <button class="badge converted" data-einvoice="${e.id}" title="${at('expenses.list.einvoice_show')}">${at('expenses.list.einvoice')}</button>` : ''}
                ${e.receipt_count ? html` <button class="badge neutral" data-receipt="${e.id}" title="${at('expenses.list.receipt_show')}">${at(e.receipt_count === 1 ? 'expenses.list.receipt' : 'expenses.list.receipts', { count: e.receipt_count })}</button>` : ''}
                ${e.receipt_missing && onlyMissing ? html` <button class="badge draft" data-receipt="${e.id}">${at('expenses.list.receipt_add')}</button>` : ''}</td>
              <td>${e.category ? html`<span class="badge neutral">${categoryLabel(e.category)}</span>` : ''}</td>
              <td>${e.client_name || '–'}</td>
              <td class="num">${money(e.tax_amount, e.currency || cur)}</td>
              <td class="num">${money(e.amount, e.currency || cur)}${!isForeign(cur, e.currency) ? '' : e.base_amount === null
                ? html`<br><button class="badge draft" data-edit="${e.id}">${at('currency.base_missing', { to: cur })}</button>`
                : html`<br><span class="muted">${money(e.base_amount, cur)}</span>`}</td>
              <td class="right">
                <button class="btn ghost sm" data-edit="${e.id}">${icon('edit', at('common.action.edit'))}</button>
                <button class="btn ghost sm" data-del="${e.id}">${icon('trash', at('common.action.delete'))}</button>
              </td>
            </tr>`) : html`<tr><td colspan="7">${noRate ? emptyState(at('expenses.list.no_rate_none')) : onlyMissing ? emptyState(at('expenses.list.missing_none')) : emptyState(at('expenses.list.empty'), {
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
    $('#new-exp', container).onclick = () => open(null);
    $$('[data-receipts]', container).forEach((b) => {
      b.onclick = () => {
        onlyMissing = b.dataset.receipts === 'missing';
        noRate = b.dataset.receipts === 'rate';
        draw();
      };
    });
    $$('[data-draft]', container).forEach((b) => {
      b.onclick = () => open(null, { draft: drafts.data.find((d) => d.id === Number(b.dataset.draft)) });
    });
    $$('[data-dismiss]', container).forEach((b) => {
      b.onclick = async () => {
        if (!(await confirmDialog(at('expenses.drafts.confirm_dismiss'), { okLabel: at('expenses.drafts.dismiss') }))) return;
        try {
          await api.del(`/expenses/drafts/${b.dataset.dismiss}`);
        } catch (e) {
          toast(e.message, 'error');
        }
        draw();
      };
    });
    const fileInput = /** @type {HTMLInputElement} */ ($('#einvoice-file', container));
    $('#import-einvoice', container).onclick = () => fileInput.click();
    fileInput.onchange = () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (file) previewEinvoice(file, draw, ctx.company);
    };
    $$('[data-einvoice]', container).forEach((b) => {
      b.onclick = () => showEinvoice(rows.find((r) => r.id === Number(b.dataset.einvoice)));
    });
    $$('[data-edit], [data-receipt]', container).forEach((b) => {
      b.onclick = () => open(rows.find((r) => r.id === Number(b.dataset.edit || b.dataset.receipt)));
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        const e = rows.find((r) => r.id === Number(b.dataset.del));
        if (await confirmDialog(at('expenses.confirm.delete'))) {
          try {
            await api.del(`/expenses/${e.id}`);
            toast(at('expenses.toast.deleted'), 'success');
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
      <tbody>${inv.lines.slice(0, 50).map((l) => html`<tr><td>${l.description}</td><td class="num">${l.quantity}</td><td class="num">${unitPrice(l.unit_price, c)}</td><td class="num">${l.tax_category} ${l.tax_rate} %</td><td class="num">${money(l.net_amount, c)}</td></tr>`)}</tbody>
    </table></div>` : ''}
    ${inv.warnings.length ? html`<ul id="einvoice-warnings" class="mt-16">${inv.warnings.map((w) => html`<li style="color:var(--warning)">${w}</li>`)}</ul>` : ''}`;
}

/** Read a file (preview without saving), then confirm → expense, vendor and archived original. */
async function previewEinvoice(file, onSaved, company) {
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
        ${isForeign(company.currency, inv.currency) ? baseField('', company, { credit: inv.is_credit }) : ''}
        <div class="field"><label>${at('expenses.form.notes')}</label><textarea name="notes" rows="2">${expense.notes}</textarea></div>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-import ${duplicate ? 'disabled' : ''}>${at('expenses.preview.import')}</button>`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      const btn = /** @type {HTMLButtonElement} */ (el.querySelector('[data-import]'));
      btn.onclick = async () => {
        if (!checkNumbers(body)) return;
        btn.disabled = true;
        const data = formToObject(body.querySelector('form'));
        const commit = new FormData();
        commit.append('file', file);
        commit.append('category', data.category || '');
        commit.append('notes', data.notes || '');
        commit.append('payment_date', data.payment_date || '');
        if (data.base_amount) commit.append('base_amount', String(data.base_amount));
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

/** What the mail says about the expense; the amount is on the receipt. Like an e-invoice it is unpaid until somebody says so. */
const fromDraft = (d) => ({ vendor: d.sender_name || d.sender_address, notes: d.subject, expense_date: d.received_at ? todayIso(new Date(d.received_at)) : todayIso(), payment_open: true });

/**
 * @param {any} expense
 * @param {any[]} clients
 * @param {() => any} onSaved
 * @param {{ lock?: string, draft?: any, company?: any }} [opts]
 */
function openExpenseModal(expense, clients, onSaved, { lock = '', draft = null, company = {} } = {}) {
  const isEdit = !!expense;
  let saved = expense; // set as soon as the server knows the expense: another try only sends what is missing
  openModal({
    title: at(isEdit ? 'expenses.modal.edit_title' : draft ? 'expenses.modal.draft_title' : 'expenses.modal.new_title'),
    wide: true,
    bodyHtml: expenseForm(expense || (draft ? fromDraft(draft) : {}), clients, company),
    footerHtml: html`${isEdit && company.asset_register ? html`<a class="btn" href="#/assets?expense=${expense.id}" style="margin-inline-end:auto">${at('expenses.modal.as_asset')}</a>` : ''}<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at(isEdit ? 'common.action.save' : 'expenses.modal.create')}</button>`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      bindVatCase(body.querySelector('form'));
      const day = /** @type {HTMLInputElement} */ (body.querySelector('[name=expense_date]'));
      const paid = /** @type {HTMLInputElement} */ (body.querySelector('[name=payment_date]'));
      const noReceipt = /** @type {HTMLElement} */ (body.querySelector('#exp-no-receipt'));
      const receipts = mountReceipts(body.querySelector('#exp-receipts'), {
        expense,
        draft,
        locked: isEdit && !!lock && String(expense.expense_date).slice(0, 10) <= lock,
        onChange: (count) => { noReceipt.hidden = count > 0 || !!(expense && expense.einvoice); },
        onRemoved: onSaved,
      });
      const currency = /** @type {HTMLSelectElement} */ (body.querySelector('[name=currency]'));
      const base = /** @type {HTMLElement} */ (body.querySelector('[data-base]'));
      const baseInput = /** @type {HTMLInputElement} */ (base.querySelector('input'));
      const amount = /** @type {HTMLInputElement} */ (body.querySelector('[name=amount]'));
      // The stored conversion belongs to the stored amount and currency: with another one it has to be entered again
      let stale = isEdit && baseInput.value !== '';
      baseInput.oninput = () => { stale = false; };
      const dropStale = () => {
        if (Number.isNaN(numberOf(amount))) return; // decided once the number is clear
        if (!stale || (numberOf(amount) === Number(expense.amount) && currency.value === String(expense.currency).toUpperCase())) return;
        baseInput.value = '';
        stale = false;
      };
      amount.onchange = dropStale;
      currency.onchange = () => { base.hidden = !isForeign(company.currency, currency.value); dropStale(); };
      // As long as nobody stated a payment day, the suggestion follows the document date
      let follow = isEdit ? !expense.payment_date && !expense.payment_open : !draft;
      paid.onchange = () => { follow = false; };
      day.onchange = () => { if (follow) paid.value = day.value; };
      const save = /** @type {HTMLButtonElement} */ (el.querySelector('[data-save]'));
      save.onclick = async () => {
        const form = body.querySelector('form');
        if (!checkForm(form)) return;
        const data = formToObject(form);
        data.amount = Number(data.amount);
        data.tax_amount = Number(data.tax_amount) || 0;
        data.billable = form.querySelector('[name=billable]').checked;
        data.no_receipt = form.querySelector('[name=no_receipt]').checked;
        if (data.vat_case_rate) data.vat_case_rate = Number(data.vat_case_rate);
        if (!data.client_id) data.client_id = null;
        data.base_amount = isForeign(company.currency, data.currency) && data.base_amount ? Number(data.base_amount) : null;
        if (!data.payment_date) data.payment_date = null;
        save.disabled = true;
        await receipts.ready();
        // With a receipt the question does not arise: leave the stored answer alone
        if (noReceipt.hidden) delete data.no_receipt;
        const first = !saved;
        try {
          if (saved) {
            const changes = changedFields(saved, data);
            // It belongs to amount and currency: with a new one of them the server wants it again
            if ('amount' in changes || 'currency' in changes) changes.base_amount = data.base_amount;
            saved = (await api.put(`/expenses/${saved.id}`, changes)).data;
          }
          else if (draft && receipts.draftFiles().length) saved = (await api.post(`/expenses/drafts/${draft.id}/accept`, { ...data, file_ids: receipts.draftFiles() })).data;
          else saved = (await api.post('/expenses', data)).data;
        } catch (e) {
          toast(e.message, 'error');
          save.disabled = false;
          return;
        }
        try {
          await receipts.upload(saved.id);
          toast(at(first ? 'expenses.toast.created' : 'expenses.toast.updated'), 'success');
          close();
        } catch (e) {
          if (e.message) toast(at('expenses.receipts.upload_failed', { error: e.message }), 'error');
          save.disabled = false;
        }
        onSaved();
      };
    },
  });
}
