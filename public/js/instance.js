// Details about the installation (/api/instance): notice line at the bottom, pop-up for blocked functions, feedback
// button.
// Blocked functions stay visible in the interface; the server answers with `offline: true`, `api.js` reports that as
// the
// event `belegbaum:blocked`, and the pop-up opens here (text from BELEGBAUM_BLOCKED_TEXT).
import { api, uiLocale } from './api.js';
import { html, icon, toast, openModal } from './ui.js';
import { at } from './i18n/admin.js';
import './i18n/locales/instance.js';

/** Answers by interface language: the text of the pop-up comes in the language of the request. @type {Map<string, Promise<any>>} */
const cached = new Map();

/** Details about the installation, loaded once per page view and language. */
export function loadInstance() {
  const locale = uiLocale();
  let info = cached.get(locale);
  if (!info) {
    info = fetch('/api/instance', { credentials: 'same-origin', headers: { 'X-UI-Locale': locale } })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    cached.set(locale, info);
  }
  return info;
}

/** Ask again next time, e.g. after the first passkey has been added or the last one removed. */
export const forgetInstance = () => cached.clear();

/** Pop-up for a blocked function. */
export async function showBlocked(text = '') {
  const info = await loadInstance();
  const modal = openModal({
    title: at('instance.blocked.title'),
    bodyHtml: html`<p><strong>${info.blocked_text || ''}</strong></p>
      ${text && text !== info.blocked_text ? html`<p class="muted">${text}</p>` : ''}`,
    footerHtml: html`<button class="btn primary" data-ok>${at('instance.blocked.ok')}</button>`,
  });
  /** @type {HTMLElement} */ (modal.el.querySelector('[data-ok]')).onclick = () => modal.close();
}

window.addEventListener('belegbaum:blocked', (e) => showBlocked(/** @type {CustomEvent} */ (e).detail || ''));

/** Notice line at the bottom (BELEGBAUM_NOTICE), independent of sign-in and view. */
export async function mountNotice() {
  const { notice } = await loadInstance();
  if (!notice || document.getElementById('instance-notice')) return;
  const bar = document.createElement('div');
  bar.id = 'instance-notice';
  bar.setAttribute('role', 'note');
  bar.textContent = notice;
  document.body.appendChild(bar);
  document.body.classList.add('has-instance-notice');
}

/**
 * Feedback as an entry in the help menu, as a form or link depending on the instance; missing with "aus".
 * @param {HTMLElement | null} menu
 */
export async function mountFeedbackMenuItem(menu) {
  if (!menu || menu.querySelector('.feedback-item')) return;
  const { feedback } = await loadInstance();
  if (!feedback || feedback.mode === 'aus') return;
  const item = document.createElement(feedback.mode === 'link' ? 'a' : 'button');
  item.className = 'dropdown-item feedback-item';
  item.innerHTML = String(html`${icon('mail')} ${at('instance.feedback.button')}`);
  if (feedback.mode === 'link') {
    /** @type {HTMLAnchorElement} */ (item).href = feedback.url;
    /** @type {HTMLAnchorElement} */ (item).target = '_blank';
    /** @type {HTMLAnchorElement} */ (item).rel = 'noopener';
  } else {
    item.onclick = openFeedback;
  }
  menu.appendChild(item);
}

function openFeedback() {
  const page = location.hash || '#/';
  const modal = openModal({
    title: at('instance.feedback.title'),
    bodyHtml: html`<form id="feedback-form">
      <div class="field"><label>${at('instance.feedback.kind')}</label>
        <select name="kind">
          <option value="bug">${at('instance.feedback.kind.bug')}</option>
          <option value="stoert">${at('instance.feedback.kind.stoert')}</option>
          <option value="idee">${at('instance.feedback.kind.idee')}</option>
        </select></div>
      <div class="field"><label>${at('instance.feedback.message')}</label>
        <textarea name="message" rows="6" maxlength="5000" required placeholder="${at('instance.feedback.message_ph')}"></textarea></div>
      <p class="muted" style="font-size:12px">${at('instance.feedback.page_hint')}</p>
    </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('instance.feedback.cancel')}</button>
      <button class="btn primary" data-send>${at('instance.feedback.send')}</button>`,
  });
  const form = /** @type {HTMLFormElement} */ (modal.el.querySelector('#feedback-form'));
  /** @type {HTMLElement} */ (modal.el.querySelector('[data-cancel]')).onclick = () => modal.close();
  const send = async () => {
    if (!form.reportValidity()) return;
    const sendBtn = /** @type {HTMLButtonElement} */ (modal.el.querySelector('[data-send]'));
    sendBtn.disabled = true;
    const data = Object.fromEntries(new FormData(form));
    try {
      await api.post('/feedback', { ...data, page });
      modal.close();
      toast(at('instance.feedback.thanks'), 'success');
    } catch (err) {
      toast(err.message, 'error');
      sendBtn.disabled = false;
    }
  };
  /** @type {HTMLElement} */ (modal.el.querySelector('[data-send]')).onclick = send;
  form.onsubmit = (e) => {
    e.preventDefault();
    send();
  };
  /** @type {HTMLElement} */ (form.querySelector('textarea')).focus();
}
