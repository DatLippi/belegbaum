// Zentraler API-Client für die Belegbaum-Weboberfläche.
import { at, getAdminLocale } from './i18n/admin.js';
import { currentLocale } from './i18n.js';
import './i18n/locales/common.js';
const BASE = '/api';

/** Angezeigte Sprache für Fehlermeldungen des Servers: Portal/öffentliche Links = Firmensprache, sonst Benutzersprache. */
const uiLocale = () => (/^#\/(portal|public)\b/.test(location.hash) ? currentLocale() : getAdminLocale());

async function request(method, url, body, opts = {}) {
  // Multipart (FormData): Content-Type samt Boundary setzt der Browser selbst.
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
    err.data = data; // z. B. `totp_required` beim Login
    // Gesperrte Funktion (Offline-/Beta-Betrieb): Pop-up statt Fehlermeldung; die leere Meldung unterdrückt den Toast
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
  // Etwas wurde gespeichert: app.js frischt den Tutorial-Fortschritt auf
  if (method !== 'GET') window.dispatchEvent(new CustomEvent('belegbaum:changed'));
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body ?? {}),
  put: (url, body) => request('PUT', url, body ?? {}),
  del: (url) => request('DELETE', url),
  blob: (url) => request('GET', url, undefined, { raw: true }),
  upload: (url, formData) => request('POST', url, undefined, { form: formData }),
};

/** Lädt eine beliebige Datei herunter (gleicher Mechanismus wie bei PDFs). */
export function downloadFile(url, filename) {
  return downloadPdf(url, filename || 'download');
}

/**
 * Lädt eine PDF vom Server und öffnet sie im Browser (oder speichert sie). `filename` darf eine Funktion sein, die den
 * Namen aus der geladenen Datei ableitet (z. B. Endung nach Inhaltstyp).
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
