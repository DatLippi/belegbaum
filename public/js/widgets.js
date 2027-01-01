import { api } from './api.js';
import { $, $$, toast, confirmDialog, date, number, html, icon } from './ui.js';
import { fieldValue, numeric } from './numberInput.js';
import { at } from './i18n/admin.js';
import './i18n/locales/widgets.js';

/** Load the custom field definitions. */
export async function loadCustomFields(entity) {
  const res = await api.get(`/custom-fields?entity=${entity}`);
  return res.data;
}

/** Input fields for custom fields as `SafeHtml` (empty: ''). */
export function customFieldsHtml(fields, values = {}) {
  if (!fields.length) return '';
  const rows = fields
    .map((f) => {
      const v = values && values[f.name] != null ? values[f.name] : '';
      let input;
      if (f.field_type === 'number') input = html`<input ${numeric(v)} data-cf="${f.name}">`;
      else if (f.field_type === 'date') input = html`<input type="date" data-cf="${f.name}" value="${String(v).slice(0, 10)}">`;
      else input = html`<input data-cf="${f.name}" value="${v}">`;
      return html`<div class="field"><label>${f.label || f.name}</label>${input}</div>`;
    });
  return html`<div class="mt-16"><div class="section-title"><h3 style="margin:0">${at('widgets.custom_fields.title')}</h3></div>${rows}</div>`;
}

export function collectCustomFields(scope) {
  const out = {};
  $$('[data-cf]', scope).forEach((i) => (out[i.dataset.cf] = i.dataset.number ? fieldValue(i) : i.value));
  return out;
}

/** Attachments panel with upload/download/delete. */
export async function mountAttachments(el, entity, entityId, { readOnly = false } = {}) {
  const draw = async () => {
    const rows = (await api.get(`/attachments?entity=${encodeURIComponent(entity)}&entity_id=${entityId}`)).data;
    el.innerHTML = html`
      <div class="table-wrap"><table><thead><tr><th>${at('widgets.attachments.file')}</th><th>${at('widgets.attachments.size')}</th><th>${at('widgets.attachments.uploaded')}</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((a) => html`<tr>
        <td>${a.original_name}</td><td class="muted">${number(a.size / 1024, 1)} KB</td><td class="muted">${date(a.created_at)}</td>
        <td class="right"><button class="btn ghost sm" data-dl="${a.id}" title="${at('widgets.attachments.download')}" aria-label="${at('widgets.attachments.download')}">${icon('download')}</button>${readOnly ? '' : html`<button class="btn ghost sm" data-delatt="${a.id}" title="${at('widgets.attachments.delete')}" aria-label="${at('widgets.attachments.delete')}">${icon('trash', at('common.action.delete'))}</button>`}</td>
      </tr>`) : html`<tr><td colspan="4" class="muted">${at('widgets.attachments.empty')}</td></tr>`}</tbody></table></div>
      ${readOnly ? '' : html`<div class="inline mt-16"><input type="file" id="att-file" style="width:auto"><button class="btn" id="att-upload">${at('widgets.attachments.upload')}</button></div>`}`;
    $$('[data-dl]', el).forEach((b) => (b.onclick = () => downloadAttachment(el, b.dataset.dl)));
    $$('[data-delatt]', el).forEach((b) => (b.onclick = async () => {
      if (await confirmDialog(at('widgets.attachments.confirm_delete'))) {
        await api.del(`/attachments/${b.dataset.delatt}`);
        draw();
      }
    }));
    const up = $('#att-upload', el);
    if (up)
      up.onclick = async () => {
        const file = $('#att-file', el).files[0];
        if (!file) return toast(at('widgets.attachments.no_file'), 'error');
        const fd = new FormData();
        fd.append('file', file);
        fd.append('entity', entity);
        fd.append('entity_id', entityId);
        const res = await fetch('/api/attachments', { method: 'POST', body: fd, credentials: 'same-origin' });
        if (!res.ok) return toast(at('widgets.attachments.upload_failed'), 'error');
        toast(at('widgets.attachments.uploaded_ok'), 'success');
        draw();
      };
  };
  await draw();
}

async function downloadAttachment(el, id) {
  const blob = await api.blob(`/attachments/${id}/download`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = at('widgets.attachments.default_name');
  a.click();
}
