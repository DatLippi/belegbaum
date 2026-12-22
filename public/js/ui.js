// UI-Helfer: Formatierung, Badges, Toasts, Modals.
import { at, fmtDate, fmtMoney, fmtNumber } from './i18n/admin.js';
import './i18n/locales/common.js';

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
 * Geprüftes HTML. Entsteht nur über `html` oder `raw()` und wird von `html` nicht erneut maskiert.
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
 * Bereits geprüftes Markup unverändert einsetzen – nur für Markup, das selbst aus `html` stammt oder keine Fremddaten
 * enthält. `statusBadge()`, `emptyState()` und `customFieldsHtml()` liefern bereits `SafeHtml`.
 */
export const raw = (value) => new SafeHtml(String(value ?? ''));

const htmlPart = (v) => {
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(htmlPart).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
};

/**
 * Template-Tag, das alle eingesetzten Werte automatisch maskiert – ein vergessenes `esc()` kann so kein XSS mehr
 * auslösen. Arrays werden verbunden, `null`/`undefined`/`false` ergeben nichts, verschachtelte `html`-Ergebnisse und
 * `raw()` bleiben unverändert. Das Ergebnis kann direkt an `innerHTML` zugewiesen werden.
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
 *   |'dashboard'|'invoice'|'quote'|'repeat'|'clients'|'box'|'coin'|'bank'|'receipt'|'bell'
 *   |'folder'|'tasks'|'clock'|'truck'|'chart'|'lock'|'gear'|'user'|'help'|'search'|'refresh'|'external-link'
 *   |'map'|'more'|'logout'|'chevron'|'back'} IconName
 */

/**
 * Gezeichnetes Symbol (SVG als CSS-Maske, Formen in public/css/app.css unter „Symbole“) statt Emoji.
 * Mit `label` bekommt ein reiner Symbolknopf einen für Screenreader lesbaren Namen.
 * @param {IconName} name
 * @param {string} [label]
 */
export function icon(name, label) {
  return html`<span class="icon icon-${name}" aria-hidden="true"></span>${label ? html`<span class="sr-only">${label}</span>` : ''}`;
}

// Formatierung folgt der Benutzersprache (i18n/admin.js); auf Deutsch unverändert.
export function money(n, currency = 'EUR') {
  return fmtMoney(n, currency);
}

export function number(n, digits = 2) {
  return fmtNumber(n, digits);
}

export function date(iso) {
  return fmtDate(iso);
}

export function monthLabel(ym) {
  const [y, m] = ym.split('-');
  return `${at(`common.month.short.${Number(m)}`)} ${String(y).slice(2)}`;
}

/**
 * Bezeichnungen, die bei jedem Zugriff in der aktuellen Oberflächensprache aufgelöst werden (Getter statt fester
 * Texte – so bleiben `STATUS_LABEL[s]` und `Object.entries(METHOD_LABEL)` nach einem Sprachwechsel aktuell).
 * @param {string} prefix  Schlüsselpräfix, z. B. `common.status`
 * @param {string[]} keys
 * @returns {Record<string, string>}
 */
function localizedLabels(prefix, keys) {
  const out = {};
  for (const k of keys) Object.defineProperty(out, k, { enumerable: true, get: () => at(`${prefix}.${k}`) });
  return out;
}

export const STATUS_LABEL = localizedLabels('common.status', ['draft', 'sent', 'viewed', 'partial', 'paid', 'overdue', 'cancelled', 'approved', 'expired', 'converted']);

export const METHOD_LABEL = localizedLabels('common.method', ['bank_transfer', 'cash', 'credit_card', 'paypal', 'sepa', 'check', 'other']);

/**
 * Heutiges Datum als 'YYYY-MM-DD' in der Ortszeit des Geräts – `toISOString()` liefert das UTC-Datum,
 * in Deutschland bis 1 bzw. 2 Uhr also noch den Vortag.
 */
