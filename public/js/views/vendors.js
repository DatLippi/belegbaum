import { api } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, emptyState, html, todayIso, icon } from '../ui.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/vendors.js';

const PO_STATUS = { draft: 'vendors.po.status.draft', sent: 'vendors.po.status.sent', invoiced: 'vendors.po.status.invoiced' };
/** Bezeichnung des Bestellstatus (unbekannte Werte bleiben unverändert). */
const poStatus = (s) => (PO_STATUS[s] ? at(PO_STATUS[s]) : s);

export async function renderVendors(container, ctx) {
  const cur = ctx.company.currency;
  let tab = 'vendors';

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [vendors, pos] = await Promise.all([
      api.get('/vendors').then((r) => r.data),
      api.get('/vendors/purchase-orders').then((r) => r.data),
    ]);

    container.innerHTML = html`
      <div class="toolbar">
        <div class="pill-tabs">
          <button data-tab="vendors" class="${tab === 'vendors' ? 'active' : ''}">${at('vendors.tab.vendors')}</button>
          <button data-tab="pos" class="${tab === 'pos' ? 'active' : ''}">${at('vendors.tab.pos')}</button>
        </div>
        <div style="flex:1"></div>
        ${tab === 'vendors' ? html`<button class="btn primary" id="new-vendor">${icon('plus')} ${at('vendors.list.new_vendor')}</button>` : html`<button class="btn primary" id="new-po">${icon('plus')} ${at('vendors.list.new_po')}</button>`}
      </div>
      <div id="vendor-body"></div>`;

    const body = $('#vendor-body', container);
    if (tab === 'vendors') {
      body.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('common.field.name')}</th><th>${at('vendors.list.col.contact')}</th><th>${at('common.field.city')}</th><th>${at('vendors.field.vat_id')}</th><th>IBAN</th><th></th></tr></thead>
        <tbody>${vendors.length ? vendors.map((v) => html`<tr>
          <td><strong>${v.name}</strong></td>
          <td>${v.contact_name || '–'}<br><span class="muted">${v.email || ''}</span></td>
          <td>${v.city || '–'}</td><td>${v.vat_number || '–'}</td><td class="muted">${v.iban || '–'}</td>
          <td class="right"><button class="btn ghost sm" data-edit="${v.id}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-del="${v.id}">${icon('trash', at('common.action.delete'))}</button></td>
        </tr>`) : html`<tr><td colspan="6">${emptyState(at('vendors.list.empty'), {
            illustration: 'expense',  // vendor = expense side
            valueProp: at('common.empty.value.vendors'),
            actionHtml: html`<button class="btn primary" id="new-vendor-empty">${icon('plus')} ${at('vendors.list.new_vendor')}</button>`,
                      })}</td></tr>`}</tbody>
      </table></div></div>`;
      $('#new-vendor', container).onclick = () => vendorModal(null, draw);
      $$('[data-edit]', container).forEach((b) => {
        b.onclick = () => vendorModal(vendors.find((v) => v.id === Number(b.dataset.edit)), draw);
      });
      $$('[data-del]', container).forEach((b) => {
        b.onclick = async () => {
          if (await confirmDialog(at('vendors.confirm.delete'))) {
            await api.del(`/vendors/${b.dataset.del}`);
            draw();
          }
        };
      });
    } else {
      body.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('common.field.number')}</th><th>${at('common.field.vendor')}</th><th>${at('common.field.date')}</th><th>${at('common.field.status')}</th><th class="num">${at('vendors.po.col.total')}</th><th></th></tr></thead>
        <tbody>${pos.length ? pos.map((p) => html`<tr>
          <td><strong>${p.number}</strong></td><td>${p.vendor_name}</td><td>${date(p.po_date)}</td>
          <td><span class="badge ${p.status === 'invoiced' ? 'paid' : 'neutral'}">${poStatus(p.status)}</span></td>
          <td class="num">${money(p.total, cur)}</td>
          <td class="right"><button class="btn sm" data-expense="${p.id}">${icon('arrow')} ${at('vendors.po.to_expense')}</button><button class="btn ghost sm" data-delpo="${p.id}">${icon('trash', at('common.action.delete'))}</button></td>
        </tr>`) : html`<tr><td colspan="6">${emptyState(at('vendors.po.empty'), {
            illustration: 'project',  // PO icon
            valueProp: at('common.empty.value.purchase_orders'),
            actionHtml: html`<button class="btn primary" id="new-po-empty">${icon('plus')} ${at('vendors.list.new_po')}</button>`,
          })}</td></tr>`}</tbody>
      </table></div></div>`;
      $('#new-po', container).onclick = () => poModal(vendors, draw);
      $$('[data-delpo]', container).forEach((b) => {
        b.onclick = async () => {
          if (await confirmDialog(at('vendors.po.confirm_delete'))) {
            await api.del(`/vendors/purchase-orders/${b.dataset.delpo}`);
            draw();
          }
        };
      });
      $$('[data-expense]', container).forEach((b) => {
        b.onclick = async () => {
          try {
            await api.post(`/vendors/purchase-orders/${b.dataset.expense}/expense`);
            toast(at('vendors.po.toast_expense'), 'success');
            draw();
          } catch (e) {
            toast(e.message, 'error');
          }
        };
      });
    }

    $$('[data-tab]', container).forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.tab;
        draw();
      };
    });
  };
  await draw();
}

