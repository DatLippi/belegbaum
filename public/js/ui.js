// UI helpers: formatting, badges, toasts, modals.
import { at, fmtDate, fmtMoney, fmtNumber, fmtUnitPrice } from './i18n/admin.js';
import './i18n/locales/common.js';
import { fieldValue } from './numberText.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Checked HTML. Created only via `html` or `raw()` and not escaped again by `html`.
 */
export class SafeHtml {
  /** @param {string} value */
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

/**
 * Insert markup that has already been checked unchanged – only for markup that itself comes from `html` or contains no
 * foreign data. `statusBadge()`, `emptyState()` and `customFieldsHtml()` already return `SafeHtml`.
 */
export const raw = (value) => new SafeHtml(String(value ?? ''));

const htmlPart = (v) => {
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(htmlPart).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
};

/**
 * Template tag that automatically escapes all inserted values – a forgotten `esc()` can thus no longer cause XSS.
 * Arrays are joined, `null`/`undefined`/`false` yield nothing, nested `html` results and `raw()` stay
 * unchanged. The result can be assigned directly to `innerHTML`.
 * @example el.innerHTML = html`<td>${client.name}</td>${rows.map((r) => html`<li>${r.title}</li>`)}`;
 * @param {TemplateStringsArray} strings
 * @param {...any} values
 */
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => {
    out += htmlPart(v) + strings[i + 1];
  });
  return new SafeHtml(out);
}

/**
 * @typedef {'trash'|'edit'|'download'|'play'|'menu'|'plus'|'mail'|'check'|'arrow'
 *   |'dashboard'|'invoice'|'quote'|'repeat'|'clients'|'box'|'coin'|'cashbox'|'device'|'bank'|'receipt'|'bell'
 *   |'folder'|'tasks'|'clock'|'truck'|'chart'|'lock'|'gear'|'user'|'help'|'search'|'refresh'|'external-link'
 *   |'map'|'camera'|'clip'|'more'|'logout'|'chevron'|'back'} IconName
 */

/**
 * Drawn symbol (SVG as a CSS mask, shapes in public/css/app.css under "Symbols") instead of an emoji.
 * With `label` a pure icon button gets a name that screen readers can read.
 * @param {IconName} name
 * @param {string} [label]
 */
export function icon(name, label) {
  return html`<span class="icon icon-${name}" aria-hidden="true"></span>${label ? html`<span class="sr-only">${label}</span>` : ''}`;
}

// Formatting follows the user's language (i18n/admin.js); unchanged in German.
export function money(n, currency = 'EUR') {
  return fmtMoney(n, currency);
}

/** For unit prices: with two decimals, 1,000 × 0.125 would not give the amount next to it. */
export function unitPrice(n, currency = 'EUR') {
  return fmtUnitPrice(n, currency);
}

export function number(n, digits = 2) {
  return fmtNumber(n, digits);
}

export function date(iso) {
  return fmtDate(iso);
}

/** A day or a period: “from – to”, a single date if both are equal. */
export function dateRange(from, to) {
  return to && to !== from ? `${date(from)} – ${date(to)}` : date(from);
}

export function monthLabel(ym) {
  const [y, m] = ym.split('-');
  return `${at(`common.month.short.${Number(m)}`)} ${String(y).slice(2)}`;
}

/**
 * Labels that are resolved in the current interface language on every access (getters instead of fixed texts –
 * this way `STATUS_LABEL[s]` and `Object.entries(METHOD_LABEL)` stay current after a language change).
 * @param {string} prefix  key prefix, e.g. `common.status`
 * @param {string[]} keys
 * @returns {Record<string, string>}
 */
function localizedLabels(prefix, keys) {
  const out = {};
  for (const k of keys) Object.defineProperty(out, k, { enumerable: true, get: () => at(`${prefix}.${k}`) });
  return out;
}

export const STATUS_LABEL = localizedLabels('common.status', ['draft', 'sent', 'viewed', 'partial', 'paid', 'overdue', 'cancelled', 'approved', 'expired', 'converted', 'issued']);

export const METHOD_LABEL = localizedLabels('common.method', ['bank_transfer', 'cash', 'credit_card', 'paypal', 'sepa', 'check', 'other']);

