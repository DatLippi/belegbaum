// Receipts in the dialog of an expense: files as tiles, with the camera on the phone. New files are only sent when the
// expense is saved (`upload()`), because they go into the archive for good.
import { api } from './api.js';
import { $, $$, html, icon, toast, confirmDialog } from './ui.js';
import { at } from './i18n/admin.js';
import './i18n/locales/expenses.js';

const TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 15 * 1024 * 1024; // as on the server (src/expenseReceipts.js)
const PHOTO_EDGE = 3000; // pixels: enough to read a long till receipt

/**
 * Photo from the camera, smaller and without its location data, which would otherwise stay in the archive. Files that were
 * chosen or received stay as they are: they are the original. If the browser cannot do it, the photo stays unchanged.
 * @param {File} file
 */
async function preparePhoto(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, PHOTO_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.85); });
    return blob ? new File([blob], `${file.name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`, { type: 'image/jpeg' }) : file;
  } catch (_) {
    return file;
  }
}

/** @typedef {{ kind: 'archive' | 'attachment' | 'draft' | 'new', id?: number, name: string, mime: string, url: string, file?: File }} Item */

/**
 * @param {any} el
 * @param {object} options
 * @param {any} [options.expense]  recorded expense whose receipts are shown
 * @param {any} [options.draft]    draft from the mailbox whose files become receipts
 * @param {boolean} [options.locked]  period locked: view only
 * @param {(count: number) => void} [options.onChange]
 * @param {() => void} [options.onRemoved]  a stored receipt was taken off the expense
 */
