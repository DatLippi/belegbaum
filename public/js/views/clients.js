import { withoutRateText } from '../currency.js';
import { api } from '../api.js';
import { $, $$, money, unitPrice, date, statusBadge, legacyBadge, toast, openModal, confirmDialog, formToObject, emptyState, debounce, qs, html, icon } from '../ui.js';
import { checkForm, checkNumbers, fieldValue, numeric } from '../numberInput.js';
import { loadCustomFields, customFieldsHtml, collectCustomFields, mountAttachments } from '../widgets.js';
import { at } from '../i18n/admin.js';
import { demoButton } from '../onboard.js';
import '../i18n/locales/clients.js';

const CLIENT_FORM = (c = {}, groups = []) => html`
  <form id="client-form">
    <div class="form-row">
      <div class="field"><label>${at('clients.form.name')}</label><input name="name" value="${c.name}" required></div>
      <div class="field"><label>${at('clients.form.contact')}</label><input name="contact_name" value="${c.contact_name}"></div>
    </div>
    <div class="form-row">
      <div class="field"><label>${at('common.field.email')}</label><input type="email" name="email" value="${c.email}"></div>
      <div class="field"><label>${at('common.field.phone')}</label><input name="phone" value="${c.phone}"></div>
    </div>
    <div class="field"><label>${at('clients.form.street')}</label><input name="address1" value="${c.address1}"></div>
    <div class="form-row">
      <div class="field"><label>${at('clients.form.postal_code')}</label><input name="postal_code" value="${c.postal_code}"></div>
      <div class="field"><label>${at('common.field.city')}</label><input name="city" value="${c.city}"></div>
    </div>
    <div class="form-row-3">
      <div class="field"><label>${at('clients.form.country')}</label><input name="country" value="${c.country || 'Deutschland'}"></div>
      <div class="field"><label>${at('clients.form.vat_id')}</label><input name="vat_number" value="${c.vat_number}"></div>
      <div class="field"><label>${at('clients.form.tax_mode')}</label><select name="tax_mode">
        ${[['standard', at('clients.tax_mode.standard')], ['reverse_charge', at('clients.tax_mode.reverse_charge')], ['intra_eu', at('clients.tax_mode.intra_eu')], ['export', at('clients.tax_mode.export')]]
          .map(([v, l]) => html`<option value="${v}" ${(c.tax_mode || 'standard') === v ? 'selected' : ''}>${l}</option>`)}
      </select></div>
    </div>
    <div class="form-row">
      <div class="field"><label>${at('clients.form.website')}</label><input name="website" value="${c.website}"></div>
      <div class="field"><label>${at('clients.form.group')}</label><select name="group_id"><option value="">${at('clients.form.group_none')}</option>${groups
        .map((g) => html`<option value="${g.id}" ${Number(c.group_id) === g.id ? 'selected' : ''}>${g.name}${Number(g.discount) ? ` (−${g.discount} %)` : ''}</option>`)}</select></div>
    </div>
    <div class="field"><label>${at('clients.form.buyer_ref')}</label><input name="buyer_reference" value="${c.buyer_reference || ''}" placeholder="${at('clients.form.buyer_ref_ph')}"></div>
    <div class="field"><label>${at('common.field.notes')}</label><textarea name="notes">${c.notes}</textarea></div>
    <div id="cf-slot"></div>
  </form>`;

/**
 * Client form (new or edit); also from the document editor if there is no client yet.
 * @param {any} client `null` for a new one
 * @param {(saved: any) => void} onSaved
 * @param {{ note?: string }} [options] `note`: why the form is open, above the fields
 */
