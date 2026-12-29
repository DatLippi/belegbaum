// Central API client for the Belegbaum web interface.
import { at, getAdminLocale } from './i18n/admin.js';
import { currentLocale } from './i18n.js';
import './i18n/locales/common.js';
const BASE = '/api';

/**
 * Displayed language for the server's error messages: portal/public links = company language, otherwise user language.
 */
export const uiLocale = () => (/^#\/(portal|public)\b/.test(location.hash) ? currentLocale() : getAdminLocale());

async function request(method, url, body, opts = {}) {
  // Multipart (FormData): the browser sets the content type including the boundary itself.
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body !== undefined && !opts.form ? { 'Content-Type': 'application/json' } : {}), 'X-UI-Locale': uiLocale() },
    credentials: 'same-origin',
    body: opts.form || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else if (opts.raw) {
    data = await res.blob();
  }
  if (!res.ok) {
    const msg = (data && data.error) || at('common.error.http', { status: res.status });
    const err = /** @type {any} */ (new Error(msg));
    err.status = res.status;
    err.data = data; // e.g. `totp_required` at login
    // Blocked function (offline/beta mode): pop-up instead of an error message; the empty message suppresses the toast
    if (data && data.offline) {
      window.dispatchEvent(new CustomEvent('belegbaum:blocked', { detail: data.error || '' }));
      err.message = '';
      err.blocked = true;
    }
    if (res.status === 401) {
      window.dispatchEvent(new CustomEvent('belegbaum:unauthorized'));
    }
    throw err;
  }
  // Something was saved: app.js refreshes the tutorial progress
  if (method !== 'GET') window.dispatchEvent(new CustomEvent('belegbaum:changed'));
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body ?? {}),
  put: (url, body) => request('PUT', url, body ?? {}),
  del: (url, body = undefined) => request('DELETE', url, body),
  blob: (url) => request('GET', url, undefined, { raw: true }),
  upload: (url, formData) => request('POST', url, undefined, { form: formData }),
};

/** Downloads any file (same mechanism as for PDFs). */
export function downloadFile(url, filename) {
  return downloadPdf(url, filename || 'download');
}

/**
 * Loads a PDF from the server and opens it in the browser (or saves it). `filename` may be a function that derives the
 * name from the loaded file (e.g. extension by content type).
 * @param {string} url
 * @param {string | ((blob: Blob) => string)} [filename]
 */
export async function downloadPdf(url, filename) {
  const blob = await api.blob(url);
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = (typeof filename === 'function' ? filename(blob) : filename) || 'dokument.pdf';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
}
