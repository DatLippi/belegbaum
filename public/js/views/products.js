import { api } from '../api.js';
import { $, $$, unitPrice, toast, openModal, confirmDialog, formToObject, emptyState, debounce, html, icon } from '../ui.js';
import { checkForm, numeric } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import { demoButton } from '../onboard.js';
import '../i18n/locales/products.js';
import { isSmallBusiness } from '../invoiceCheck.js';

const PRODUCT_FORM = (p = {}) => html`
  <form id="product-form">
    <div class="field"><label>${at('products.form.name')}</label><input name="name" value="${p.name}" required></div>
    <div class="field"><label>${at('common.field.description')}</label><textarea name="description">${p.description}</textarea></div>
    <div class="form-row-3">
      <div class="field"><label>${at('products.form.price')}</label><input ${numeric(p.price ?? 0, { decimals: 6 })} name="price"></div>
      <div class="field"><label>${at('products.form.unit')}</label><input name="unit" value="${p.unit || 'Stk.'}"></div>
      <div class="field"><label>${at('products.form.tax_rate')}</label><input ${numeric(p.tax_rate ?? 19, { decimals: 3 })} name="tax_rate"></div>
    </div>
    ${isSmallBusiness(window.__belegbaum.company) ? html`<p class="muted">${at('common.small_business.rate_hint')}</p>` : ''}
    <div class="form-row">
      <div class="field"><label class="inline"><input type="checkbox" name="track_stock" style="width:auto" ${p.track_stock ? 'checked' : ''}> ${at('products.form.track_stock')}</label></div>
      <div class="field"><label>${at('products.form.stock')}</label><input ${numeric(p.stock_quantity ?? 0, { decimals: 3 })} name="stock_quantity"></div>
    </div>
  </form>`;

function openProductModal(product, onSaved) {
  const isEdit = !!product;
  openModal({
    title: isEdit ? at('products.modal.edit') : at('products.modal.new'),
    bodyHtml: PRODUCT_FORM(product || {}),
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${isEdit ? at('common.action.save') : at('products.modal.create')}</button>`,
    onMount({ el, close, body }) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const form = body.querySelector('form');
        if (!checkForm(form)) return;
        const data = formToObject(form);
        data.price = Number(data.price);
        data.tax_rate = Number(data.tax_rate);
        data.stock_quantity = Number(data.stock_quantity) || 0;
        data.track_stock = form.querySelector('[name=track_stock]').checked;
        try {
          isEdit ? await api.put(`/products/${product.id}`, data) : await api.post('/products', data);
          toast(isEdit ? at('products.toast.updated') : at('products.toast.created'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

export async function renderProducts(container, ctx) {
  let q = '';
  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const rows = (await api.get(`/products${q ? '?q=' + encodeURIComponent(q) : ''}`)).data;
    const cur = ctx.company.currency;
    container.innerHTML = html`
      <div class="toolbar">
        <input class="search" id="prod-search" placeholder="${at('products.list.search_ph')}" value="${q}">
        <div style="flex:1"></div>
        <button class="btn primary" id="new-prod">${icon('plus')} ${at('products.modal.new')}</button>
      </div>
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('products.col.name')}</th><th>${at('common.field.description')}</th><th>${at('products.col.unit')}</th><th class="num">${at('common.field.price')}</th><th class="num">${at('products.col.vat')}</th><th class="num">${at('products.col.stock')}</th><th></th></tr></thead>
        <tbody>
          ${rows.length ? rows.map((p) => html`
            <tr>
              <td><strong>${p.name}</strong></td>
              <td class="muted">${(p.description || '').slice(0, 70)}</td>
              <td>${p.unit}</td>
              <td class="num">${unitPrice(p.price, cur)}</td>
              <td class="num">${p.tax_rate}%</td>
              <td class="num">${p.track_stock ? p.stock_quantity : '–'}</td>
              <td class="right">
                <button class="btn ghost sm" data-edit="${p.id}">${icon('edit', at('common.action.edit'))}</button>
                <button class="btn ghost sm" data-del="${p.id}">${icon('trash', at('common.action.delete'))}</button>
              </td>
            </tr>`) : html`<tr><td colspan="7">${emptyState(at('products.list.empty'), {
            illustration: 'invoice',  // reuse invoice icon for products/services
            valueProp: at('common.empty.value.products'),
            actionHtml: html`<button class="btn primary" id="new-prod-empty">${icon('plus')} ${at('products.modal.new')}</button>`,
            secondaryAction: demoButton('product'),
          })}</td></tr>`}
        </tbody>
      </table></div></div>`;

    const doSearch = debounce((v) => { q = v; draw(); }, 350);
    $('#prod-search', container).oninput = (e) => doSearch(e.target.value);
    $('#new-prod', container).onclick = () => openProductModal(null, draw);
    $$('[data-edit]', container).forEach((b) => {
      b.onclick = () => openProductModal(rows.find((r) => r.id === Number(b.dataset.edit)), draw);
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        const p = rows.find((r) => r.id === Number(b.dataset.del));
        if (await confirmDialog(at('products.confirm.delete', { name: p.name }))) {
          await api.del(`/products/${p.id}`);
          toast(at('products.toast.deleted'), 'success');
          draw();
        }
      };
    });
  };
  await draw();
}