export async function openClientModal(client, onSaved, { note = '' } = {}) {
  const isEdit = !!client;
  const [cf, groups] = await Promise.all([loadCustomFields('client'), api.get('/client-groups').then((r) => r.data)]);
  const m = openModal({
    title: isEdit ? at('clients.modal.edit') : at('clients.modal.new'),
    wide: true,
    bodyHtml: html`${note ? html`<p class="need-note" role="status">${note}</p>` : ''}${CLIENT_FORM(client || {}, groups)}`,
    footerHtml: html`
      <button class="btn" data-cancel>${at('common.action.cancel')}</button>
      <button class="btn primary" data-save>${isEdit ? at('common.action.save') : at('clients.action.create')}</button>`,
    onMount({ el, close, body }) {
      $('#cf-slot', body).innerHTML = customFieldsHtml(cf, (client && client.custom) || {});
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const form = body.querySelector('form');
        if (!checkForm(form)) return;
        const data = formToObject(form);
        data.custom = collectCustomFields(body);
        try {
          const res = isEdit ? await api.put(`/clients/${client.id}`, data) : await api.post('/clients', data);
          toast(isEdit ? at('clients.toast.updated') : at('clients.toast.created'), 'success');
          if (!data.address1.trim() || !data.postal_code.trim() || !data.city.trim()) toast(at('clients.toast.no_address'), 'info');
          close();
          onSaved(res.data);
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
  return m;
}

/** Manage client groups: create, change the discount, maintain group prices, delete. */
async function openGroupsModal(onChanged) {
  const currency = window.__belegbaum.company?.currency || 'EUR';
  const [groups, products] = await Promise.all([api.get('/client-groups').then((r) => r.data), api.get('/products?limit=500').then((r) => r.data)]);
  openModal({
    title: at('clients.groups.title'),
    wide: true,
    bodyHtml: html`
      <table><thead><tr><th>${at('common.field.name')}</th><th class="num">${at('clients.groups.discount')}</th><th class="num">${at('clients.groups.clients')}</th><th></th></tr></thead>
      <tbody>${groups.length ? groups
        .map(
          (g) => html`<tr data-g="${g.id}"><td><input data-f="name" value="${g.name}"></td>
            <td class="num"><input data-f="discount" ${numeric(g.discount, { min: 0, max: 100 })} style="width:90px"></td>
            <td class="num">${g.client_count}</td>
            <td class="right"><button class="btn ghost sm" data-save-g="${g.id}">${icon('check', at('common.action.save'))}</button>
              <button class="btn ghost sm" data-prices-g="${g.id}" title="${at('clients.prices.title')}">${at('clients.prices.title')}</button>
              <button class="btn ghost sm" data-del-g="${g.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`
        ) : html`<tr><td colspan="4" class="muted">${at('clients.groups.empty')}</td></tr>`}</tbody></table>
      <form id="new-group" class="form-row mt-16">
        <div class="field"><label>${at('clients.groups.new')}</label><input name="name" placeholder="${at('clients.groups.new_ph')}" required></div>
        <div class="field"><label>${at('clients.groups.discount')}</label><input name="discount" ${numeric(0, { min: 0, max: 100 })}></div>
        <div class="field" style="align-self:end"><button class="btn primary" type="submit">${at('clients.action.create')}</button></div>
      </form>
      <div id="group-prices"></div>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.close')}</button>`,
    onMount({ el, body, close }) {
      const reload = () => {
        close();
        onChanged();
        void openGroupsModal(onChanged);
      };
      el.querySelector('[data-cancel]').onclick = () => {
        close();
        onChanged();
      };
      $('#new-group', body).onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api.post('/client-groups', formToObject(e.target));
          reload();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      $$('[data-save-g]', body).forEach((b) => {
        b.onclick = async () => {
          const row = body.querySelector(`tr[data-g="${b.dataset.saveG}"]`);
          if (!checkNumbers(row)) return;
          try {
            await api.put(`/client-groups/${b.dataset.saveG}`, { name: row.querySelector('[data-f=name]').value, discount: fieldValue(row.querySelector('[data-f=discount]')) });
            toast(at('clients.groups.toast_saved'), 'success');
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      });
      $$('[data-del-g]', body).forEach((b) => {
        b.onclick = async () => {
          if (!(await confirmDialog(at('clients.groups.confirm_delete')))) return;
          await api.del(`/client-groups/${b.dataset.delG}`);
          reload();
        };
      });
      $$('[data-prices-g]', body).forEach((b) => {
        b.onclick = async () => {
          const gid = b.dataset.pricesG;
          const drawPrices = async () => {
            const prices = (await api.get(`/client-groups/${gid}/prices`)).data;
            const slot = $('#group-prices', body);
            slot.innerHTML = html`<h3 class="mt-16">${at('clients.prices.title')}</h3>
              <table><thead><tr><th>${at('clients.prices.product')}</th><th class="num">${at('clients.prices.list_price')}</th><th class="num">${at('clients.prices.group_price')}</th><th></th></tr></thead>
              <tbody>${prices.length ? prices.map((p) => html`<tr><td>${p.name}</td><td class="num">${unitPrice(p.standard_price, currency)}</td><td class="num">${unitPrice(p.price, currency)}</td><td class="right"><button class="btn ghost sm" data-del-p="${p.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`) : html`<tr><td colspan="4" class="muted">${at('clients.prices.empty')}</td></tr>`}</tbody></table>
              <form id="new-price" class="form-row mt-16">
                <div class="field"><label>${at('clients.prices.product')}</label><select name="product_id" required>${products.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></div>
                <div class="field"><label>${at('clients.prices.group_price')}</label><input name="price" ${numeric('', { decimals: 6 })} required></div>
                <div class="field" style="align-self:end"><button class="btn primary" type="submit">${at('clients.prices.set')}</button></div>
              </form>`;
            $('#new-price', slot).onsubmit = async (e) => {
              e.preventDefault();
              await api.post(`/client-groups/${gid}/prices`, formToObject(e.target));
              drawPrices();
            };
            $$('[data-del-p]', slot).forEach((d) => {
              d.onclick = async () => {
                await api.del(`/client-groups/${gid}/prices/${d.dataset.delP}`);
                drawPrices();
              };
            });
          };
          await drawPrices();
        };
      });
    },
  });
}

export async function renderClients(container, ctx) {
  let query = { q: '', archived: '0', group_id: '' };

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [res, groups] = await Promise.all([api.get(`/clients${qs(query)}`), api.get('/client-groups').then((r) => r.data)]);
    const rows = res.data;
    container.innerHTML = html`
      <div class="toolbar">
        <input class="search" id="client-search" placeholder="${at('clients.list.search_ph')}" value="${query.q}">
        <div class="pill-tabs">
          <button data-arch="0" class="${query.archived === '0' ? 'active' : ''}">${at('clients.list.active')}</button>
          <button data-arch="1" class="${query.archived === '1' ? 'active' : ''}">${at('clients.list.archived')}</button>
        </div>
        <select id="group-filter" style="max-width:200px"><option value="">${at('clients.list.all_groups')}</option><option value="none" ${query.group_id === 'none' ? 'selected' : ''}>${at('clients.list.no_group')}</option>${groups
          .map((g) => html`<option value="${g.id}" ${String(g.id) === query.group_id ? 'selected' : ''}>${g.name}</option>`)}</select>
        <button class="btn" id="manage-groups">${at('clients.list.groups')}</button>
        <div style="flex:1"></div>
        <button class="btn primary" id="new-client">${icon('plus')} ${at('clients.modal.new')}</button>
      </div>
      <div class="card">
        <div class="table-wrap">
          <table class="stack">
            <thead><tr><th>${at('common.field.name')}</th><th>${at('clients.list.col_contact')}</th><th>${at('common.field.city')}</th><th class="num">${at('clients.list.col_invoices')}</th><th class="num">${at('clients.list.col_open')}</th><th></th></tr></thead>
            <tbody>
              ${rows.length ? rows.map(clientRow) : html`<tr><td colspan="6">${emptyState(at('clients.list.empty'), {
            illustration: 'client',
            valueProp: at('common.empty.value.clients'),
            actionHtml: html`<button class="btn primary" id="new-client-empty">${icon('plus')} ${at('clients.modal.new')}</button>`,
            secondaryAction: demoButton('client'),
          })}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>`;

    const doSearch = debounce(async (v) => {
      query.q = v;
      await draw();
      $('#client-search', container).focus();
    }, 350);
    $('#client-search', container).oninput = (e) => doSearch(e.target.value);

    $$('[data-arch]', container).forEach((b) => {
      b.onclick = () => {
        query.archived = b.dataset.arch;
        draw();
      };
    });

    $('#group-filter', container).onchange = (e) => {
      query.group_id = e.target.value;
      draw();
    };
    $('#manage-groups', container).onclick = () => void openGroupsModal(() => draw());

    $('#new-client', container).onclick = () => void openClientModal(null, () => draw());

    $$('[data-edit]', container).forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        const c = rows.find((r) => r.id === Number(b.dataset.edit));
        void openClientModal(c, () => draw());
      };
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        const c = rows.find((r) => r.id === Number(b.dataset.del));
        if (await confirmDialog(at('clients.confirm.delete', { name: c.name }))) {
          try {
            await api.del(`/clients/${c.id}`);
            toast(at('clients.toast.deleted'), 'success');
            draw();
          } catch (err) {
            toast(err.message, 'error');
          }
        }
      };
    });
  };

  await draw();
}

function clientRow(c) {
  return html`<tr class="row-link" data-href="#/clients/${c.id}">
    <td><strong>${c.name}</strong>${c.archived ? html` <span class="badge neutral">${at('clients.list.archived_badge')}</span>` : ''}</td>
    <td>${c.contact_name || '–'}<br><span class="muted">${c.email || ''}</span></td>
    <td>${c.city || '–'}</td>
    <td class="num">${c.invoice_count || 0}</td>
    <td class="num">${money(c.open_balance, ctxCurrency())}${c.open_without_rate ? html`<br><span class="muted">${at('currency.without_rate_count', { count: c.open_without_rate })}</span>` : ''}</td>
    <td class="right">
      <button class="btn ghost sm" data-edit="${c.id}" title="${at('common.action.edit')}">${icon('edit', at('common.action.edit'))}</button>
      <button class="btn ghost sm" data-del="${c.id}" title="${at('common.action.delete')}">${icon('trash', at('common.action.delete'))}</button>
    </td>
  </tr>`;
}

function ctxCurrency() {
  return (window.__belegbaum && window.__belegbaum.currency) || 'EUR';
}

export async function renderClientDetail(container, ctx, id) {
  container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
  const c = (await api.get(`/clients/${id}`)).data;
  const cur = ctx.company.currency;

  // The server delivers documents and totals only with a read right for the respective module
  const showInvoices = Array.isArray(c.invoices);
  // Credit notes are stored with positive amounts and count negative, as in the totals above the list
  const signed = (doc, amount) => (doc.invoice_type === 'credit' ? 0 - amount : amount);
  const showPayments = Array.isArray(c.payments);
  const invRows = !showInvoices
    ? ''
    : c.invoices.length
    ? c.invoices
        .map(
          (i) => html`<tr class="row-link" data-href="#/invoices/${i.id}">
        <td><strong>${i.number}</strong>${legacyBadge(i)}</td><td>${date(i.invoice_date)}</td><td>${statusBadge(i.status)}</td>
        <td class="num">${money(signed(i, i.total), i.currency || cur)}</td><td class="num">${money(signed(i, i.balance), i.currency || cur)}</td></tr>`
        )
    : html`<tr><td colspan="5" class="muted">${at('clients.detail.no_invoices')}</td></tr>`;

  const payRows = !showPayments
    ? ''
    : c.payments.length
    ? c.payments
        .map(
          (p) => html`<tr><td>${p.number}</td><td>${date(p.payment_date)}</td><td class="num">${money(p.amount, p.currency || cur)}</td></tr>`
        )
    : html`<tr><td colspan="3" class="muted">${at('clients.detail.no_payments')}</td></tr>`;
  const addressLines = [c.address1, c.address2, [c.postal_code, c.city].filter(Boolean).join(' '), c.country].filter(Boolean);

  container.innerHTML = html`
    <div class="flex-between">
      <div>
        <a href="#/clients" class="muted">${icon('back')} ${at('clients.detail.back')}</a>
        <h2 style="margin:8px 0 2px">${c.name}</h2>
        <div class="muted">${c.contact_name || ''} ${c.email ? '· ' + c.email : ''}</div>
      </div>
      <div class="btn-group">
        ${showInvoices && showPayments ? html`<button class="btn" id="stmt">${at('clients.detail.statement')}</button>` : ''}
        <button class="btn" id="portal-btn">${at('clients.detail.portal')}</button>
        <button class="btn" id="edit-client">${icon('edit')} ${at('common.action.edit')}</button>
        ${ctx.can('invoices', 'write') ? html`<a class="btn primary" href="#/invoices/new?client=${c.id}">${icon('plus')} ${at('clients.detail.add_invoice')}</a>` : ''}
      </div>
    </div>

    ${showInvoices ? html`<div class="grid cols-3 mt-16">
      <div class="card kpi accent"><div class="label">${at('clients.detail.kpi_invoiced')}</div><div class="value">${money(c.total_invoiced, cur)}</div>${withoutRateText(c.without_rate, 'total')}</div>
      <div class="card kpi success"><div class="label">${at('clients.detail.kpi_paid')}</div><div class="value">${money(c.total_paid, cur)}</div>${withoutRateText(c.without_rate, 'paid')}</div>
      <div class="card kpi warning"><div class="label">${at('clients.detail.kpi_open')}</div><div class="value">${money(c.open_balance, cur)}</div>${withoutRateText(c.without_rate, 'open')}</div>
    </div>` : ''}

    <div class="grid cols-2 mt-16">
      ${showInvoices ? html`<div class="card card-pad">
        <div class="section-title"><h2>${at('clients.detail.invoices')}</h2></div>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('clients.detail.col_number')}</th><th>${at('common.field.date')}</th><th>${at('common.field.status')}</th><th class="num">${at('clients.detail.col_total')}</th><th class="num">${at('clients.list.col_open')}</th></tr></thead>
        <tbody>${invRows}</tbody></table></div>
      </div>` : ''}
      <div class="card card-pad">
        ${showPayments ? html`<div class="section-title"><h2>${at('clients.detail.payments')}</h2></div>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('clients.detail.col_number')}</th><th>${at('common.field.date')}</th><th class="num">${at('common.field.amount')}</th></tr></thead>
        <tbody>${payRows}</tbody></table></div>` : ''}
        <div class="section-title ${showPayments ? 'mt-24' : ''}"><h2>${at('common.field.address')}</h2></div>
        <p class="muted">
          ${addressLines.length ? addressLines.map((line, i) => html`${i ? html`<br>` : ''}${line}`) : '–'}
          ${c.vat_number ? html`<br>${at('clients.detail.vat_line', { vat: c.vat_number })}` : ''}
        </p>
      </div>
    </div>`;

  $('#edit-client', container).onclick = () => void openClientModal(c, () => renderClientDetail(container, ctx, id));
  const stmt = $('#stmt', container);
  if (stmt) stmt.onclick = () => import('../api.js').then(({ downloadPdf }) => downloadPdf(`/clients/${id}/statement.pdf`, `kontoauszug-${c.name}.pdf`)).catch((e) => toast(e.message, 'error'));
  $('#portal-btn', container).onclick = () =>
    openModal({
      title: at('clients.detail.portal'),
      bodyHtml: html`<p class="muted">${at('clients.portal.intro')}</p>
        <div class="field"><label class="inline"><input type="checkbox" id="portal-enabled" style="width:auto" ${c.portal_enabled ? 'checked' : ''}> ${at('clients.portal.enabled')}</label></div>
        <div class="field"><label>${c.portal_password_set ? at('clients.portal.password_keep') : at('clients.portal.password')}</label><input type="password" id="portal-pass" minlength="8" autocomplete="new-password"></div>
        <p class="muted">${at('clients.portal.login_address')} <code>#/portal</code> · ${at('clients.portal.email')} ${c.email || at('clients.portal.no_email')}</p>
        <hr style="border:0;border-top:1px solid var(--border);margin:12px 0">
        <div class="flex-between"><div><strong>${at('clients.portal.invite_title')}</strong><div class="muted" style="font-size:12px">${at('clients.portal.invite_hint')}</div></div>
          <button class="btn" id="portal-invite" type="button" ${c.email ? '' : html`disabled title="${at('clients.portal.invite_no_email')}"`}>${at('clients.portal.invite_send')}</button></div>
        <div id="portal-invite-result" class="mt-16" hidden></div>
        ${c.portal_totp_enabled ? html`<hr style="border:0;border-top:1px solid var(--border);margin:12px 0">
        <div class="flex-between"><div><strong>${at('clients.portal.twofa_title')}</strong><div class="muted" style="font-size:12px">${at('clients.portal.twofa_hint')}</div></div>
          <button class="btn" id="portal-2fa-reset" type="button">${at('clients.portal.twofa_reset')}</button></div>` : ''}`,
      footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('common.action.save')}</button>`,
      onMount({ el, close }) {
        el.querySelector('[data-cancel]').onclick = close;
        const reset = el.querySelector('#portal-2fa-reset');
        if (reset) {
          reset.onclick = async () => {
            close();
            if (!(await confirmDialog(at('clients.portal.twofa_confirm', { name: c.name }), { okLabel: at('common.action.reset') }))) return;
            try {
              await api.post(`/clients/${id}/portal-2fa-reset`);
              toast(at('clients.portal.toast_twofa_reset'), 'success');
              renderClientDetail(container, ctx, id);
            } catch (e) {
              toast(e.message, 'error');
            }
          };
        }
        el.querySelector('#portal-invite').onclick = async () => {
          const out = el.querySelector('#portal-invite-result');
          const box = (bg, fg, text) => {
            out.hidden = false;
            out.innerHTML = html`<div class="card card-pad" style="box-shadow:none;background:${bg};color:${fg}">${text}</div>`;
          };
          try {
            const r = await api.post(`/clients/${id}/portal-invite`);
            if (r.mail_status === 'sent' || r.mail_status === 'partial') {
              box('var(--success-soft)', 'var(--success)', at('clients.portal.invite_sent', { email: c.email, n: r.expires_in_days }));
              toast(at('clients.portal.toast_invited'), 'success');
            } else if (r.mail_status === 'simulated') {
              box('var(--warning-soft)', 'var(--warning)', at('clients.portal.invite_simulated'));
            } else {
              box('var(--danger-soft)', 'var(--danger)', at('clients.portal.invite_failed', { error: r.mail_error || at('clients.portal.unknown_error') }));
            }
            el.querySelector('#portal-enabled').checked = true;
          } catch (e) {
            toast(e.message, 'error');
          }
        };
        el.querySelector('[data-save]').onclick = async () => {
          try {
            await api.post(`/clients/${id}/portal`, {
              enabled: el.querySelector('#portal-enabled').checked,
              password: el.querySelector('#portal-pass').value || undefined,
            });
            toast(at('clients.portal.toast_saved'), 'success');
            close();
            renderClientDetail(container, ctx, id);
          } catch (e) {
            toast(e.message, 'error');
          }
        };
      },
    });

  // Attachments + custom fields
  container.insertAdjacentHTML(
    'beforeend',
    html`<div class="card card-pad mt-16"><div class="section-title"><h2>${at('clients.detail.attachments')}</h2></div><div id="client-attachments"></div></div>
      <div class="card card-pad mt-16"><div class="section-title"><h2>${at('clients.detail.custom_fields')}</h2></div><div id="client-custom"></div></div>`
  );
  await mountAttachments($('#client-attachments', container), 'client', id);
  const cf = await loadCustomFields('client');
  $('#client-custom', container).innerHTML = cf.length
    ? cf.map((f) => html`<div class="flex-between" style="padding:5px 0"><span class="muted">${f.label || f.name}</span><strong>${(c.custom && c.custom[f.name]) || '–'}</strong></div>`).join('')
    : html`<p class="muted">${at('clients.detail.no_custom_fields')}</p>`;
}