/**
 * Today's date as 'YYYY-MM-DD' in the local time of the device – `toISOString()` returns the UTC date,
 * which in Germany is still the previous day until 1 or 2 am.
 */
export function todayIso(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Can the client still accept the quote? Same rule as `quoteAcceptanceError()` in the backend:
 * only draft/sent/viewed, not converted, not expired.
 */
export function quoteAcceptable(q) {
  if (!q || q.converted_invoice_id || !['draft', 'sent', 'viewed'].includes(q.status)) return false;
  const until = q.valid_until ? String(q.valid_until).slice(0, 10) : '';
  return !until || until >= todayIso();
}

/** Status badge as `SafeHtml` (can be used directly in `html` templates, in strings via `toString()`). */
export function statusBadge(status) {
  const s = status || 'draft';
  return html`<span class="badge ${s}">${STATUS_LABEL[s] || s}</span>`;
}

/** Mark of an invoice taken over from another program, for lists next to the number; nothing for all others. */
export const legacyBadge = (invoice) => (invoice.is_legacy ? html` <span class="badge neutral legacy" title="${at('common.legacy.title')}">${at('common.legacy.badge')}</span>` : '');

/** At most this many messages at the same time; only one on phones, otherwise they cover dialogs. */
const TOAST_MAX = 2;
const TOAST_MAX_NARROW = 1;

/** Remove older messages until at most `keep` are left. */
function trimToasts(keep) {
  const root = $('#toast-root');
  if (!root) return;
  const items = [...root.children];
  items.slice(0, Math.max(0, items.length - keep)).forEach((el) => el.remove());
}

export function toast(message, type = 'info') {
  if (!message) return; // e.g. blocked function: the pop-up has already informed the user
  const root = $('#toast-root');
  const narrow = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 600px)').matches;
  trimToasts((narrow ? TOAST_MAX_NARROW : TOAST_MAX) - 1);
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .3s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, 3200);
}

/**
 * Open a modal. `title` is escaped; `bodyHtml`/`footerHtml` are markup (ideally from the `html` tag).
 * @param {{ title?: string, bodyHtml?: string | SafeHtml, footerHtml?: string | SafeHtml, wide?: boolean,
 *   onMount?: (modal: any) => void, onClose?: () => void }} opts  `onClose` runs exactly once, no matter how the dialog
 *   closes
 */
export function openModal({ title, bodyHtml, footerHtml = '', wide = false, onMount, onClose }) {
  const root = $('#modal-root');
  // A new dialog displaces success messages; errors stay until they fade
  [...($('#toast-root')?.children || [])].filter((el) => !el.classList.contains('error')).forEach((el) => el.remove());
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  // bodyHtml/footerHtml are markup built by the caller (html tag); the title is escaped
  overlay.innerHTML = String(html`
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-header">
        <h3>${title || ''}</h3>
        <button class="modal-close" aria-label="${at('common.action.close')}">&times;</button>
      </div>
      <div class="modal-body">${raw(bodyHtml || '')}</div>
      ${footerHtml ? html`<div class="modal-footer">${raw(footerHtml)}</div>` : ''}
    </div>`);
  root.appendChild(overlay);

  let closed = false;
  const onEsc = (/** @type {KeyboardEvent} */ e) => {
    // If another dialog lies on top (e.g. a question), Esc applies only to that one
    if (e.key === 'Escape' && overlay === root.lastElementChild) close();
  };
  function close() {
    if (closed) return;
    closed = true;
    overlay.remove();
    document.removeEventListener('keydown', onEsc);
    if (onClose) onClose();
  }
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('.modal-close').addEventListener('click', close);
  document.addEventListener('keydown', onEsc);
  // app.js closes the dialog on a page change (`bb-close`) and asks first if there is input in it
  overlay.addEventListener('bb-close', close);
  overlay.addEventListener('input', () => { overlay.dataset.dirty = '1'; });

  const modal = { el: overlay, body: overlay.querySelector('.modal-body'), close };
  if (onMount) onMount(modal);
  return modal;
}