export function todayIso(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Kann der Kunde das Angebot noch annehmen? Gleiche Regel wie `quoteAcceptanceError()` im Backend:
 * nur Entwurf/versendet/angesehen, nicht umgewandelt, nicht abgelaufen.
 */
export function quoteAcceptable(q) {
  if (!q || q.converted_invoice_id || !['draft', 'sent', 'viewed'].includes(q.status)) return false;
  const until = q.valid_until ? String(q.valid_until).slice(0, 10) : '';
  return !until || until >= todayIso();
}

/** Status-Badge als `SafeHtml` (in `html`-Templates direkt einsetzbar, in Strings über `toString()`). */
export function statusBadge(status) {
  const s = status || 'draft';
  return html`<span class="badge ${s}">${STATUS_LABEL[s] || s}</span>`;
}

/** Höchstens so viele Meldungen gleichzeitig; auf dem Handy nur eine, sonst verdecken sie Dialoge. */
const TOAST_MAX = 2;
const TOAST_MAX_NARROW = 1;

/** Ältere Meldungen entfernen, bis höchstens `keep` übrig sind. */
function trimToasts(keep) {
  const root = $('#toast-root');
  if (!root) return;
  const items = [...root.children];
  items.slice(0, Math.max(0, items.length - keep)).forEach((el) => el.remove());
}

export function toast(message, type = 'info') {
  if (!message) return; // z. B. gesperrte Funktion: das Pop-up hat schon informiert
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
 * Modal öffnen. `title` wird maskiert; `bodyHtml`/`footerHtml` sind Markup (am besten aus dem `html`-Tag).
 * @param {{ title?: string, bodyHtml?: string | SafeHtml, footerHtml?: string | SafeHtml, wide?: boolean,
 *   onMount?: (modal: any) => void, onClose?: () => void }} opts  `onClose` läuft genau einmal, egal wie das Fenster schließt
 */
export function openModal({ title, bodyHtml, footerHtml = '', wide = false, onMount, onClose }) {
  const root = $('#modal-root');
  // Ein neuer Dialog verdrängt Erfolgsmeldungen; Fehler bleiben stehen, bis sie verblassen
  [...($('#toast-root')?.children || [])].filter((el) => !el.classList.contains('error')).forEach((el) => el.remove());
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  // bodyHtml/footerHtml sind vom Aufrufer gebautes Markup (html-Tag); der Titel wird maskiert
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
    // Liegt ein weiteres Fenster darüber (z. B. eine Rückfrage), gilt Esc nur diesem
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
  // app.js schließt das Fenster beim Seitenwechsel (`bb-close`) und fragt vorher nach, wenn Eingaben darin stehen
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
      onClose: () => resolve(false), // Abbrechen, ×, Esc, Klick daneben, Seitenwechsel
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

export function formToObject(form) {
  const obj = {};
  new FormData(form).forEach((value, key) => {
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
 * Leer-Zustand als `SafeHtml`.
 * @param {string} message - Haupttext
 * @param {object} [options] - Erweiterte Optionen (alle optional)
 * @param {string | SafeHtml} [options.actionHtml] - Primär-CTA (Button/Link aus `html`)
 * @param {string} [options.illustration] - SVG-Dateiname ohne Extension (z. B. 'invoice', 'client')
 * @param {string} [options.valueProp] - Wertversprechen-Text (kleiner, muted)
 * @param {string | SafeHtml} [options.secondaryAction] - Sekundär-CTA (Ghost-Button)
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
 * Kanban-Drag&Drop ohne Build und Abhängigkeit: Maus per nativem HTML5-DnD, Touch/Stift per Pointer Events am
 * Griff (`[data-kb-handle]`, CSS `touch-action: none`) – HTML5-DnD gibt es auf Touch-Geräten nicht zuverlässig, und
 * nur der Griff fängt die Geste ab, sonst scrollt die Seite wie gewohnt.
 *
 * Erwartete Struktur in `root`:
 *   [data-kb-col][data-status]  – Spalte (Drop-Ziel)
 *     [data-kb-list]            – Container der Karten
 *       [data-kb-card][data-id] – Karte (wird auf draggable gesetzt)
 *         [data-kb-handle]      – optional: Griff für Touch/Stift
 *
 * Beim Ziehen wird die Karte live an die Einfügeposition verschoben. Beim Loslassen ruft der Helfer
 * `onDrop({ id, status, ids, fromStatus, fromIds })` auf (`ids`/`fromIds` = Karten-IDs der Ziel- bzw.
 * Quellspalte in Anzeigereihenfolge). Bricht der Nutzer ab (Esc, abgebrochene Geste, Loslassen außerhalb einer
 * Spalte), wird die Ausgangsposition wiederhergestellt. Am oberen/unteren Rand scrollt die Seite beim Ziehen mit.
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

  /** Karte, vor der eingefügt wird (anhand der Zeigerposition); null = ans Ende. */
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

  /** Karte in Spalte `col` an die Position `y` verschieben (Vorschau). */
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

  /** Aufräumen; ohne Drop kehrt die Karte an ihre Ausgangsposition zurück. */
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

  /** Spalte unter dem Zeiger (nur innerhalb von `root`). */
  const colAt = (/** @type {number} */ x, /** @type {number} */ y) => {
    const el = document.elementFromPoint(x, y);
    const col = el ? /** @type {HTMLElement | null} */ (el.closest('[data-kb-col]')) : null;
    return col && root.contains(col) ? col : null;
  };
  const EDGE = 56; // px am oberen/unteren Rand, in denen beim Ziehen gescrollt wird

  root.querySelectorAll('[data-kb-handle]').forEach((node) => {
    const handle = /** @type {HTMLElement} */ (node);
    handle.addEventListener('pointerdown', (e) => {
      // Maus zieht die ganze Karte per HTML5-DnD; hier nur Touch/Stift mit dem Hauptkontakt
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
      // Randscrollen läuft auch, wenn der Finger ruht (dann kommen keine pointermove-Ereignisse)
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
        // Nur ein Loslassen über einer Spalte zählt; abgebrochene Gesten stellen die Ausgangslage wieder her
        if (ev.type === 'pointerup') {
          const col = colAt(ev.clientX, ev.clientY);
          if (col) {
            over(col, ev.clientY);
            drop(col);
          }
        }
        end();
      };
      // Am Fenster lauschen: Das Verschieben der Karte im DOM kann die Zeiger-Bindung an den Griff lösen
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    });
  });
}

/**
 * Listen als Karten auf dem Handy (CSS `table.stack`, app.css): schreibt jeder Zelle die Spaltenüberschrift als
 * data-label, damit sie ohne Kopfzeile lesbar bleibt. Die erste Zelle mit <strong> wird zum Kartentitel, eine Zelle mit
 * Auswahlkästchen rückt in die Ecke. Zeilen mit colspan (leere Liste) bleiben, wie sie sind.
 * @param {ParentNode} root
 */
export function labelStackTables(root) {
  for (const table of root.querySelectorAll('table.stack')) {
    const heads = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim());
    for (const tr of /** @type {NodeListOf<HTMLTableRowElement>} */ (table.querySelectorAll('tbody tr'))) {
      const cells = /** @type {HTMLElement[]} */ (Array.from(tr.children));
      if (tr.dataset.stacked || cells.length !== heads.length) continue;
      tr.dataset.stacked = '1';
      let titled = cells.some((td) => td.classList.contains('stack-title'));
      cells.forEach((td, i) => {
        if (td.querySelector('input[type="checkbox"]')) td.classList.add('stack-check');
        else if (td.classList.contains('stack-title')) return;
        else if (!titled && td.querySelector('strong')) { td.classList.add('stack-title'); titled = true; }
        else if (td.classList.contains('right')) {
          td.dataset.label = '';
          // Beschriftete Knöpfe brauchen Platz: eigene Zeile unten statt neben dem Titel (dort nur Symbole)
          const wordy = Array.from(td.querySelectorAll('.btn')).some((b) => Array.from(b.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim()));
          if (wordy) td.classList.add('stack-foot');
        }
        else {
          td.dataset.label = heads[i] || '';
          // Ein Block für den Wert, damit mehrteiliger Inhalt (Name<br>E-Mail) rechts zusammenbleibt
          const val = document.createElement('span');
          val.className = 'stack-val';
          val.append(...td.childNodes);
          td.append(val);
        }
      });
    }
  }
}