function vendorModal(v, onSaved) {
  const isEdit = !!v;
  openModal({
    title: at(isEdit ? 'vendors.form.title_edit' : 'vendors.form.title_new'),
    wide: true,
    bodyHtml: html`<form>
      <div class="form-row"><div class="field"><label>${at('vendors.form.name')}</label><input name="name" value="${v?.name}" required></div>
      <div class="field"><label>${at('vendors.form.contact')}</label><input name="contact_name" value="${v?.contact_name}"></div></div>
      <div class="form-row"><div class="field"><label>${at('common.field.email')}</label><input name="email" value="${v?.email}"></div>
      <div class="field"><label>${at('common.field.phone')}</label><input name="phone" value="${v?.phone}"></div></div>
      <div class="field"><label>${at('vendors.form.street')}</label><input name="address1" value="${v?.address1}"></div>
      <div class="form-row-3"><div class="field"><label>${at('vendors.form.postal_code')}</label><input name="postal_code" value="${v?.postal_code}"></div>
      <div class="field"><label>${at('common.field.city')}</label><input name="city" value="${v?.city}"></div>
      <div class="field"><label>${at('vendors.form.country')}</label><input name="country" value="${v?.country}"></div></div>
      <div class="form-row"><div class="field"><label>${at('vendors.field.vat_id')}</label><input name="vat_number" value="${v?.vat_number}"></div>
      <div class="field"><label>IBAN</label><input name="iban" value="${v?.iban}"></div></div>
      <div class="field"><label>${at('vendors.form.notes')}</label><textarea name="notes">${v?.notes}</textarea></div>
    </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at(isEdit ? 'common.action.save' : 'vendors.form.create')}</button>`,
    onMount({ el, body, close }) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const data = formToObject(body.querySelector('form'));
        if (!data.name) return toast(at('vendors.form.name_missing'), 'error');
        try {
          isEdit ? await api.put(`/vendors/${v.id}`, data) : await api.post('/vendors', data);
          toast(at('common.state.saved'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

function poModal(vendors, onSaved) {
  openModal({
    title: at('vendors.po.form.title'),
    wide: true,
    bodyHtml: html`<form>
      <div class="form-row-3">
        <div class="field"><label>${at('vendors.po.form.vendor')}</label><select name="vendor_id">${vendors.map((v) => html`<option value="${v.id}">${v.name}</option>`)}</select></div>
        <div class="field"><label>${at('common.field.date')}</label><input type="date" name="po_date" value="${todayIso()}"></div>
        <div class="field"><label>${at('common.field.status')}</label><select name="status"><option value="draft">${at('vendors.po.status.draft')}</option><option value="sent">${at('vendors.po.status.sent')}</option></select></div>
      </div>
      <div class="field"><label>${at('vendors.po.form.items')}</label>
        <textarea id="po-items" rows="4">Hardware;1;500;19</textarea></div>
      <div class="field"><label>${at('vendors.form.notes')}</label><textarea name="notes"></textarea></div>
    </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('vendors.form.create')}</button>`,
    onMount({ el, body, close }) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const data = formToObject(body.querySelector('form'));
        data.items = body
          .querySelector('#po-items')
          .value.split('\n')
          .map((l) => l.split(';'))
          .filter((p) => p[0] && p[0].trim())
          .map((p) => ({ description: p[0].trim(), quantity: Number(p[1]) || 1, unit_price: Number(p[2]) || 0, tax_rate: Number(p[3]) || 0 }));
        try {
          await api.post('/vendors/purchase-orders', data);
          toast(at('vendors.po.toast_created'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}