export function confirmDialog(message, { danger = true, okLabel = at('common.action.delete'), title = at('common.confirm.title') } = {}) {
  return new Promise((resolve) => {
    const m = openModal({
      title,
      bodyHtml: html`<p style="margin:0">${message}</p>`,
      footerHtml: html`
        <button class="btn" data-cancel>${at('common.action.cancel')}</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${okLabel}</button>`,
      onClose: () => resolve(false), // cancel, ×, Esc, click outside, page change
      onMount({ el, close }) {
        el.querySelector('[data-cancel]').onclick = close;
        el.querySelector('[data-ok]').onclick = () => {
          resolve(true);
          close();
        };
      },
    });
    void m;
  });
}

export function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/**
 * Values of a form by name. Number fields (`numeric()` in numberInput.js) come with a point as decimal separator; if one is not clear,
 * this throws, so check with `checkForm()` before.
 * @param {any} form
 */
export function formToObject(form) {
  const obj = {};
  const data = new FormData(form);
  for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll('input[data-number][name]'))) {
    if (!input.disabled) data.set(input.name, fieldValue(input));
  }
  data.forEach((value, key) => {
    if (key in obj) {
      if (!Array.isArray(obj[key])) obj[key] = [obj[key]];
      obj[key].push(value);
    } else {
      obj[key] = value;
    }
  });
  return obj;
}

export function debounce(fn, ms = 300) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Empty state as `SafeHtml`.
 * @param {string} message - main text
 * @param {object} [options] - extended options (all optional)
 * @param {string | SafeHtml} [options.actionHtml] - primary CTA (button/link from `html`)
 * @param {string} [options.illustration] - SVG file name without extension (e.g. 'invoice', 'client')
 * @param {string} [options.valueProp] - value proposition text (smaller, muted)
 * @param {string | SafeHtml} [options.secondaryAction] - secondary CTA (ghost button)
 */
export function emptyState(message, options = {}) {
  const {
    actionHtml = '',
    illustration = '',
    valueProp = '',
    secondaryAction = '',
  } = typeof options === 'string' ? { actionHtml: options } : options;

  const illustrated = illustration
    ? html`<div class="empty-illustration"><img src="/img/onboard/${illustration}.svg" alt="" width="120" height="120" loading="lazy"></div>`
    : '';

  const valuePropHtml = valueProp
    ? html`<p class="empty-value-prop">${valueProp}</p>`
    : '';

  const secondaryHtml = secondaryAction
    ? html`<div class="empty-secondary">${raw(secondaryAction)}</div>`
    : '';

  const actionsHtml = actionHtml || secondaryAction
    ? html`<div class="empty-actions">${raw(actionHtml)}${secondaryHtml}</div>`
    : '';

  return html`
    <div class="empty${illustrated ? ' empty--illustrated' : ''}">
      ${illustrated}
      <p class="empty-title">${message}</p>
      ${valuePropHtml}
      ${actionsHtml}
    </div>`;
}

/**
 * Kanban drag & drop without a build or dependency: mouse via native HTML5 DnD, touch/pen via pointer events on the
 * handle (`[data-kb-handle]`, CSS `touch-action: none`) – HTML5 DnD is not reliably available on touch devices, and
 * only the handle captures the gesture, otherwise the page scrolls as usual.
 *
 * Expected structure in `root`:
 *   [data-kb-col][data-status]  – column (drop target)
 *     [data-kb-list]            – container of the cards
 *       [data-kb-card][data-id] – card (is set to draggable)
 *         [data-kb-handle]      – optional: handle for touch/pen
 *
 * While dragging, the card is moved live to the insertion position. On release the helper calls
 * `onDrop({ id, status, ids, fromStatus, fromIds })` (`ids`/`fromIds` = card IDs of the target and
 * source column in display order). If the user aborts (Esc, aborted gesture, release outside a
 * column), the initial position is restored. At the top/bottom edge the page scrolls along while dragging.
 *
 * @param {HTMLElement} root
 * @param {(info: { id: number, status: string, ids: number[], fromStatus: string, fromIds: number[] }) => void} onDrop
 */
