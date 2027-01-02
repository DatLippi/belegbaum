import { currencyOptions, isForeign, openRateModal, rateMissing, rateNote, rateText, storedRate } from '../currency.js';
import { api, downloadPdf } from '../api.js';
import { mountAttachments } from '../widgets.js';
import { $, $$, money, unitPrice, number, date, dateRange, statusBadge, legacyBadge, toast, openModal, confirmDialog, formToObject, emptyState, debounce, METHOD_LABEL, STATUS_LABEL, qs, html, todayIso, icon } from '../ui.js';
import { checkForm, checkNumbers, fieldValue, numberOf, numeric, setNumber } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import { loadInstance } from '../instance.js';
import { demoButton } from '../onboard.js';
import { stepDone } from './tutorial.js';
import { openClientModal } from './clients.js';
import { missingInvoiceDetails, missingPaymentDetails, dueDateFor } from '../invoiceCheck.js';
import { billedPrice, documentTotals } from '../documentTotals.js';
import { loadSnippets, snippetLabel, bindSnippets } from '../snippets.js';
import { bindDiscount, discountField, discountPreview, excludesDiscount, offerText } from '../cashDiscount.js';
import { orderActions, bindOrderActions, orderCard, orderListLink } from './orderDocuments.js';
import '../i18n/locales/documents.js';

const KIND = {
  invoice: { base: '/invoices', dateField: 'invoice_date' },
  quote: { base: '/quotes', dateField: 'quote_date' },
};

/**
 * Texts that depend on the document type (invoice/quote): keys of their own per type instead of assembled words,
 * because
 * gender and article depend on the language. Keys are stored, and resolved when rendering (`kt`).
 */
const KIND_KEYS = {
  invoice: {
    plural: 'documents.invoice.plural',
    new: 'documents.invoice.new',
    edit_title: 'documents.invoice.edit_title',
    empty: 'documents.invoice.empty',
    confirm_delete: 'documents.invoice.confirm_delete',
    bulk_delete: 'documents.invoice.bulk_delete',
    number: 'documents.invoice.number',
    date: 'documents.invoice.date',
  },
  quote: {
    plural: 'documents.quote.plural',
    new: 'documents.quote.new',
    edit_title: 'documents.quote.edit_title',
    empty: 'documents.quote.empty',
    confirm_delete: 'documents.quote.confirm_delete',
    bulk_delete: 'documents.quote.bulk_delete',
    number: 'documents.quote.number',
    date: 'documents.quote.date',
  },
};
const kt = (kind, field, vars) => at(KIND_KEYS[kind][field], vars);

/**
 * Bulk actions per document type: value = `action[:status]` for POST {base}/bulk; text as a key (resolved when
 * rendering).
 */
const BULK_OPTIONS = {
  invoice: [
    ['status:sent', 'documents.bulk.status_sent'],
    ['status:draft', 'documents.bulk.status_draft'],
    ['status:cancelled', 'documents.bulk.status_cancelled'],
    ['mark_paid', 'documents.bulk.mark_paid'],
    ['email', 'documents.bulk.email'],
    ['delete', 'common.action.delete'],
  ],
  quote: [
    ['status:sent', 'documents.bulk.status_sent'],
    ['status:draft', 'documents.bulk.status_draft'],
    ['status:approved', 'documents.bulk.status_approved'],
    ['status:expired', 'documents.bulk.status_expired'],
    ['convert', 'documents.bulk.convert'],
    ['delete', 'common.action.delete'],
  ],
};

/** Question before bulk actions with consequences; `null` = run without a question. */
function bulkConfirm(action, n, kind, legacy) {
  if (action === 'status:cancelled' && legacy) return confirmDialog(at('documents.legacy.bulk_undo', { n: legacy }), { title: at('documents.legacy.undo'), okLabel: at('documents.bulk.apply') });
  if (action === 'delete') return confirmDialog(kt(kind, 'bulk_delete', { n }));
  if (action === 'mark_paid')
    return confirmDialog(at('documents.bulk.confirm_mark_paid', { n }), { danger: false, okLabel: at('documents.bulk.mark_paid') });
  if (action === 'convert')
    return confirmDialog(at('documents.bulk.confirm_convert', { n }), { danger: false, okLabel: at('documents.action.convert') });
  return null;
}

/* ============================ LIST ============================ */