export function mountReceipts(el, { expense = null, draft = null, locked = false, onChange = () => {}, onRemoved = () => {} } = {}) {
  let expenseId = expense ? expense.id : null;
  /** @type {Item[]} */
  let items = (draft ? draft.files : []).map((f) => ({ kind: 'draft', id: f.id, name: f.filename, mime: f.mime, url: `/api/expenses/drafts/${draft.id}/files/${f.id}` }));

  el.innerHTML = html`
    <label id="receipts-label">${at('expenses.receipts.label')}</label>
    <ul class="receipt-tiles" aria-labelledby="receipts-label"></ul>
    ${locked ? html`<small class="muted">${at('expenses.receipts.locked')}</small>` : html`
      <div class="btn-group">
        <button type="button" class="btn receipt-camera" data-pick="camera">${icon('camera')} ${at('expenses.receipts.camera')}</button>
        <button type="button" class="btn" data-pick="file">${icon('clip')} ${at('expenses.receipts.choose')}</button>
      </div>
      <input type="file" data-input="camera" accept="image/*" capture="environment" hidden>
      <input type="file" data-input="file" accept="${TYPES.join(',')}" multiple hidden>
      <small class="muted"><span class="receipt-drop">${at('expenses.receipts.drop')}</span> ${at('expenses.receipts.hint')}</small>`}`;

  /** Photos that are still being prepared; saving waits for them. */
  let preparing = Promise.resolve();
  // Leaving the page asks first if the dialog is marked (app.js); chosen files count as input
  const markDirty = () => { el.closest('.modal-overlay')?.setAttribute('data-dirty', '1'); };

  const draw = () => {
    $('.receipt-tiles', el).innerHTML = html`${items.map((item, i) => html`<li class="receipt-tile">
      <a href="${item.url}" target="_blank" rel="noopener" title="${item.name}">
        ${item.mime.startsWith('image/') ? html`<img src="${item.url}" alt="">` : html`<span class="receipt-pdf">PDF</span>`}
        <span class="receipt-name">${item.name}</span></a>
      ${locked ? '' : html`<button type="button" class="btn sm" data-remove="${i}">${icon('trash', at('expenses.receipts.remove', { name: item.name }))}</button>`}
    </li>`)}`;
    $$('[data-remove]', el).forEach((b) => { b.onclick = () => remove(items[Number(b.dataset.remove)]); });
    if (items.some((x) => x.kind === 'new')) markDirty();
    onChange(items.length);
  };

  /** @param {Item} item */
  const remove = async (item) => {
    if (item.kind === 'archive' || item.kind === 'attachment') {
      const stays = item.kind === 'archive';
      const question = at(stays ? 'expenses.receipts.confirm_remove' : 'expenses.receipts.confirm_delete', { name: item.name });
      if (!(await confirmDialog(question, stays ? { okLabel: at('expenses.receipts.remove_ok') } : {}))) return;
      const dirty = el.closest('.modal-overlay')?.dataset.dirty;
      try {
        await api.del(stays ? `/expenses/${expenseId}/receipts/${item.id}` : `/attachments/${item.id}`);
      } catch (e) {
        toast(e.message, 'error');
        return;
      }
      if (dirty) markDirty(); // app.js clears the mark after every saved change, but the form is not saved yet
      onRemoved();
    }
    if (item.file) URL.revokeObjectURL(item.url);
    items = items.filter((x) => x !== item);
    draw();
  };

  /** @param {File[]} files */
  const addFiles = (files) => {
    for (const file of files) {
      if (!TYPES.includes(file.type)) toast(at('expenses.receipts.wrong_type', { name: file.name }), 'error');
      else if (file.size > MAX_BYTES) toast(at('expenses.receipts.too_large', { name: file.name }), 'error');
      else items.push({ kind: 'new', name: file.name, mime: file.type, url: URL.createObjectURL(file), file });
    }
    draw();
  };

  if (!locked) {
    $$('[data-pick]', el).forEach((b) => { b.onclick = () => $(`[data-input="${b.dataset.pick}"]`, el).click(); });
    $$('[data-input]', el).forEach((input) => {
      input.onchange = async () => {
        const files = Array.from(input.files);
        input.value = '';
        if (input.dataset.input !== 'camera') return addFiles(files);
        preparing = Promise.all([preparing, ...files.map(preparePhoto)]).then(([, ...photos]) => addFiles(photos));
        await preparing;
      };
    });
    el.ondragover = (e) => { e.preventDefault(); el.classList.add('drop'); };
    el.ondragleave = () => el.classList.remove('drop');
    el.ondrop = (e) => {
      e.preventDefault();
      el.classList.remove('drop');
      addFiles(Array.from(e.dataTransfer.files));
    };
  }

  /** Show what the server has, plus the files that are not sent yet. */
  const reload = async () => {
    const { data } = await api.get(`/expenses/${expenseId}/receipts`);
    items = [
      ...data.map((r) => ({
        kind: r.source,
        id: r.id,
        name: r.filename,
        mime: r.mime,
        url: r.source === 'archive' ? `/api/expenses/${expenseId}/receipts/${r.id}` : `/api/attachments/${r.id}/download`,
      })),
      ...items.filter((x) => x.kind === 'new'),
    ];
    draw();
  };

  draw();
  if (expense && expense.receipt_count) reload().catch((e) => toast(e.message, 'error'));

  return {
    /** Resolves when all photos just taken are in the list. */
    ready: () => preparing,
    /** IDs of the draft files that were not removed. */
    draftFiles: () => items.filter((x) => x.kind === 'draft').map((x) => x.id),
    /**
     * Send the new files, one after the other. If one fails, the list then shows what has arrived; another try only sends
     * the rest.
     * @param {number} savedId
     */
    async upload(savedId) {
      expenseId = savedId;
      try {
        for (const item of items.filter((x) => x.kind === 'new')) {
          const form = new FormData();
          form.append('file', item.file, item.name);
          try {
            await api.upload(`/expenses/${expenseId}/receipts`, form);
          } catch (e) {
            if (e.status !== 409) throw e; // 409: already attached, e.g. the answer to the first try was lost
          }
          URL.revokeObjectURL(item.url);
          items = items.filter((x) => x !== item);
        }
      } catch (e) {
        await reload().catch(() => {});
        throw e;
      }
    },
  };
}