export function enableKanbanDnD(root, onDrop) {
  /** @type {HTMLElement | null} */
  let dragged = null;
  /** @type {{ parent: HTMLElement, next: Element | null } | null} */
  let origin = null;
  let dropped = false;

  /** @param {Element} col */
  const idsOf = (col) => Array.from(col.querySelectorAll('[data-kb-card]')).map((c) => Number(/** @type {HTMLElement} */ (c).dataset.id));
  const clearOver = () => root.querySelectorAll('.kb-over').forEach((c) => c.classList.remove('kb-over'));

  /** Card before which to insert (based on the pointer position); null = at the end. */
  function insertBefore(/** @type {Element} */ list, /** @type {number} */ y) {
    const cards = Array.from(list.querySelectorAll('[data-kb-card]')).filter((c) => c !== dragged);
    return (
      cards.find((c) => {
        const r = c.getBoundingClientRect();
        return y < r.top + r.height / 2;
      }) || null
    );
  }

  /** @param {HTMLElement} card */
  function begin(card) {
    dragged = card;
    dropped = false;
    origin = { parent: /** @type {HTMLElement} */ (card.parentElement), next: card.nextElementSibling };
    card.classList.add('kb-dragging');
  }

  /** Move the card to position `y` in column `col` (preview). */
  function over(/** @type {HTMLElement} */ col, /** @type {number} */ y) {
    if (!dragged) return;
    clearOver();
    col.classList.add('kb-over');
    const list = col.querySelector('[data-kb-list]') || col;
    const before = insertBefore(list, y);
    if (before) list.insertBefore(dragged, before);
    else list.appendChild(dragged);
  }

  /** @param {HTMLElement} col */
  function drop(col) {
    if (!dragged) return;
    dropped = true;
    const fromCol = origin ? /** @type {HTMLElement | null} */ (origin.parent.closest('[data-kb-col]')) : null;
    const info = {
      id: Number(dragged.dataset.id),
      status: col.dataset.status || '',
      ids: idsOf(col),
      fromStatus: fromCol ? fromCol.dataset.status || '' : '',
      fromIds: fromCol ? idsOf(fromCol) : [],
    };
    clearOver();
    onDrop(info);
  }

  /** Clean up; without a drop the card returns to its initial position. */
  function end() {
    if (!dragged) return;
    dragged.classList.remove('kb-dragging');
    if (!dropped && origin) origin.parent.insertBefore(dragged, origin.next);
    dragged = null;
    origin = null;
    clearOver();
  }

  root.querySelectorAll('[data-kb-card]').forEach((node) => {
    const card = /** @type {HTMLElement} */ (node);
    card.setAttribute('draggable', 'true');
    card.addEventListener('dragstart', (e) => {
      begin(card);
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', card.dataset.id || '');
      }
    });
    card.addEventListener('dragend', end);
  });

  root.querySelectorAll('[data-kb-col]').forEach((node) => {
    const col = /** @type {HTMLElement} */ (node);
    col.addEventListener('dragover', (e) => {
      if (!dragged) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      over(col, e.clientY);
    });
    col.addEventListener('drop', (e) => {
      if (!dragged) return;
      e.preventDefault();
      drop(col);
    });
  });

  /** Column under the pointer (only within `root`). */
  const colAt = (/** @type {number} */ x, /** @type {number} */ y) => {
    const el = document.elementFromPoint(x, y);
    const col = el ? /** @type {HTMLElement | null} */ (el.closest('[data-kb-col]')) : null;
    return col && root.contains(col) ? col : null;
  };
  const EDGE = 56; // px at the top/bottom edge in which the page scrolls while dragging

  root.querySelectorAll('[data-kb-handle]').forEach((node) => {
    const handle = /** @type {HTMLElement} */ (node);
    handle.addEventListener('pointerdown', (e) => {
      // The mouse drags the whole card via HTML5 DnD; here only touch/pen with the primary contact
      if (e.pointerType === 'mouse' || !e.isPrimary || dragged) return;
      const card = /** @type {HTMLElement | null} */ (handle.closest('[data-kb-card]'));
      if (!card) return;
      e.preventDefault();
      begin(card);
      let x = e.clientX;
      let y = e.clientY;
      let raf = 0;
      const track = () => {
        const col = colAt(x, y);
        if (col) over(col, y);
      };
      // Edge scrolling also runs while the finger rests (no pointermove events arrive then)
      const tick = () => {
        const dy = y < EDGE ? -12 : y > window.innerHeight - EDGE ? 12 : 0;
        if (dy) {
          window.scrollBy(0, dy);
          track();
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      /** @param {PointerEvent} ev */
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        x = ev.clientX;
        y = ev.clientY;
        track();
      };
      /** @param {PointerEvent} ev */
      const finish = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        cancelAnimationFrame(raf);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        // Only a release over a column counts; aborted gestures restore the initial situation
        if (ev.type === 'pointerup') {
          const col = colAt(ev.clientX, ev.clientY);
          if (col) {
            over(col, ev.clientY);
            drop(col);
          }
        }
        end();
      };
      // Listen on the window: moving the card in the DOM can release the pointer capture on the handle
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    });
  });
}