export async function renderDocuments(container, ctx, kind) {
  const meta = KIND[kind];
  const state = { q: '', status: '', limit: 50, offset: 0 };
  const cur = ctx.company.currency;

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const res = await api.get(`${meta.base}${qs(state)}`);
    const rows = res.data;
    const total = res.total != null ? res.total : rows.length;
    const pageCount = Math.max(1, Math.ceil(total / state.limit));
    const page = Math.floor(state.offset / state.limit) + 1;
    const paginationHtml =
      total > state.limit
        ? html`<div class="flex-between mt-16">
            <span class="muted">${at('documents.list.range', { from: state.offset + 1, to: Math.min(state.offset + rows.length, total), total })}</span>
            <div class="btn-group">
              <button class="btn" id="page-prev" ${state.offset <= 0 ? 'disabled' : ''}>${icon('back')} ${at('common.action.back')}</button>
              <span class="chip">${at('documents.list.page', { page, pages: pageCount })}</span>
              <button class="btn" id="page-next" ${state.offset + state.limit >= total ? 'disabled' : ''}>${at('documents.list.next')} ${icon('arrow')}</button>
            </div>
          </div>`
        : '';

    const statusTabs = kind === 'invoice'
      ? [['', at('common.word.all')], ['draft', at('common.status.draft')], ['sent', at('common.status.sent')], ['partial', at('common.status.partial')], ['paid', at('common.status.paid')], ['overdue', at('common.status.overdue')]]
      : [['', at('common.word.all')], ['draft', at('common.status.draft')], ['sent', at('common.status.sent')], ['approved', at('common.status.approved')], ['expired', at('common.status.expired')]];

    container.innerHTML = html`
      <div class="toolbar">
        <input class="search" id="doc-search" placeholder="${at('documents.list.search_ph')}" value="${state.q}">
        <div class="pill-tabs">
          ${statusTabs.map(([v, l]) => html`<button data-status="${v}" class="${state.status === v ? 'active' : ''}">${l}</button>`)}
        </div>
        <div style="flex:1"></div>
        ${orderListLink(ctx, kind)}
        <a class="btn primary" href="#${meta.base}/new">${icon('plus')} ${kt(kind, 'new')}</a>
      </div>
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th style="width:28px"><label class="check-hit"><input type="checkbox" id="doc-all" aria-label="${at('common.select_all')}"></label></th><th>${at('documents.col.number')}</th><th>${at('common.field.client')}</th><th>${at('common.field.date')}</th><th>${kind === 'invoice' ? at('common.field.due_date') : at('documents.field.valid_until')}</th><th>${at('common.field.status')}</th><th class="num">${at('documents.col.total')}</th>${kind === 'invoice' ? html`<th class="num">${at('documents.col.balance')}</th>` : ''}<th></th></tr></thead>
        <tbody>
          ${rows.length ? rows.map((d) => docRow(d, kind, cur)) : html`<tr><td colspan="${kind === 'invoice' ? 9 : 8}">${emptyState(kt(kind, 'empty'), {
            illustration: 'invoice',
            valueProp: kind === 'invoice'
              ? at('common.empty.value.invoices')
              : at('common.empty.value.quotes'),
            actionHtml: html`<a class="btn primary" href="#${meta.base}/new">${icon('plus')} ${kt(kind, 'new')}</a>`,
            secondaryAction: kind === 'invoice' ? demoButton('invoice') : '',
          })}</td></tr>`}
        </tbody>
      </table></div></div>
      <div class="card card-pad mt-16" id="bulk-bar" style="display:none">
        <div class="inline">
          <strong id="bulk-count">0</strong>&nbsp;${at('documents.bulk.selected')}
          <select id="bulk-action" style="margin-left:12px">
            ${BULK_OPTIONS[kind].map(([v, l]) => html`<option value="${v}">${at(l)}</option>`)}
          </select>
          <button class="btn primary" id="bulk-apply">${at('documents.bulk.apply')}</button>
        </div>
      </div>
      ${paginationHtml}`;

    const doSearch = debounce((v) => { state.q = v; state.offset = 0; draw(); }, 350);
    $('#doc-search', container).oninput = (e) => doSearch(e.target.value);
    $$('[data-status]', container).forEach((b) => {
      b.onclick = () => { state.status = b.dataset.status; state.offset = 0; draw(); };
    });
    const prev = $('#page-prev', container);
    if (prev) prev.onclick = () => { state.offset = Math.max(0, state.offset - state.limit); draw(); };
    const next = $('#page-next', container);
    if (next) next.onclick = () => { state.offset += state.limit; draw(); };
    $$('[data-pdf]', container).forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        const d = rows.find((r) => r.id === Number(b.dataset.pdf));
        try {
          await downloadPdf(`${meta.base}/${d.id}/pdf`, `${d.number}.pdf`);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    const selected = () => $$('[data-check]', container).filter((c) => c.checked);
    const updateBar = () => {
      const n = selected().length;
      $('#bulk-bar', container).style.display = n ? '' : 'none';
      $('#bulk-count', container).textContent = String(n);
    };
    $$('[data-check]', container).forEach((c) => (c.onchange = updateBar));
    $('#doc-all', container).onchange = (e) => {
      $$('[data-check]', container).forEach((c) => (c.checked = e.target.checked));
      updateBar();
    };
    $('#bulk-apply', container).onclick = async () => {
      const ids = selected().map((c) => Number(c.dataset.check));
      if (!ids.length) return toast(at('documents.bulk.none_selected'), 'error');
      const [action, status] = $('#bulk-action', container).value.split(':');
      const legacy = rows.filter((r) => r.is_legacy && r.status !== 'cancelled' && ids.includes(r.id)).length;
      const ask = bulkConfirm(status === 'cancelled' ? `${action}:${status}` : action, ids.length, kind, legacy);
      if (ask && !(await ask)) return;
      try {
        const { data } = await api.post(`${meta.base}/bulk`, { action, status, ids });
        const firstError = data.items.find((i) => i.error);
        toast(
          firstError
            ? at('documents.bulk.done_failed', { done: data.succeeded, failed: data.failed, ref: firstError.number || '#' + firstError.id, error: firstError.error })
            : at('documents.bulk.done', { done: data.succeeded }),
          data.failed ? 'error' : 'success'
        );
        draw();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  };
  await draw();
}

function docRow(d, kind, cur) {
  const base = KIND[kind].base;
  return html`<tr class="row-link" data-row-status="${d.status}" data-href="#${base}/${d.id}">
    <td><label class="check-hit" data-stop><input type="checkbox" data-check="${d.id}" aria-label="${d.number}"></label></td>
    <td class="nowrap"><strong>${d.number}</strong>${legacyBadge(d)}</td>
    <td>${d.client_name}</td>
    <td>${date(d.invoice_date || d.quote_date)}</td>
    <td>${date(d.due_date || d.valid_until)}</td>
    <td>${statusBadge(d.effective_status || d.status)}</td>
    <td class="num">${money(d.total, d.currency || cur)}</td>
    ${kind === 'invoice' ? html`<td class="num">${d.balance > 0 ? money(d.balance, d.currency || cur) : '–'}</td>` : ''}
    <td class="right">${d.is_legacy ? '' : html`<button class="btn ghost sm" data-pdf="${d.id}" title="PDF">${icon('download', 'PDF')}</button>`}</td>
  </tr>`;
}

/* ============================ DETAIL ============================ */

/**
 * ZUGFeRD: if mandatory details are missing, the PDF is created without an embedded e-invoice – make that visible here
 * before the invoice is sent.
 */
async function showZugferdHint(el, id) {
  let check;
  try {
    check = (await api.get(`/invoices/${id}/xrechnung/check?format=zugferd`)).data;
  } catch (_) {
    return; // the note is optional
  }
  const errors = check.issues.filter((i) => i.level === 'error');
  if (!errors.length || !el.isConnected) return;
  el.innerHTML = String(html`<div class="card card-pad mt-16" style="border-left:3px solid var(--warning)">
    <strong>${at('documents.zugferd.title')}</strong> – ${at('documents.zugferd.text')}
    <ul id="zugferd-issues" style="margin:6px 0 0">${errors.map((i) => html`<li>${i.message}</li>`)}</ul>
  </div>`);
}

/** `mail`: open the mail dialog at once (link from the dashboard, `#/invoices/7?mail=1`) */
export async function renderDocumentDetail(container, ctx, kind, id, { mail = false } = {}) {
  const meta = KIND[kind];
  container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
  const d = (await api.get(`${meta.base}/${id}`)).data;
  if (!container.isConnected) return; // another page is open by now: do not open the mail dialog over it
  const cur = d.currency || ctx.company.currency;

  const eff = d.effective_status || d.status;
  // Applied deposit invoices are locked (otherwise the server answers with 409)
  const depositLocked = kind === 'invoice' && !!d.is_deposit && !!d.deposit_applied_to;

  const items = d.items
    .map(
      (it, i) => html`<tr>
      <td>${i + 1}</td>
      <td>${it.description}</td>
      <td class="num" data-label="${at('common.field.quantity')}">${number(it.quantity, 2)}</td>
      <td class="num" data-label="${at('common.field.price')}">${unitPrice(it.unit_price, cur)}</td>
      <td class="num" data-label="${at('documents.col.vat')}">${it.tax_rate}%</td>
      <td class="num">${money(it.line_total, cur)}</td>
    </tr>`
    );

  const payments = (d.payments || [])
    .map(
      (p) => html`<tr><td class="stack-title">${p.number}</td><td>${date(p.payment_date)}</td><td>${METHOD_LABEL[p.method] || p.method}</td><td class="num">${money(p.amount, cur)}${p.cash_discount > 0 ? html`<div class="muted">${at('discount.taken', { amount: money(p.cash_discount, cur) })}</div>` : ''}</td></tr>`
    );

  const publicUrl = `${location.origin}/#/public/${kind}/${d.public_token}`;
  // ZUGFeRD switched on: the invoice PDF contains the e-invoice (not for pro forma invoices)
  const zugferd = kind === 'invoice' && !!ctx.company.zugferd && d.invoice_type !== 'proforma' && !d.is_legacy;
  // Taken over from another program: the original document is there, so there is nothing to print, send or edit
  const legacy = !!d.is_legacy;

  // Without a rate the invoice counts in no report; a pro forma invoice only once money has arrived
  const needsRate = kind === 'invoice' && rateMissing(ctx.company.currency, d) && (d.status !== 'cancelled' || d.amount_paid > (d.legacy_paid || 0)) && (d.invoice_type !== 'proforma' || d.amount_paid > 0);
  const hasRate = kind === 'invoice' && isForeign(ctx.company.currency, d.currency) && !rateMissing(ctx.company.currency, d);

  // At most three actions visible, exactly one of them highlighted: issue (draft), payment or convert, otherwise PDF
  const canIssue = kind === 'invoice' && d.status === 'draft' && !depositLocked;
  const canPay = kind === 'invoice' && d.balance > 0 && d.status !== 'draft' && d.status !== 'cancelled';
  const canConvert = kind === 'quote' && d.status !== 'converted';
  const pdfIsMain = !canIssue && !canPay && !canConvert;
  const editAttrs = depositLocked ? html`disabled title="${at('documents.detail.deposit_locked')}"` : '';

  // Actions used less often are under "Weitere"; IDs stay, the handlers below find them as before
  const moreActions = [
    canPay && !legacy ? html`<button class="dropdown-item" role="menuitem" id="btn-edit" ${editAttrs}>${icon('edit')} ${at('common.action.edit')}</button>` : '',
    canIssue ? html`<button class="dropdown-item" role="menuitem" id="btn-send">${icon('mail')} ${at('documents.detail.send_email')}</button>` : '',
    kind === 'quote' && ['draft', 'sent'].includes(d.status) ? html`<button class="dropdown-item" role="menuitem" id="btn-accept">${icon('check')} ${at('documents.detail.accept')}</button>` : '',
    ...orderActions(ctx, kind, d),
    d.public_token && !legacy ? html`<button class="dropdown-item" role="menuitem" id="btn-copy-link">${icon('external-link')} ${at('documents.detail.copy_link')}</button>` : '',
    kind === 'invoice' && d.invoice_type !== 'proforma' && !legacy ? html`<button class="dropdown-item" role="menuitem" id="btn-xrechnung">${icon('download')} XRechnung (XML)</button>` : '',
    kind === 'quote' && d.status !== 'converted' ? html`<button class="dropdown-item" role="menuitem" id="btn-deposit">% ${at('documents.deposit.create')}</button>` : '',
    kind === 'invoice' && (d.available_deposits || []).length ? html`<button class="dropdown-item" role="menuitem" id="btn-apply-deposits">% ${at('documents.detail.apply_deposits')}</button>` : '',
    kind === 'invoice' && (!d.invoice_type || d.invoice_type === 'invoice') && d.status !== 'draft' && !depositLocked ? html`<button class="dropdown-item" role="menuitem" id="btn-credit">${icon('repeat')} ${at('documents.detail.credit')}</button>` : '',
    legacy && d.status !== 'cancelled' ? html`<div class="dropdown-sep"></div><button class="dropdown-item danger" role="menuitem" id="btn-undo-legacy">${icon('back')} ${at('documents.legacy.undo')}</button>` : '',
    kind === 'invoice' && d.status !== 'draft' ? '' : html`<div class="dropdown-sep"></div><button class="dropdown-item danger" role="menuitem" id="btn-del" ${depositLocked ? html`disabled title="${at('documents.detail.deposit_locked')}"` : ''}>${icon('trash')} ${at('common.action.delete')}</button>`,
  ].filter(Boolean);

  container.innerHTML = html`
    <div class="flex-between doc-head">
      <div>
        <a href="#${meta.base}" class="muted">${icon('back')} ${kt(kind, 'plural')}</a>
        <h2 style="margin:8px 0 2px">${d.number} ${statusBadge(eff)}${kind === 'invoice' && d.is_deposit ? html` <span class="badge converted">${at('documents.deposit.badge')}</span>` : ''}${legacyBadge(d)}</h2>
        <div class="muted">${at('documents.detail.for')} <a href="#/clients/${d.client_id}">${d.client ? d.client.name : ''}</a></div>
      </div>
      <div class="action-bar">
        ${canIssue ? html`<button class="btn primary" id="btn-issue">${icon('check')} ${at('documents.detail.issue')}</button>` : ''}
        ${canPay ? html`<button class="btn primary" id="btn-pay">${at('documents.pay.title')}</button>` : ''}
        ${canConvert ? html`<button class="btn primary" id="btn-convert">${icon('arrow')} ${at('documents.detail.convert')}</button>` : ''}
        ${legacy ? '' : html`<button class="btn${pdfIsMain ? ' primary' : ''}" id="btn-pdf" ${zugferd ? html`title="${at('documents.detail.pdf_zugferd_title')}"` : ''}>${icon('download')} PDF${zugferd ? ' (ZUGFeRD)' : ''}</button>`}
        ${kind === 'invoice' && !canIssue && !legacy ? html`<button class="btn" id="btn-send">${icon('mail')} ${at('documents.detail.send_email')}</button>` : ''}
        ${canPay || legacy ? '' : html`<button class="btn" id="btn-edit" ${editAttrs}>${icon('edit')} ${at('common.action.edit')}</button>`}
        ${moreActions.length ? html`<div class="dropdown">
          <button class="btn" id="btn-more" data-menu-toggle aria-haspopup="menu" aria-expanded="false">${icon('more')} ${at('documents.detail.more')}</button>
          <div class="dropdown-menu" role="menu">${moreActions}</div>
        </div>` : ''}
      </div>
    </div>
    ${kind === 'invoice' ? depositInfoHtml(d, cur) : ''}
    ${legacy ? html`<div class="export-note" id="legacy-info"><p>${at('documents.legacy.info', { date: date(d.legacy_since) })}</p>
      ${d.legacy_paid > 0 ? html`<p>${at('documents.legacy.paid_before', { amount: money(d.legacy_paid, cur) })}</p>` : ''}</div>` : ''}
    ${needsRate ? rateNote(ctx.can('invoices', 'write')) : ''}
    <div id="einvoice-hint"></div>
    <div id="xr-notes"></div>

    <div class="grid cols-3 mt-16">
      <div class="card kpi accent"><div class="label">${at('documents.detail.kpi_total')}</div><div class="value">${money(d.total, cur)}</div></div>
      ${kind === 'invoice' ? html`
      <div class="card kpi${d.amount_paid > 0 ? ' success' : ''}"><div class="label">${at('common.status.paid')}</div><div class="value">${money(d.amount_paid, cur)}</div></div>
      <div class="card kpi warning"><div class="label">${at('documents.col.balance')}</div><div class="value">${money(d.balance, cur)}</div></div>` : html`
      <div class="card kpi"><div class="label">${at('common.field.date')}</div><div class="value" style="font-size:18px">${date(d.quote_date)}</div></div>
      <div class="card kpi"><div class="label">${at('documents.field.valid_until')}</div><div class="value" style="font-size:18px">${date(d.valid_until)}</div></div>`}
    </div>

    <div class="grid cols-2 mt-16 doc-body">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('documents.detail.items')}</h2></div>
        <div class="table-wrap"><table class="items-stack">
          <thead><tr><th>#</th><th>${at('common.field.description')}</th><th class="num">${at('common.field.quantity')}</th><th class="num">${at('common.field.price')}</th><th class="num">${at('documents.col.vat')}</th><th class="num">${at('common.field.amount')}</th></tr></thead>
          <tbody>${items.length ? items : html`<tr><td colspan="6" class="muted">${at('documents.detail.no_items')}</td></tr>`}</tbody>
        </table></div>
        <div class="totals-box mt-16">
          <div class="row"><span>${at('documents.totals.subtotal')}</span><span>${money(d.subtotal, cur)}</span></div>
          ${d.discount_total > 0 ? html`<div class="row"><span>${at('documents.totals.discount')}</span><span>- ${money(d.discount_total, cur)}</span></div>` : ''}
          <div class="row"><span>${at('documents.totals.vat')}</span><span>${money(d.tax_total, cur)}</span></div>
          <div class="row total"><span>${at('common.word.total')}</span><span>${money(d.total, cur)}</span></div>
        </div>
      </div>

      <div>
        <div class="card card-pad">
          <div class="section-title"><h2>${at('common.action.details')}</h2></div>
          ${detailField(kt(kind, 'number'), d.number)}
          ${d.po_number ? detailField(at('documents.field.po_number'), d.po_number) : ''}
          ${detailField(at('common.field.date'), date(d[meta.dateField]))}
          ${kind === 'invoice' && d.service_from ? detailField(at(d.service_to !== d.service_from ? 'documents.field.service_period' : 'documents.field.service_date'), dateRange(d.service_from, d.service_to)) : ''}
          ${d.tax_mode && d.tax_mode !== 'standard' ? detailField(at('documents.field.tax_mode'), at(`clients.tax_mode.${d.tax_mode}`)) : ''}
          ${kind === 'invoice' ? detailField(at('documents.field.due_on'), date(d.due_date)) : detailField(at('documents.field.valid_until'), date(d.valid_until))}
          ${hasRate ? detailField(at('currency.rate'), html`${rateText(d, ctx.company.currency)}${d.status !== 'cancelled' && ctx.can('invoices', 'write') ? html` <button class="btn ghost sm" data-rate>${icon('edit', at('currency.rate_change'))}</button>` : ''}`) : ''}
          ${kind === 'invoice' && d.cash_discount ? detailField(at('discount.detail'), offerText(d.cash_discount, d.total, cur)) : ''}
          ${detailField(at('documents.detail.created'), date(d.created_at))}
          ${kind === 'invoice' ? html`<div id="doc-mailstatus"></div>` : ''}
        </div>
        ${d.notes || d.terms ? html`
        <div class="card card-pad mt-16">
          ${d.notes ? html`<h3 style="font-size:13px">${at('documents.detail.notes')}</h3><p class="muted">${d.notes}</p>` : ''}
          ${d.terms ? html`<h3 style="font-size:13px">${at('documents.field.terms')}</h3><p class="muted">${d.terms}</p>` : ''}
        </div>` : ''}
        ${orderCard(d)}
        ${kind === 'quote' && (d.deposits || []).length ? quoteDepositsCard(d, cur) : ''}
        ${kind === 'invoice' && payments.length ? html`
        <div class="card card-pad mt-16">
          <div class="section-title"><h2>${at('documents.detail.payments')}</h2></div>
          <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('documents.col.number')}</th><th>${at('common.field.date')}</th><th>${at('documents.col.method')}</th><th class="num">${at('common.field.amount')}</th></tr></thead><tbody>${payments}</tbody></table></div>
        </div>` : ''}
      </div>

      <div class="card card-pad mt-16">
        <div class="section-title"><h2>${at('documents.detail.attachments')}</h2></div>
        <div id="doc-attachments"></div>
      </div>
    </div>`;

  const undoBtn = $('#btn-undo-legacy', container);
  if (undoBtn) undoBtn.onclick = async () => {
    if (!(await confirmDialog(at('documents.legacy.undo_confirm', { number: d.number }), { title: at('documents.legacy.undo'), okLabel: at('documents.legacy.undo') }))) return;
    try {
      await api.post(`/invoices/${d.id}/status`, { status: 'cancelled' });
      toast(at('documents.legacy.undone'), 'success');
      renderDocumentDetail(container, ctx, kind, id);
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const pdfBtn = $('#btn-pdf', container);
  if (pdfBtn) pdfBtn.onclick = async () => {
    await downloadPdf(`${meta.base}/${d.id}/pdf`, `${d.number}.pdf`);
    if (kind === 'invoice') stepDone('invoice_pdf');
  };
  if (zugferd) showZugferdHint($('#einvoice-hint', container), d.id);
  mountAttachments($('#doc-attachments', container), kind, d.id).catch(() => {});
  if (kind === 'invoice') loadMailStatus($('#doc-mailstatus', container), d.id);
  bindOrderActions(container, kind, d, () => renderDocumentDetail(container, ctx, kind, id));
  const copyLink = $('#btn-copy-link', container);
  if (copyLink) copyLink.onclick = () => {
    navigator.clipboard?.writeText(publicUrl).then(
      () => toast(at('documents.toast.link_copied', { url: publicUrl }), 'success'),
      () => toast(publicUrl)
    );
  };
  // Issued is final: without an item with a description neither issue nor send
  const described = d.items.some((it) => String(it.description || '').trim());
  // Name missing details and lead to them before the invoice is issued
  const missing = canIssue && d.invoice_type === 'invoice' ? [...missingInvoiceDetails(d, ctx.company), ...missingPaymentDetails(d, ctx.company)] : [];
  const editClient = async (focus = '', { note = '', thenMail = false } = {}) => {
    try {
      const client = (await api.get(`/clients/${d.client_id}`)).data;
      await openClientModal(client, (saved) => renderDocumentDetail(container, ctx, kind, id, { mail: thenMail && !!saved?.email }), { note });
      if (focus) /** @type {HTMLElement | null} */ (document.querySelector(`#client-form [name="${focus}"]`))?.focus();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  /** Question with the missing details; `true` only for "Trotzdem …". */
  const askIncomplete = (/** @type {any} */ question, /** @type {string} */ okLabel) => new Promise((resolve) => {
    const has = (/** @type {string} */ scope) => missing.some((m) => m.startsWith(scope));
    const need = [missing.includes('company.address') ? 'street,address' : '', missing.includes('company.name') ? 'name' : '', missing.some((m) => ['company.tax', 'company.vat_id'].includes(m)) ? 'vat_number' : ''].filter(Boolean).join(',');
    // The bank details have their own tab; whatever belongs into the company form comes first
    const bankOnly = has('company') && !need;
    const fixCompany = `#/settings?tab=${bankOnly ? 'payments&need=bank_details' : `company&need=${need}`}&back=${encodeURIComponent(`#${meta.base}/${d.id}`)}`;
    openModal({
      title: at('documents.incomplete.title'),
      bodyHtml: html`<p style="margin-top:0">${at('documents.incomplete.intro')}</p>
        <ul id="missing-details">${missing.map((m) => html`<li>${at(`documents.incomplete.${m}`)}</li>`)}</ul>
        <p class="muted mb-0">${question}</p>`,
      footerHtml: html`<button class="btn ghost" data-ok>${okLabel}</button>
        ${has('invoice') ? html`<a class="btn" href="#${meta.base}/${d.id}/edit" data-close>${at('documents.xr.fix_invoice')}</a>` : ''}
        ${has('client') && d.client_id && ctx.can('clients', 'write') ? html`<button class="btn${has('company') ? '' : ' primary'}" data-fix-client>${at('documents.xr.fix_client')}</button>` : ''}
        ${has('company') && ctx.can('admin', 'write') ? html`<a class="btn primary" href="${fixCompany}" data-close>${at(bankOnly ? 'documents.incomplete.fix_bank' : 'documents.xr.fix_company')}</a>` : ''}`,
      onClose: () => resolve(false),
      onMount({ el, close }) {
        el.querySelectorAll('[data-close]').forEach((/** @type {any} */ a) => { a.onclick = close; });
        el.querySelector('[data-ok]').onclick = () => { resolve(true); close(); };
        const fix = el.querySelector('[data-fix-client]');
        if (fix) fix.onclick = () => { close(); void editClient(missing.includes('client.address') ? 'address1' : 'vat_number'); };
      },
    });
  });
  const sendBtn = $('#btn-send', container);
  if (sendBtn) {
    sendBtn.onclick = async () => {
      // Really goes to the client: name the recipient first; without an email address first go to the client
      if (canIssue && !described) return toast(at('documents.editor.describe_item'), 'error');
      const to = d.client?.email;
      if (!to && d.client_id && ctx.can('clients', 'write')) {
        return editClient('email', { note: at('documents.detail.send_needs_email'), thenMail: true });
      }
      if (!to) return toast(at('documents.mail.no_address'), 'error');
      if (missing.length && !(await askIncomplete(at('documents.mail.issues_draft'), at('documents.incomplete.write_anyway')))) return;
      sendBtn.disabled = true;
      try {
        await openMailDialog(d, { issues: canIssue, settings: ctx.can('admin', 'write'), busy: (on) => { sendBtn.disabled = on; }, onSent: () => { if (sendBtn.isConnected) renderDocumentDetail(container, ctx, kind, id); } });
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        sendBtn.disabled = false;
      }
    };
    if (mail) {
      history.replaceState(null, '', `#${meta.base}/${id}`); // otherwise the dialog opens again with every reload
      sendBtn.click();
    }
  }
  const xrBtn = $('#btn-xrechnung', container);
  if (xrBtn) {
    const downloadXml = () => downloadPdf(`/invoices/${d.id}/xrechnung`, `${d.number}-xrechnung.xml`).then(
      () => true,
      (e) => {
        toast(e.message, 'error');
        return false;
      }
    );
    // Check mandatory details first: the recipient rejects an incomplete XRechnung
    xrBtn.onclick = async () => {
      let check;
      try {
        check = (await api.get(`/invoices/${d.id}/xrechnung/check`)).data;
      } catch (e) {
        return toast(e.message, 'error');
      }
      const errors = check.issues.filter((i) => i.level === 'error');
      const scopes = new Set(errors.map((i) => String(i.field || '').split('.')[0]));
      const companyNeeds = errors.filter((i) => String(i.field).startsWith('company.')).map((i) => i.field.slice(8)).join(',');
      // Only notes (e.g. no Leitweg-ID for B2B): download directly, show the note
      // Only notes (e.g. no Leitweg-ID for B2B): download, confirm briefly, the notes are in a box below the
      // buttons that can be closed, instead of in a long message above them
      if (!errors.length) {
        if (!(await downloadXml())) return;
        showXrNotes($('#xr-notes', container), check.issues);
        if (check.issues.length) toast(at('documents.xr.downloaded_notes', { count: check.issues.length }), 'success');
        return;
      }
      openModal({
        title: at('documents.xr.title'),
        bodyHtml: html`<p>${at('documents.xr.intro')}</p>
          <ul id="xr-issues">${check.issues.map(
            (i) => html`<li data-level="${i.level}" style="${i.level === 'error' ? 'color:var(--danger)' : ''}">${i.message}</li>`
          )}</ul>
          <p class="muted" style="font-size:12px">${at('documents.xr.hint')}</p>`,
        // A direct way to every place concerned, instead of having to look for the mandatory details oneself
        footerHtml: html`<button class="btn" data-ok>${at('documents.xr.download_anyway')}</button>
          ${scopes.has('invoice') ? html`<a class="btn" href="#${meta.base}/${d.id}/edit" data-close>${at('documents.xr.fix_invoice')}</a>` : ''}
          ${scopes.has('company') ? html`<a class="btn${scopes.has('client') ? '' : ' primary'}" href="#/settings?tab=company&need=${companyNeeds}&back=${encodeURIComponent(`#${meta.base}/${d.id}`)}" data-close>${at('documents.xr.fix_company')}</a>` : ''}
          ${scopes.has('client') && d.client_id ? html`<button class="btn primary" data-fix-client>${at('documents.xr.fix_client')}</button>` : ''}`,
        onMount({ el, close }) {
          el.querySelectorAll('[data-close]').forEach((a) => { a.onclick = close; });
          el.querySelector('[data-ok]').onclick = () => {
            close();
            downloadXml();
          };
          const fixClient = el.querySelector('[data-fix-client]');
          if (fixClient) {
            fixClient.onclick = async () => {
              close();
              try {
                const client = (await api.get(`/clients/${d.client_id}`)).data;
                // After saving check again at once: if nothing is missing any more, the download starts
                await openClientModal(client, () => xrBtn.click());
              } catch (e) {
                toast(e.message, 'error');
              }
            };
          }
        },
      });
    };
  }
  const rateBtn = $('[data-rate]', container);
  if (rateBtn) rateBtn.onclick = () => openRateModal(d, ctx.company.currency, () => renderDocumentDetail(container, ctx, kind, id));
  const creditBtn = $('#btn-credit', container);
  if (creditBtn) {
    creditBtn.onclick = async () => {
      if (!(await confirmDialog(at('documents.credit.confirm'), { danger: false, okLabel: at('documents.action.create') }))) return;
      const credit = (await api.post(`/invoices/${d.id}/credit`)).data;
      toast(at('documents.credit.toast', { number: credit.number }), 'success');
      location.hash = `#/invoices/${credit.id}`;
    };
  }
  const convertBtn = $('#btn-convert', container);
  if (convertBtn) {
    convertBtn.onclick = async () => {
      if (!(await confirmDialog(at('documents.convert.confirm'), { danger: false, okLabel: at('documents.action.convert') }))) return;
      try {
        const res = await api.post(`/quotes/${d.id}/convert`);
        const inv = res.data;
        const applied = (res.deposits_applied || []).length;
        toast(applied ? at('documents.convert.toast_deposits', { number: inv.number, n: applied }) : at('documents.convert.toast', { number: inv.number }), 'success');
        if (res.notice) toast(res.notice, 'info');
        location.hash = `#/invoices/${inv.id}`;
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  }
  const depositBtn = $('#btn-deposit', container);
  if (depositBtn) depositBtn.onclick = () => openDepositModal(d, cur);
  const applyBtn = $('#btn-apply-deposits', container);
  if (applyBtn) applyBtn.onclick = () => openApplyDepositsModal(d, cur, () => renderDocumentDetail(container, ctx, kind, id));
  const payBtn = $('#btn-pay', container);
  if (payBtn) payBtn.onclick = () => openPaymentModal(ctx, { client_id: d.client_id, invoice_id: d.id, balance: d.balance, currency: d.currency, invoice: d }, () => renderDocumentDetail(container, ctx, kind, id));
  // Status actions: issuing cannot be undone (GoBD), hence with a question
  const statusAction = (selector, status, question, okLabel, done, ask = () => confirmDialog(question, { danger: false, okLabel })) => {
    const btn = $(selector, container);
    if (!btn) return;
    btn.onclick = async () => {
      if (!(await ask())) return;
      try {
        await api.post(`${meta.base}/${d.id}/status`, { status });
        toast(done, 'success');
        renderDocumentDetail(container, ctx, kind, id);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  };
  // For €0 only with a clear question
  const issueQuestion = at(Number(d.total) > 0 ? 'documents.detail.issue_confirm' : 'documents.detail.issue_confirm_zero', { number: d.number });
  statusAction('#btn-issue', 'sent', issueQuestion, at('documents.detail.issue'), at('documents.toast.issued', { number: d.number }), missing.length ? () => askIncomplete(issueQuestion, at('documents.incomplete.issue_anyway')) : undefined);
  const issueBtn = $('#btn-issue', container);
  if (issueBtn && !described) issueBtn.onclick = () => toast(at('documents.editor.describe_item'), 'error');
  statusAction('#btn-accept', 'approved', at('documents.detail.accept_confirm', { number: d.number }), at('documents.detail.accept'), at('documents.toast.accepted', { number: d.number }));
  const editBtn = $('#btn-edit', container);
  if (editBtn) editBtn.onclick = () => {
    if (!depositLocked) location.hash = `#${meta.base}/${d.id}/edit`;
  };
  const delBtn = $('#btn-del', container);
  if (delBtn) delBtn.onclick = async () => {
    if (depositLocked) return;
    if (await confirmDialog(kt(kind, 'confirm_delete', { number: d.number }))) {
      await api.del(`${meta.base}/${d.id}`);
      toast(at('common.state.deleted'), 'success');
      location.hash = `#${meta.base}`;
    }
  };
}

/* ======================= DEPOSITS ======================= */

/** Note line in the invoice detail: deposit (source/application) or deposits applied. */
function depositInfoHtml(d, cur) {
  const parts = [];
  if (d.is_deposit) {
    parts.push(
      html`${at('documents.deposit.info_invoice')}${d.deposit_quote_id ? html` ${at('documents.deposit.info_for_quote')} <a href="#/quotes/${d.deposit_quote_id}">${d.deposit_quote_number || '#' + d.deposit_quote_id}</a>` : ''}`
    );
    parts.push(
      d.deposit_applied_to
        ? html`${at('documents.deposit.applied_in')} <a href="#/invoices/${d.deposit_applied_to}">${d.deposit_applied_to_number || '#' + d.deposit_applied_to}</a> – ${at('documents.deposit.locked')}`
        : at('documents.deposit.not_applied')
    );
    if (d.credit_note_number) parts.push(at('documents.deposit.credited', { number: d.credit_note_number }));
  }
  if ((d.applied_deposits || []).length) {
    parts.push(
      html`${at('documents.deposit.applied_list')} ${d.applied_deposits.map(
        (a, i) => html`${i ? ', ' : ''}<a href="#/invoices/${a.id}">${a.number}</a> (${money(a.total, cur)})`
      )}`
    );
  }
  if (!parts.length) return '';
  return html`<div class="card card-pad mt-16"><div>${parts.map((part, i) => html`${i ? ' · ' : ''}${part}`)}</div><div class="muted" style="font-size:12px;margin-top:4px">${at('documents.deposit.tax_hint')}</div></div>`;
}

function depositRows(list, cur) {
  return list
    .map(
      (x) => html`<tr>
        <td class="stack-title"><a href="#/invoices/${x.id}">${x.number}</a></td>
        <td>${date(x.invoice_date)}</td>
        <td>${statusBadge(x.status)}</td>
        <td class="num">${money(x.subtotal - (x.discount_total || 0), cur)}</td>
        <td class="num">${money(x.total, cur)}</td>
        <td>${x.deposit_applied_to ? html`${at('documents.deposit.applied_in')} <a href="#/invoices/${x.deposit_applied_to}">${x.deposit_applied_to_number || ''}</a>` : x.credit_note_number ? at('documents.deposit.credited', { number: x.credit_note_number }) : '–'}</td>
      </tr>`
    );
}

const depositHead = () => html`<thead><tr><th>${at('documents.col.number')}</th><th>${at('common.field.date')}</th><th>${at('common.field.status')}</th><th class="num">${at('documents.col.net')}</th><th class="num">${at('documents.col.gross')}</th><th>${at('documents.col.applied')}</th></tr></thead>`;

function quoteDepositsCard(d, cur) {
  return html`<div class="card card-pad mt-16">
    <div class="section-title"><h2>${at('documents.deposit.title')}</h2></div>
    <div class="table-wrap"><table class="stack stack-full">${depositHead()}<tbody>${depositRows(d.deposits, cur)}</tbody></table></div>
    <p class="muted mb-0">${at('documents.deposit.remaining', { amount: money(d.deposit_remaining, cur) })}</p>
  </div>`;
}

/** Modal: create a deposit invoice for the quote (percentage or net amount). */
function openDepositModal(quote, cur) {
  const existing = quote.deposits || [];
  openModal({
    title: at('documents.deposit.modal_title', { number: quote.number }),
    wide: true,
    bodyHtml: html`
      <form id="deposit-form">
        <div class="form-row">
          <div class="field"><label>${at('common.field.type')}</label><select name="mode">
            <option value="percent">${at('documents.deposit.mode_percent')}</option>
            <option value="amount">${at('documents.deposit.mode_amount')}</option>
          </select></div>
          <div class="field"><label>${at('documents.deposit.value')}</label><input ${numeric('', { min: 0.01 })} name="value" required placeholder="${at('documents.deposit.value_ph')}"></div>
        </div>
        <p class="muted">${at('documents.deposit.net_line', { net: money(quote.subtotal - (quote.discount_total || 0), cur) })} <strong>${money(quote.deposit_remaining ?? 0, cur)}</strong>.
          ${at('documents.deposit.explain')}</p>
        ${existing.length ? html`<h3 style="font-size:13px">${at('documents.deposit.existing')}</h3><div class="table-wrap"><table>${depositHead()}<tbody>${depositRows(existing, cur)}</tbody></table></div>` : ''}
        <p class="muted mb-0" style="font-size:12px">${at('documents.deposit.tax_hint')}</p>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('documents.deposit.create')}</button>`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const form = body.querySelector('form');
        if (!checkForm(form)) return;
        const data = formToObject(form);
        const payload = { [data.mode === 'amount' ? 'amount' : 'percent']: Number(data.value) };
        try {
          const inv = (await api.post(`/quotes/${quote.id}/deposit`, payload)).data;
          toast(at('documents.deposit.toast_created', { number: inv.number }), 'success');
          close();
          location.hash = `#/invoices/${inv.id}`;
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

/** Modal: apply open (sent) deposits in this draft final invoice. */
function openApplyDepositsModal(inv, cur, onDone) {
  const list = inv.available_deposits || [];
  openModal({
    title: at('documents.apply.title', { number: inv.number }),
    bodyHtml: html`
      <form id="apply-deposits-form">
        ${list
          .map(
            (x) => html`<label style="display:flex;gap:8px;align-items:center;padding:4px 0">
              <input type="checkbox" name="dep" value="${x.id}" checked>
              <span><strong>${x.number}</strong> ${x.deposit_quote_number
                ? at('documents.apply.row_quote', { date: date(x.invoice_date), quote: x.deposit_quote_number, net: money(x.subtotal - (x.discount_total || 0), cur), gross: money(x.total, cur) })
                : at('documents.apply.row', { date: date(x.invoice_date), net: money(x.subtotal - (x.discount_total || 0), cur), gross: money(x.total, cur) })}${x.credit_note_number ? html`<br><span class="muted">${at('documents.apply.credited', { number: x.credit_note_number })}</span>` : ''}</span>
            </label>`
          )}
        <p class="muted">${at('documents.apply.hint')}</p>
        <p class="muted mb-0" style="font-size:12px">${at('documents.deposit.tax_hint')}</p>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('documents.apply.submit')}</button>`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const ids = $$('input[name=dep]', body).filter((c) => c.checked).map((c) => Number(c.value));
        if (!ids.length) return toast(at('documents.apply.none'), 'error');
        try {
          await api.post(`/invoices/${inv.id}/apply-deposits`, { deposit_ids: ids });
          toast(at('documents.apply.toast', { n: ids.length }), 'success');
          close();
          onDone();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

/**
 * No mail server yet, or sending is blocked on this installation (`offline`, where a mail server would not help): say so before anybody writes a text, and offer what works without one, the PDF to send by hand.
 * @param {any} d invoice
 * @param {{ to: string, issues: boolean, settings: boolean, offline: boolean }} o
 */
function openNoMailServer(d, { to, issues, settings, offline }) {
  const setUp = settings && !offline;
  openModal({
    title: at('documents.mail.title', { number: d.number }),
    bodyHtml: html`<p class="mt-0">${at(offline ? 'documents.mail.offline' : 'documents.mail.no_server')}</p>
      <p>${issues ? at('documents.mail.no_server_draft') : at('documents.mail.no_server_pdf', { to })}</p>
      ${offline ? '' : html`<p class="muted mb-0">${at(settings ? 'documents.mail.no_server_setup' : 'documents.mail.no_server_ask')}</p>`}`,
    footerHtml: html`${setUp ? html`<a class="btn${issues ? ' primary' : ''}" href="#/settings?tab=email" data-setup>${at('documents.mail.setup')}</a>` : ''}
      ${issues && !setUp ? html`<button class="btn primary" data-close>${at('common.action.close')}</button>` : ''}
      ${issues ? '' : html`<button class="btn primary" data-pdf>${icon('download')} ${at('documents.mail.get_pdf')}</button>`}`,
    onMount({ el, close }) {
      const setup = el.querySelector('[data-setup]');
      if (setup) setup.onclick = close;
      const ok = el.querySelector('[data-close]');
      if (ok) ok.onclick = close;
      const pdf = el.querySelector('[data-pdf]');
      if (pdf) pdf.onclick = () => { close(); $('#btn-pdf')?.click(); };
    },
  });
}

/**
 * Mail with an invoice: choose a template, adjust subject and message, send. The recipient is the client's address.
 * @param {any} d invoice
 * @param {{ issues: boolean, settings: boolean, busy: (on: boolean) => void, onSent: () => void }} o `issues`: sending issues the draft; `settings`: may set up the mail server;
 *   `busy`: a mail is on its way, even if the dialog has been closed meanwhile
 */
export async function openMailDialog(d, { issues, settings, busy, onSent }) {
  const load = async (/** @type {string} */ template) => (await api.get(`/invoices/${d.id}/email${qs({ template_id: template })}`)).data;
  const [mail, snippets, { offline }] = await Promise.all([load(''), loadSnippets(), loadInstance()]);
  if (offline || !mail.mail_server) return openNoMailServer(d, { to: mail.to, issues, settings, offline: !!offline });
  openModal({
    title: at('documents.mail.title', { number: d.number }),
    wide: true,
    bodyHtml: html`<form id="mail-form">
      <p class="mt-0">${at('documents.mail.to')} <strong>${mail.to}</strong><br><span class="muted">${at('documents.mail.attachment', { file: `${d.number}.pdf` })}</span></p>
      ${mail.templates.length ? html`<div class="field"><label for="mail-template">${at('documents.mail.template')}</label><select id="mail-template">
        ${mail.templates.map((/** @type {any} */ t) => html`<option value="${t.id}" ${t.id === mail.template_id ? 'selected' : ''}>${t.name || at('documents.mail.unnamed')}</option>`)}
        <option value="builtin" ${mail.template_id === 'builtin' ? 'selected' : ''}>${at('documents.mail.builtin')}</option>
      </select></div>` : ''}
      <div class="field"><label for="mail-subject">${at('documents.mail.subject')}</label><input id="mail-subject" maxlength="500" value="${mail.subject}"></div>
      <div class="field">${snippetLabel({ id: 'mail-body', label: at('documents.mail.body'), field: 'mail', snippets })}<textarea id="mail-body" rows="11">${mail.body}</textarea></div>
      ${issues ? html`<p class="muted mb-0">${at('documents.mail.issues_draft')}</p>` : ''}
    </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" type="submit" form="mail-form" data-send>${icon('mail')} ${at('documents.detail.send_email')}</button>`,
    onMount({ el, body, close }) {
      const form = /** @type {HTMLFormElement} */ (body.querySelector('#mail-form'));
      const subject = /** @type {HTMLInputElement} */ (body.querySelector('#mail-subject'));
      const text = /** @type {HTMLTextAreaElement} */ (body.querySelector('#mail-body'));
      const select = /** @type {HTMLSelectElement | null} */ (body.querySelector('#mail-template'));
      const send = /** @type {HTMLButtonElement} */ (el.querySelector('[data-send]'));
      let shown = mail;
      bindSnippets(body, snippets);
      el.querySelector('[data-cancel]').onclick = close;
      if (select) select.onchange = async () => {
        const wanted = select.value;
        const edited = subject.value !== shown.subject || text.value !== shown.body;
        select.value = String(shown.template_id);
        if (edited && !(await confirmDialog(at('documents.mail.confirm_template'), { danger: false, okLabel: at('documents.mail.template_apply') }))) return;
        send.disabled = select.disabled = true;
        try {
          shown = await load(wanted);
          select.value = wanted;
          subject.value = shown.subject;
          text.value = shown.body;
        } catch (e) {
          toast(e.message, 'error');
        } finally {
          send.disabled = select.disabled = false;
        }
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (send.disabled) return;
        if (!subject.value.trim() || !text.value.trim()) {
          (subject.value.trim() ? text : subject).focus();
          return toast(at('documents.mail.empty'), 'error');
        }
        // Nothing may start a second mail while this one is on its way
        const lock = (/** @type {boolean} */ on) => { busy(on); send.disabled = on; if (select) select.disabled = on; };
        lock(true);
        try {
          const res = await api.post(`/invoices/${d.id}/email`, { subject: subject.value, body: text.value });
          // Not delivered: the dialog stays open, so that the text is not lost
          if (!res.ok) {
            lock(false);
            return toast(at('documents.mail.failed', { error: res.error }), 'error');
          }
          toast(res.message, res.status === 'sent' ? 'success' : 'error');
          close();
          onSent();
        } catch (err) {
          toast(err.message, 'error');
          lock(false);
        }
      };
    },
  });
}

/** Shows the opening status of the invoice mail sent (only if tracking was active when it was sent). */
async function loadMailStatus(el, invoiceId) {
  if (!el) return;
  try {
    const log = (await api.get(`/email/log?entity=invoice&entity_id=${invoiceId}`)).data;
    const tracked = log.filter((l) => l.tracked);
    if (!tracked.length) return;
    const opened = tracked.find((l) => l.opened_at);
    el.innerHTML = opened
      ? detailField(at('common.field.email'), opened.open_count > 1
        ? at('documents.mail.opened_count', { date: date(opened.opened_at), count: opened.open_count })
        : at('documents.mail.opened', { date: date(opened.opened_at) }))
      : detailField(at('common.field.email'), at('documents.mail.not_opened'));
  } catch (_) {
    /* the note is optional */
  }
}

function detailField(label, value) {
  return html`<div class="flex-between" style="padding:5px 0"><span class="muted">${label}</span><strong>${value}</strong></div>`;
}

/* ============================ EDITOR ============================ */

const TAX_MODES = ['standard', 'small_business', 'reverse_charge', 'intra_eu', 'export'];

export async function renderDocumentEditor(container, ctx, kind, id, query) {
  const meta = KIND[kind];
  const [clients, products, existing, snippets] = await Promise.all([
    api.get('/clients').then((r) => r.data),
    api.get('/products').then((r) => r.data),
    id ? api.get(`${meta.base}/${id}`).then((r) => r.data) : Promise.resolve(null),
    loadSnippets(),
  ]);

  if (!existing && !id) {
    const pre = query.client || query.client_id;
    if (pre) query.client_id = pre;
  }

  // The server maintains deposit deduction lines; the editor only displays them and includes them in the preview
  const depositLines = existing ? existing.items.filter((it) => it.deposit_invoice_id) : [];
  const editable = existing ? existing.items.filter((it) => !it.deposit_invoice_id) : [];
  const items = editable.length
    ? editable.map((it) => ({ ...it, unit_price: billedPrice(it) }))
    : [{ description: '', quantity: 1, unit_price: 0, tax_rate: 19, discount: 0 }];

  // The switch of the company; terms already on an invoice stay visible after switching it off
  const withDiscount = kind === 'invoice' && (ctx.company.cash_discount_enabled || existing?.cash_discount_percent) &&
    (existing?.invoice_type || 'invoice') === 'invoice' && !existing?.is_deposit;

  const today = todayIso();
  const draft = existing || {
    number: '',
    [meta.dateField]: today,
    service_from: today,
    due_date: dueDateFor(today, ctx.company.payment_terms_days),
    valid_until: '',
    po_number: '',
    client_id: query.client_id ? Number(query.client_id) : clients[0]?.id || '',
    notes: '',
    terms: ctx.company.invoice_terms,
    footer: ctx.company.invoice_footer,
    cash_discount_percent: ctx.company.cash_discount_percent,
    cash_discount_days: ctx.company.cash_discount_days,
    discount: 0,
    is_amount_discount: 0,
  };

  // Fixed once issued, and as long as deposits are deducted (the server refuses the change)
  const taxModeLocked = !!existing && (existing.status !== 'draft' || depositLines.length > 0);

  const clientOptions = clients
    .map((c) => html`<option value="${c.id}" ${String(c.id) === String(draft.client_id) ? 'selected' : ''}>${c.name}</option>`);

  let productData = products;
  // Price lock: product items carry the price for the client; only someone with the write right for "Verwaltung" may
  // deviate
  const priceLocked = !!ctx.company.lock_prices && !ctx.can('admin', 'write');

  container.innerHTML = html`
    <div class="flex-between">
      <div>
        <a href="#${meta.base}" class="muted">${icon('back')} ${kt(kind, 'plural')}</a>
        <h2 style="margin:8px 0 0">${existing ? kt(kind, 'edit_title', { number: existing.number }) : kt(kind, 'new')}</h2>
      </div>
      <div class="btn-group">
        <a class="btn" href="#${id ? `${meta.base}/${id}` : meta.base}">${at('common.action.cancel')}</a>
        <button class="btn primary" id="save-doc">${at('common.action.save')}</button>
      </div>
    </div>

    <div class="card card-pad mt-16">
      <div class="form-row-3">
        <div class="field"><label>${at('documents.editor.client')}</label><select id="f-client">${clientOptions}</select>
          ${clients.length ? '' : html`<p class="muted mt-8">${at('documents.editor.no_clients')} <button type="button" class="btn sm" id="f-client-new">${icon('plus')} ${at('documents.editor.new_client')}</button></p>`}</div>
        <div class="field"><label>${kt(kind, 'number')}</label><input id="f-number" value="${draft.number}" placeholder="${at('documents.editor.number_auto')}"></div>
        <div class="field"><label>${at('documents.field.po_number')}</label><input id="f-po" value="${draft.po_number}"></div>
      </div>
      <div class="form-row-3">
        <div class="field"><label>${kt(kind, 'date')}</label><input type="date" id="f-date" value="${(draft[meta.dateField] || today).slice(0, 10)}"></div>
        ${kind === 'invoice' ? html`
        <div class="field"><label for="f-service-from">${at('documents.editor.service_from')}</label><input type="date" id="f-service-from" value="${draft.service_from || ''}"></div>
        <div class="field"><label for="f-service-to">${at('documents.editor.service_to')}</label><input type="date" id="f-service-to" value="${draft.service_to && draft.service_to !== draft.service_from ? draft.service_to : ''}"></div>
      </div>
      <div class="form-row-3">` : ''}
        <div class="field"><label>${kind === 'invoice' ? at('documents.field.due_on') : at('documents.field.valid_until')}</label><input type="date" id="f-due" value="${(kind === 'invoice' ? draft.due_date : draft.valid_until) || ''}"></div>
        <div class="field"><label>${at('common.field.status')}</label><select id="f-status">
          ${statusOptions(kind, draft.status)
            .map(([v, l]) => html`<option value="${v}" ${draft.status === v ? 'selected' : ''}>${l}</option>`)}
        </select></div>
        ${kind === 'invoice' ? '' : html`</div>
      <div class="form-row-3">`}
        <div class="field"><label>${at('common.field.currency')}</label><select id="f-currency">
          ${currencyOptions(draft.currency, ctx.company.currency)}
        </select></div>
        ${kind === 'invoice' ? html`</div>
      <div class="form-row-3" id="f-rate-row" hidden>
        <div class="field"><label for="f-rate" id="f-rate-label"></label><input ${numeric(draft.exchange_rate && Number(draft.exchange_rate) !== 1 ? Number(draft.exchange_rate) : '', { decimals: 6, min: 0.000001 })} id="f-rate" aria-describedby="f-rate-hint"></div>
        <div class="field" style="grid-column:span 2"><p class="muted" id="f-rate-hint" role="status" style="margin:0"></p></div>
      </div>
      <div class="form-row-3">` : ''}
        <div class="field"><label for="f-tax-mode">${at('documents.field.tax_mode')}</label><select id="f-tax-mode" aria-describedby="tax-mode-hint" ${taxModeLocked ? 'disabled' : ''}>
          ${existing?.tax_mode ? '' : html`<option value="">${at('documents.editor.tax_mode_auto')}</option>`}
          ${TAX_MODES.filter((m) => m !== 'small_business' || ctx.company.small_business || existing?.tax_mode === m)
            .map((m) => html`<option value="${m}" ${existing?.tax_mode === m ? 'selected' : ''}>${at(`clients.tax_mode.${m}`)}</option>`)}
        </select></div>
        <div class="field" style="${kind === 'invoice' ? 'grid-column:span 2' : ''}"><p class="muted" id="tax-mode-hint" role="status" style="margin:0"></p></div>
      </div>
      ${withDiscount ? html`<div class="form-row-3">
        <div class="field"><label for="f-cd-percent">${at('discount.percent')}</label><input ${numeric(draft.cash_discount_percent ?? '', { min: 0, max: 50 })} id="f-cd-percent" aria-describedby="cd-hint"></div>
        <div class="field"><label for="f-cd-days">${at('discount.days')}</label><input type="number" step="1" min="1" max="365" id="f-cd-days" value="${draft.cash_discount_days ?? ''}" aria-describedby="cd-hint"></div>
        <div class="field"><p class="muted" id="cd-hint" role="status" style="margin:0"></p></div>
      </div>` : ''}
    </div>

    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('documents.detail.items')}</h2><button class="btn sm" id="add-item">${icon('plus')} ${at('documents.editor.add_item')}</button></div>
      <div class="item-head">
        <div>${at('common.field.description')}</div><div>${at('common.field.quantity')}</div><div>${at('documents.editor.col_unit_price')}</div><div>${at('documents.editor.col_vat')}</div><div>${at('documents.editor.col_discount')}</div><div class="right">${at('common.field.amount')}</div><div></div>
      </div>
      <div id="items"></div>
      ${depositLines.length ? html`
      <div class="mt-16">
        <div class="muted" style="font-size:12px;margin-bottom:4px">${at('documents.editor.deposit_lines')}</div>
        ${depositLines
          .map(
            (it) => html`<div class="flex-between" style="padding:3px 0"><span>${it.description} · ${it.tax_rate}%</span><span>${money(it.line_total, draft.currency || ctx.company.currency)}</span></div>`
          )}
      </div>` : ''}
      <datalist id="products-list"></datalist>

      <div class="grid cols-2 mt-16">
        <div>
          <div class="field">${snippetLabel({ id: 'f-notes', label: at('documents.editor.notes'), field: 'notes', snippets })}<textarea id="f-notes" ${kind === 'invoice' ? html`placeholder="${at('documents.editor.notes_ph')}"` : ''}>${draft.notes}</textarea></div>
          <div class="field">${snippetLabel({ id: 'f-terms', label: at('documents.field.terms'), field: 'terms', snippets })}<textarea id="f-terms">${draft.terms}</textarea></div>
          <div class="field">${snippetLabel({ id: 'f-footer', label: at('documents.editor.footer'), field: 'footer', snippets })}<textarea id="f-footer">${draft.footer}</textarea></div>
          ${!snippets.length && ctx.can('admin', 'write') ? html`<p class="muted mb-0">${at('documents.editor.snippets_hint')}</p>` : ''}
        </div>
        <div>
          <div class="totals-box">
            <div class="row"><span>${at('documents.totals.subtotal')}</span><span id="t-subtotal">–</span></div>
            <div class="row">
              <span style="display:flex;gap:8px;align-items:center">${at('documents.totals.discount')}
                <select id="f-disc-type" style="width:auto;padding:3px 6px;font-size:12px">
                  <option value="0" ${!draft.is_amount_discount ? 'selected' : ''}>%</option>
                  <option value="1" ${draft.is_amount_discount ? 'selected' : ''}>${at('common.field.amount')}</option>
                </select>
              </span>
              <input ${numeric(draft.discount || 0)} id="f-discount" style="width:110px;text-align:right">
            </div>
            <div class="row"><span>${at('documents.totals.vat')}</span><span id="t-tax">–</span></div>
            <div class="row total"><span>${at('common.word.total')}</span><span id="t-total">–</span></div>
          </div>
        </div>
      </div>
    </div>
    <div class="right mt-16"><button class="btn primary" id="save-doc-end">${at('common.action.save')}</button></div>`;

  bindSnippets(container, snippets);
  const itemsRoot = $('#items', container);

  function renderDatalist() {
    $('#products-list', container).innerHTML = productData
      .map(
        (p) =>
          html`<option value="${p.name}" data-id="${p.id}" data-price="${p.list_price != null ? p.list_price : p.price}" data-tax="${p.tax_rate}" data-desc="${p.description}"></option>`
      )
      .join('');
  }
  renderDatalist();

  /** Load the product list with the prices for the client (client price → group price → discount). */
  async function loadProducts(cid) {
    productData = (await api.get(`/products${cid ? `?client_id=${cid}` : ''}`)).data;
    renderDatalist();
  }
  const productPrice = (id) => {
    const p = productData.find((x) => String(x.id) === String(id));
    return p ? (p.list_price != null ? p.list_price : p.price) : null;
  };

  // No client yet: create one right here and rebuild the editor with it, instead of running into an empty selection
  const newClientBtn = $('#f-client-new', container);
  if (newClientBtn) {
    newClientBtn.onclick = () =>
      void openClientModal(null, (/** @type {any} */ saved) =>
        renderDocumentEditor(container, ctx, kind, id, { ...(query || {}), client_id: saved && saved.id }));
  }
  // New invoice: due date and date of supply follow the invoice date until someone changes them
  if (kind === 'invoice' && !existing) {
    const dateInput = /** @type {HTMLInputElement} */ ($('#f-date', container));
    const dueInput = /** @type {HTMLInputElement} */ ($('#f-due', container));
    const serviceInput = /** @type {HTMLInputElement} */ ($('#f-service-from', container));
    const serviceEnd = /** @type {HTMLInputElement} */ ($('#f-service-to', container));
    const follow = (/** @type {HTMLInputElement} */ input, /** @type {() => string} */ suggest) => {
      let auto = input.value;
      return () => {
        if (input.value !== auto) return;
        auto = suggest();
        input.value = auto;
      };
    };
    const followDue = follow(dueInput, () => dueDateFor(dateInput.value, ctx.company.payment_terms_days));
    const followService = follow(serviceInput, () => dateInput.value);
    dateInput.addEventListener('change', () => {
      followDue();
      if (!serviceEnd.value) followService();
    });
  }
  $('#f-client', container).onchange = async (e) => {
    await loadProducts(e.target.value);
    if (priceLocked) {
      // locked prices follow the new client
      $$('.item-row', itemsRoot).forEach((row) => {
        const price = row.dataset.productId ? productPrice(row.dataset.productId) : null;
        if (price != null) setNumber(row.querySelector('[data-f=unit_price]'), price);
      });
      refresh();
    }
  };

  // Tax mode: "automatic" asks the server, which decides from client, company and date of supply
  const taxSelect = /** @type {HTMLSelectElement} */ ($('#f-tax-mode', container));
  const UNKNOWN_RATE = 'unknown';
  let autoMode = 'standard';
  const taxMode = () => taxSelect.value || autoMode;
  const taxInput = (/** @type {any} */ row) => /** @type {HTMLInputElement} */ (row.querySelector('[data-f=tax_rate]'));
  /** Without VAT the rates show 0 and are locked; the entered rate comes back with the standard mode. */
  function applyTaxMode() {
    const noVat = taxMode() !== 'standard';
    let guessed = false;
    $$('.item-row', itemsRoot).forEach((row) => {
      const input = taxInput(row);
      if (noVat && !input.readOnly) {
        // The rate from before the document was stored without VAT is unknown
        const unknown = existing && existing.tax_mode && existing.tax_mode !== 'standard' && !numberOf(input) && row.dataset.exemptDescription === undefined;
        row.dataset.rate = unknown || Number.isNaN(numberOf(input)) ? UNKNOWN_RATE : String(numberOf(input) ?? '');
        setNumber(input, 0);
      } else if (!noVat && input.readOnly) {
        // Offer the rate of the product, otherwise the usual one, and say so
        const product = productData.find((p) => String(p.id) === row.dataset.productId);
        const unknown = row.dataset.rate === UNKNOWN_RATE;
        guessed ||= unknown;
        setNumber(input, unknown ? product?.tax_rate ?? 19 : row.dataset.rate || 0);
      }
      input.readOnly = noVat;
    });
    $('#tax-mode-hint', container).textContent =
      (taxSelect.value ? '' : `${at(`clients.tax_mode.${autoMode}`)}. `) + (taxMode() === 'small_business' ? at('documents.editor.small_business_hint') : '') + (guessed ? at('documents.editor.check_rates') : '');
    refresh();
  }
  let taxRequest = 0;
  async function loadAutoMode() {
    if (existing?.tax_mode) return;
    const request = ++taxRequest;
    const cid = /** @type {HTMLSelectElement} */ ($('#f-client', container)).value;
    const value = (/** @type {string} */ s) => /** @type {HTMLInputElement | null} */ ($(s, container))?.value || '';
    const day = value('#f-service-to') || value('#f-service-from') || value('#f-date');
    if (!cid) return;
    if (existing) {
      // Older document without a stored mode: the server takes it from client and company, too
      autoMode = clients.find((c) => String(c.id) === cid)?.tax_mode || ctx.company.default_tax_mode || 'standard';
      applyTaxMode();
      return;
    }
    try {
      const mode = (await api.get(`/clients/${cid}/tax-mode?date=${day}`)).data.tax_mode;
      if (request !== taxRequest || !container.isConnected) return;
      autoMode = mode;
      applyTaxMode();
    } catch (_) {
      /* the server decides on saving and gets the entered rates (readItems) */
    }
  }

  /** @param {{ entered?: boolean }} [options]  entered: the rates typed in, even while they show 0 */
  function readItems({ entered = false } = {}) {
    return $$('.item-row', itemsRoot).map((row) => ({
      product_id: Number(row.dataset.productId) || null,
      description: row.querySelector('[data-f=description]').value,
      quantity: numberOf(row.querySelector('[data-f=quantity]')) || 0,
      unit_price: numberOf(row.querySelector('[data-f=unit_price]')) || 0,
      price_as_given: true,
      tax_rate: (entered && taxInput(row).readOnly ? Number(row.dataset.rate) : numberOf(taxInput(row))) || 0,
      discount: numberOf(row.querySelector('[data-f=discount]')) || 0,
      // Dunning fee: stays without the document discount until the line is renamed
      discount_exempt: row.dataset.exemptDescription !== undefined && row.dataset.exemptDescription === row.querySelector('[data-f=description]').value,
    }));
  }

  /** Totals of the form, with the deposit deductions of a final invoice. */
  const calc = (list) => documentTotals(list.concat(depositLines), numberOf($('#f-discount', container)) || 0, Number($('#f-disc-type', container).value) === 1);

  function showDiscount(/** @type {ReturnType<typeof calc>} */ { total, items }, cur) {
    const hint = $('#cd-hint', container);
    if (!hint) return;
    const value = (/** @type {string} */ s) => /** @type {HTMLInputElement} */ ($(s, container)).value;
    const exempt = items.reduce((s, it) => s + (it.discount_exempt && !it.deposit_invoice_id ? it.line_total * (1 + it.tax_rate / 100) : 0), 0);
    const offer = discountPreview({ percent: numberOf($('#f-cd-percent', container)), days: value('#f-cd-days'), total, exempt, invoiceDate: value('#f-date') });
    hint.textContent = !offer
      ? ''
      : `${at('discount.preview', { until: date(offer.until), payable: money(offer.payable, cur), total: money(total, cur) })}${excludesDiscount(value('#f-terms')) ? ` ${at('discount.contradiction')}` : ''}`;
  }

  function refresh() {
    const cur = /** @type {HTMLSelectElement} */ ($('#f-currency', container)).value;
    const c = calc(readItems());
    $('#t-subtotal', container).textContent = money(c.subtotal, cur);
    $('#t-tax', container).textContent = money(c.tax_total, cur);
    $('#t-total', container).textContent = money(c.total, cur);
    showDiscount(c, cur);
    $$('.item-row', itemsRoot).forEach((row, i) => {
      row.querySelector('.line-total').textContent = money(c.items[i].line_total, cur);
    });
  }

  function addItem(it = {}) {
    const row = document.createElement('div');
    row.className = 'item-row';
    row.innerHTML = String(html`
      <input class="item-desc" list="products-list" data-f="description" aria-label="${at('common.field.description')}" placeholder="${at('documents.editor.item_ph')}" value="${it.description || ''}">
      <label class="item-f"><span>${at('common.field.quantity')}</span><input ${numeric(it.quantity ?? 1, { decimals: 4 })} data-f="quantity"></label>
      <label class="item-f"><span>${at('documents.editor.col_unit_price')}</span><input ${numeric(it.unit_price ?? 0, { decimals: 6 })} data-f="unit_price"></label>
      <label class="item-f"><span>${at('documents.editor.col_vat')}</span><input ${numeric(it.tax_rate ?? 19, { decimals: 3 })} data-f="tax_rate"></label>
      <label class="item-f"><span>${at('documents.editor.col_discount')}</span><input ${numeric(it.discount ?? 0, { decimals: 3 })} data-f="discount"></label>
      <div class="line-total">–</div>
      <button class="btn ghost sm" title="${at('common.action.remove')}">✕</button>`);
    row.dataset.productId = it.product_id ? String(it.product_id) : '';
    if (it.discount_exempt) row.dataset.exemptDescription = it.description;
    itemsRoot.appendChild(row);
    const priceInput = /** @type {HTMLInputElement} */ (row.querySelector('[data-f=unit_price]'));
    const discountInput = /** @type {HTMLInputElement} */ (row.querySelector('[data-f=discount]'));
    const applyLock = () => {
      const locked = priceLocked && !!row.dataset.productId;
      priceInput.readOnly = locked;
      discountInput.readOnly = locked;
      priceInput.title = locked ? at('documents.editor.price_locked') : '';
      if (locked) setNumber(discountInput, 0);
    };
    applyLock();
    applyTaxMode();
    row.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', refresh));
    row.querySelector('button').onclick = () => {
      if ($$('.item-row', itemsRoot).length > 1) row.remove();
      else toast(at('documents.editor.min_items'), 'error');
      refresh();
    };
    const descInput = /** @type {any} */ (row.querySelector('[data-f=description]'));
    descInput.addEventListener('change', () => {
      const opt = Array.from($('#products-list', container).options).find((o) => o.value === descInput.value);
      if (opt) {
        row.dataset.productId = opt.dataset.id || '';
        setNumber(priceInput, opt.dataset.price);
        if (taxInput(row).readOnly) row.dataset.rate = opt.dataset.tax;
        else setNumber(taxInput(row), opt.dataset.tax);
        if (!descInput.value.includes(' – ') && opt.dataset.desc) {
          descInput.value = `${opt.value} – ${opt.dataset.desc}`;
        }
      } else if (row.dataset.productId) {
        // Release the link when the text no longer matches the product (free item)
        const linked = productData.find((x) => String(x.id) === row.dataset.productId);
        if (!linked || !descInput.value.startsWith(linked.name)) row.dataset.productId = '';
      }
      applyLock();
      refresh();
    });
  }

  items.forEach(addItem);
  taxSelect.onchange = applyTaxMode;
  ['#f-client', '#f-date', '#f-service-from', '#f-service-to'].forEach((s) => $(s, container)?.addEventListener('change', () => { autoModeLoaded = loadAutoMode(); }));
  let autoModeLoaded = loadAutoMode();
  // Client prices already when opening (until now only after a change of client); existing items stay unchanged
  if (draft.client_id) loadProducts(draft.client_id).catch(() => {});
  ['#f-discount', '#f-disc-type', '#f-currency', ...(withDiscount ? ['#f-cd-percent', '#f-cd-days', '#f-date', '#f-terms'] : [])].forEach((s) => {
    $(s, container).addEventListener('input', refresh);
    $(s, container).addEventListener('change', refresh);
  });
  if (kind === 'invoice') {
    const own = ctx.company.currency;
    const currency = /** @type {HTMLSelectElement} */ ($('#f-currency', container));
    const rate = /** @type {HTMLInputElement} */ ($('#f-rate', container));
    const showRate = async (changed) => {
      const from = currency.value;
      const foreign = isForeign(own, from);
      /** @type {HTMLElement} */ ($('#f-rate-row', container)).hidden = !foreign;
      if (changed) setNumber(rate, ''); // belonged to the other currency
      if (!foreign) return;
      const hint = $('#f-rate-hint', container);
      $('#f-rate-label', container).textContent = at('currency.rate_label', { from, to: own });
      hint.textContent = `${at('currency.rate_hint', { to: own })} ${at('currency.rate_vat')}`;
      const stored = rate.value ? null : await storedRate(from);
      if (!stored || currency.value !== from || rate.value) return;
      setNumber(rate, stored.rate);
      hint.textContent = `${at('currency.rate_stored', { date: date(stored.rate_date) })} ${hint.textContent}`;
    };
    currency.addEventListener('change', () => showRate(true));
    showRate(false);
  }
  $('#add-item', container).onclick = () => { addItem(); refresh(); };
  refresh();

  // At the end of the form too: on a phone the button at the top is several screens away
  $('#save-doc-end', container).onclick = () => $('#save-doc', container).click();
  $('#save-doc', container).onclick = async () => {
    // A date changed just before the click: first the tax mode for it, the check below needs it
    await autoModeLoaded;
    if (!checkNumbers(container)) return;
    const payload = {
      client_id: Number($('#f-client', container).value),
      number: $('#f-number', container).value.trim(),
      po_number: $('#f-po', container).value,
      [meta.dateField]: $('#f-date', container).value,
      [kind === 'invoice' ? 'due_date' : 'valid_until']: $('#f-due', container).value,
      ...(kind === 'invoice' ? { service_from: $('#f-service-from', container).value, service_to: $('#f-service-to', container).value } : {}),
      ...(withDiscount ? { cash_discount_percent: fieldValue($('#f-cd-percent', container)), cash_discount_days: $('#f-cd-days', container).value } : {}),
      status: $('#f-status', container).value,
      notes: $('#f-notes', container).value,
      terms: $('#f-terms', container).value,
      footer: $('#f-footer', container).value,
      discount: numberOf($('#f-discount', container)) || 0,
      is_amount_discount: Number($('#f-disc-type', container).value) === 1,
      currency: $('#f-currency', container).value,
      // 1 = missing: an emptied field must not keep the previous rate
      ...(kind === 'invoice' && isForeign(ctx.company.currency, $('#f-currency', container).value)
        ? { exchange_rate: numberOf($('#f-rate', container)) || 1 } : {}),
      ...(taxSelect.value && !taxModeLocked ? { tax_mode: taxSelect.value } : {}),
      // "Automatic": the server decides on the mode, with VAT it needs the entered rates
      items: readItems({ entered: !taxSelect.value }),
    };
    if (!payload.client_id) return toast(at('documents.editor.pick_client'), 'error');
    if (!payload.items.some((it) => String(it.description || '').trim())) {
      toast(at('documents.editor.describe_item'), 'error');
      /** @type {HTMLElement | null} */ (itemsRoot.querySelector('[data-f=description]'))?.focus();
      return;
    }
    // Saved as "Offen", the invoice is issued: on this way too, say beforehand what is missing
    if (kind === 'invoice' && payload.status === 'sent' && (!existing || (existing.status === 'draft' && existing.invoice_type === 'invoice'))) {
      const client = clients.find((c) => c.id === payload.client_id);
      const sums = calc(readItems());
      const draftNow = { due_date: $('#f-due', container).value, invoice_date: payload[meta.dateField], service_from: payload.service_from || payload.service_to, service_to: payload.service_to, is_deposit: existing?.is_deposit, tax_mode: taxMode(), tax_total: sums.tax_total, total: sums.total, currency: payload.currency, items: sums.items, notes: payload.notes, terms: payload.terms, footer: payload.footer, client };
      const gaps = [...missingInvoiceDetails(draftNow, ctx.company), ...missingPaymentDetails(draftNow, ctx.company)];
      const list = gaps.map((m) => at(`documents.incomplete.${m}`)).join('; ');
      if (gaps.length && !(await confirmDialog(html`${at('documents.incomplete.intro')} <strong>${list}</strong>`, { danger: false, okLabel: at('documents.incomplete.issue_anyway'), title: at('documents.incomplete.title') }))) return;
    }
    try {
      // The server changes the status of existing documents only via the status action: first content, then status
      const res = existing
        ? await api.put(`${meta.base}/${id}`, { ...payload, status: existing.status })
        : await api.post(meta.base, payload);
      if (existing && payload.status !== existing.status) await api.post(`${meta.base}/${id}/status`, { status: payload.status });
      toast(at('common.state.saved'), 'success');
      location.hash = `#${meta.base}/${res.data.id}`;
    } catch (e) {
      toast(e.message, 'error');
    }
  };
}

/* ============================ PAYMENT DIALOG ============================ */

export function openPaymentModal(ctx, preset = {}, onSaved) {
  const cur = preset.currency || ctx.company.currency;
  const withDiscount = !!ctx.company.cash_discount_enabled && !!preset.invoice && (preset.invoice.invoice_type || 'invoice') === 'invoice' && !preset.invoice.is_deposit;
  const methods = Object.entries(METHOD_LABEL).map(([v, l]) => html`<option value="${v}">${l}</option>`);
  openModal({
    title: at('documents.pay.title'),
    bodyHtml: html`
      <form id="pay-form">
        <div class="form-row">
          <div class="field"><label>${at('documents.pay.amount')}</label><input ${numeric(preset.balance ?? '')} name="amount" required></div>
          <div class="field"><label>${at('common.field.date')}</label><input type="date" name="payment_date" value="${todayIso()}"></div>
        </div>
        <div class="form-row">
          <div class="field"><label>${at('documents.pay.method')}</label><select name="method">${methods}</select></div>
          <div class="field"><label>${at('documents.pay.reference')}</label><input name="transaction_reference" placeholder="${at('documents.pay.reference_ph')}"></div>
        </div>
        ${withDiscount ? discountField() : ''}
        <div class="field"><label>${at('documents.pay.notes')}</label><textarea name="notes"></textarea></div>
        <p class="muted mb-0">${preset.invoice_id ? at('documents.pay.hint_invoice') : at('documents.pay.hint_client')}</p>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('documents.pay.submit')}</button>`,
    onMount({ el, close, body }) {
      if (withDiscount) bindDiscount(body, cur)(preset.invoice);
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const form = body.querySelector('form');
        if (!checkForm(form)) return;
        const data = formToObject(form);
        data.amount = Number(data.amount);
        data.client_id = preset.client_id;
        if (preset.invoice_id) data.invoice_id = preset.invoice_id;
        try {
          await api.post('/payments', data);
          toast(at('documents.pay.toast', { amount: money(data.amount, cur) }), 'success');
          close();
          if (onSaved) onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

function statusOptions(kind, current) {
  // Issued invoices cannot go back to draft (GoBD), so it is not offered then
  const base =
    kind === 'invoice'
      ? [...(!current || current === 'draft' ? [['draft', at('common.status.draft')]] : []), ['sent', at('common.status.sent')], ['cancelled', at('common.status.cancelled')]]
      : [['draft', at('common.status.draft')], ['sent', at('common.status.sent')], ['approved', at('common.status.approved')], ['expired', at('common.status.expired')]];
  if (current && !base.some(([v]) => v === current)) {
    base.push([current, at('documents.editor.status_current', { status: STATUS_LABEL[current] || current })]);
  }
  return base;
}

/**
 * Notes on the downloaded XRechnung as a box that can be closed (not an error, for information only).
 * @param {HTMLElement | null} el
 * @param {{ message: string }[]} issues
 */
function showXrNotes(el, issues) {
  if (!el) return;
  if (!issues.length) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = String(html`<div class="xr-notes" role="status">
    <div class="flex-between"><strong>${at('documents.xr.notes_title')}</strong>
      <button class="btn sm" type="button" data-dismiss aria-label="${at('common.action.close')}">&times;</button></div>
    <ul>${issues.map((i) => html`<li>${i.message}</li>`)}</ul></div>`);
  const dismiss = el.querySelector('[data-dismiss]');
  if (dismiss) /** @type {HTMLElement} */ (dismiss).onclick = () => { el.innerHTML = ''; };
}
