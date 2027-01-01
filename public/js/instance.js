// Details about the installation (/api/instance): notice line at the bottom, pop-up for blocked functions, feedback
// button.
// Blocked functions stay visible in the interface; the server answers with `offline: true`, `api.js` reports that as
// the
// event `belegbaum:blocked`, and the pop-up opens here (text from BELEGBAUM_BLOCKED_TEXT).
import { api, uiLocale } from './api.js';
import { html, icon, toast, openModal } from './ui.js';
import { at, getAdminLocale } from './i18n/admin.js';
import { PROJECT_ISSUES_URL, recipientText } from './feedbackTarget.js';
import './i18n/locales/instance.js';

/** Answers by interface language: the text of the pop-up comes in the language of the request. @type {Map<string, Promise<any>>} */
const cached = new Map();

/** Details about the installation, loaded once per page view and language. */
export function loadInstance() {
  const locale = uiLocale();
  let info = cached.get(locale);
  if (!info) {
    info = fetch('/api/instance', { credentials: 'same-origin', headers: { 'X-UI-Locale': locale } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((/** @type {any} */ data) => {
        if (data.demo_mode) demo = true;
        return data;
      })
      .catch(() => {
        cached.delete(locale); // ask again next time
        return {};
      });
    cached.set(locale, info);
  }
  return info;
}

/** Public demo (BELEGBAUM_DEMO_MODE)? Known from `/auth/me` or, without a session, from `loadInstance()`. */
let demo = false;
export const isDemo = () => demo;
export const setDemo = () => { demo = true; };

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

/** Quick start in the README, in the language of the interface. */
const INSTALL_URL = {
  de: 'https://github.com/DatLippi/belegbaum/blob/main/README.de.md#schnellstart-mit-docker',
  en: 'https://github.com/DatLippi/belegbaum#quick-start-with-docker',
};

/** Text of the demo with the way back to the project and the links of the operator. @param {{ imprint?: string, privacy?: string }} links */
const demoNotice = (links = {}) => html`<span class="notice-text">${at('instance.demo.notice')}</span>
  <span class="notice-links"><a href="${INSTALL_URL[getAdminLocale()] || INSTALL_URL.en}" target="_blank" rel="noopener">${at('instance.demo.install')}</a>
  ${links.imprint ? html`<a href="${links.imprint}" target="_blank" rel="noopener">${at('instance.demo.imprint')}</a>` : ''}
  ${links.privacy ? html`<a href="${links.privacy}" target="_blank" rel="noopener">${at('instance.demo.privacy')}</a>` : ''}</span>`;

/**
 * Notice line at the bottom (BELEGBAUM_NOTICE, or the text of the demo), independent of sign-in and view. Call it again after
 * the language has changed.
 */
export async function mountNotice() {
  const { notice, demo_mode: demoMode, demo_links: links } = await loadInstance();
  if (!notice && !demoMode) return;
  let bar = document.getElementById('instance-notice');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'instance-notice';
    bar.setAttribute('role', 'note');
    document.body.appendChild(bar);
    document.body.classList.add('has-instance-notice');
    // The line wraps on narrow screens: page, menu and messages keep as much room as it really takes
    const line = bar;
    new ResizeObserver(() => document.body.style.setProperty('--notice-height', `${Math.ceil(line.getBoundingClientRect().height)}px`)).observe(line);
  }
  if (demoMode) bar.innerHTML = String(demoNotice(links));
  else bar.textContent = notice;
}

/** Instead of the sign-in, which the demo does not have: the session has expired or the browser accepts no cookies. @param {HTMLElement} root @param {string} [locale] language of the session that has ended */
export function renderDemoEnded(root, locale) {
  mountNotice();
  root.innerHTML = String(html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>
    <h2>${at('instance.demo.ended')}</h2>
    <p class="muted">${at('instance.demo.cookie')}</p>
    <a class="btn primary" href="/demo${locale ? `?lang=${locale}` : ''}">${at('instance.demo.reopen')}</a></div></div>`);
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
    item.onclick = () => openFeedback(feedback);
  }
  menu.appendChild(item);
}

/** @param {{ recipient?: string }} feedback */
function openFeedback(feedback) {
  const page = location.hash || '#/';
  const modal = openModal({
    title: at('instance.feedback.title'),
    bodyHtml: html`<form id="feedback-form">
      <p style="margin-top:0">${at(...recipientText(feedback, location.host))}</p>
      <div class="field"><label>${at('instance.feedback.kind')}</label>
        <select name="kind">
          <option value="bug">${at('instance.feedback.kind.bug')}</option>
          <option value="stoert">${at('instance.feedback.kind.stoert')}</option>
          <option value="idee">${at('instance.feedback.kind.idee')}</option>
        </select></div>
      <div class="field"><label>${at('instance.feedback.message')}</label>
        <textarea name="message" rows="6" maxlength="5000" required placeholder="${at('instance.feedback.message_ph')}"></textarea></div>
      <p class="muted" style="font-size:12px">${at('instance.feedback.page_hint')}</p>
    </form>
    <p class="muted" style="font-size:13px;margin-bottom:0">${at('instance.feedback.public')}
      <a href="${PROJECT_ISSUES_URL}" target="_blank" rel="noopener noreferrer">${at('instance.feedback.public_link')}</a></p>`,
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