/**
 * Lists as cards on phones (CSS `table.stack`, app.css): writes the column heading to every cell as
 * data-label, so that it stays readable without a header row. The first cell with <strong> becomes the card title, a
 * cell with a checkbox moves to the corner. A total row (tfoot) becomes the last card and shows no empty columns; with
 * `stack-sparse` no card does. Rows with colspan (empty list) stay as they are.
 * @param {ParentNode} root
 */
export function labelStackTables(root) {
  for (const table of root.querySelectorAll('table.stack')) {
    const heads = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim());
    for (const tr of /** @type {NodeListOf<HTMLTableRowElement>} */ (table.querySelectorAll('tbody tr, tfoot tr'))) {
      const cells = /** @type {HTMLElement[]} */ (Array.from(tr.children));
      if (tr.dataset.stacked || cells.length !== heads.length) continue;
      tr.dataset.stacked = '1';
      let titled = cells.some((td) => td.classList.contains('stack-title'));
      cells.forEach((td, i) => {
        if ((tr.parentElement?.tagName === 'TFOOT' || table.classList.contains('stack-sparse')) && !td.textContent.trim()) return; // column without a value: hidden by CSS
        if (td.querySelector('input[type="checkbox"]')) td.classList.add('stack-check');
        else if (td.classList.contains('stack-title')) return;
        else if (!titled && td.querySelector('strong')) { td.classList.add('stack-title'); titled = true; }
        else if (td.classList.contains('right')) {
          td.dataset.label = '';
          // Labelled buttons need room: a row of their own at the bottom instead of beside the title (only icons there)
          const wordy = Array.from(td.querySelectorAll('.btn')).some((b) => Array.from(b.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim()));
          if (wordy) td.classList.add('stack-foot');
        }
        else {
          td.dataset.label = heads[i] || '';
          // One block for the value, so that multi-part content (name<br>email) stays together on the right
          const val = document.createElement('span');
          val.className = 'stack-val';
          val.append(...td.childNodes);
          td.append(val);
        }
      });
    }
  }
}

/** @param {HTMLElement} layout */
const drawerParts = (layout) => ({
  sidebar: /** @type {HTMLElement | null} */ (layout.querySelector('.sidebar')),
  toggle: /** @type {HTMLElement | null} */ (layout.querySelector('.menu-toggle')),
});

/** Closes the menu; the focus returns to the button if it was in the menu. @param {HTMLElement | null} layout */
export function closeDrawer(layout) {
  if (!layout) return;
  const { sidebar, toggle } = drawerParts(layout);
  if (!sidebar?.classList.contains('open')) return;
  if (sidebar.contains(document.activeElement)) toggle?.focus();
  sidebar.classList.remove('open');
  toggle?.setAttribute('aria-expanded', 'false');
}

/**
 * Menu on narrow screens (CSS below 1200 px): the button `.menu-toggle` opens the `.sidebar` of the same layout.
 * Opening moves the focus into the menu, because the sidebar comes before the button in the page. Esc, a click beside
 * the menu and a menu entry close it. The listeners sit on the layout and disappear with it.
 * @param {HTMLElement} layout
 */
export function wireDrawer(layout) {
  const { sidebar, toggle } = drawerParts(layout);
  if (!sidebar || !toggle) return;
  layout.addEventListener('click', (e) => {
    const target = /** @type {Element} */ (e.target);
    if (toggle.contains(target)) {
      if (sidebar.classList.contains('open')) return closeDrawer(layout);
      sidebar.classList.add('open');
      toggle.setAttribute('aria-expanded', 'true');
      const first = sidebar.querySelector('.nav a.active') || sidebar.querySelector('.nav a');
      /** @type {HTMLElement | null} */ (first)?.focus();
    } else if (!sidebar.contains(target) || target.closest('a')) closeDrawer(layout);
  });
  layout.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer(layout);
  });
}
