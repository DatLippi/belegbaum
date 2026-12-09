import { api } from '../api.js';
import { $, toast, html } from '../ui.js';
import { loadInstance, showBlocked } from '../instance.js';
import { at, getAdminLocale, setAdminLocale, SUPPORTED_LOCALES, LOCALE_NAMES } from '../i18n/admin.js';
import '../i18n/locales/auth.js';

// Die Demo-Zugangsdaten (npm run seed) nur bei lokaler Entwicklung anzeigen, nie auf einer öffentlichen Instanz.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
// Demo-Zugang nur nennen, wenn es das Konto gibt (`npm run seed`) und die Seite lokal läuft
const showDemoHint = (/** @type {any} */ info) => !!info.demo && LOCAL_HOSTS.includes(window.location.hostname);

// Registrierung und Ersteinrichtung kommen aus /api/instance: Ist die Registrierung geschlossen, bleibt der Link sichtbar
// und öffnet das Sperr-Pop-up; ist die Instanz noch leer (`setup`), startet die Maske mit der Ersteinrichtung.
export function renderAuth(container, onSuccess) {
  let mode = 'login';
  /** @type {any} */
  let info = {};
  const draw = () => {
    const setup = mode === 'register' && info.setup;
    container.innerHTML = html`
      <div class="auth-wrap">
        <div class="auth-card">
          <div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>
          <p class="muted">${at(setup ? 'auth.setup.intro' : mode === 'login' ? 'auth.intro.login' : 'auth.intro.register')}</p>
          <form id="auth-form">
            ${mode === 'register' ? html`
              <div class="field"><label>${at('auth.field.name')}</label><input name="name" placeholder="${at('auth.field.name_ph')}" required></div>
              <div class="field"><label>${at('auth.field.company')}</label><input name="company_name" placeholder="${at('auth.field.company_ph')}"></div>` : ''}
            <div class="field"><label>${at('auth.field.email')}</label><input type="email" name="email" placeholder="${at('auth.field.email_ph')}" required autocomplete="username"></div>
            <div class="field"><label>${at('auth.field.password')}</label><input type="password" name="password" placeholder="••••••••" required ${mode === 'register' ? html`minlength="8" autocomplete="new-password"` : html`autocomplete="current-password"`}></div>
            ${setup ? html`<div class="field"><label>${at('auth.setup.code')}</label><input name="setup_code" required autocomplete="off" spellcheck="false">
              <small class="muted">${at('auth.setup.code_hint')}</small></div>` : ''}
            <button class="btn primary" style="width:100%;justify-content:center" type="submit">${at(mode === 'login' ? 'auth.submit.login' : 'auth.submit.register')}</button>
          </form>
          ${setup ? '' : html`<div class="auth-switch">
            ${mode === 'login'
              ? html`${at('auth.switch.to_register')} <a href="#" data-switch>${at('auth.switch.to_register_link')}</a>`
              : html`${at('auth.switch.to_login')} <a href="#" data-switch>${at('auth.switch.to_login_link')}</a>`}
          </div>`}
          ${mode === 'login' && showDemoHint(info) ? html`<div class="auth-switch muted" style="font-size:12px">${at('auth.demo')}</div>` : ''}
          <div class="auth-switch">
            <select id="auth-lang" aria-label="${at('auth.language')}" class="lang-switch">
              ${SUPPORTED_LOCALES.map((l) => html`<option value="${l}" ${l === getAdminLocale() ? 'selected' : ''}>${LOCALE_NAMES[l]}</option>`)}
            </select>
          </div>
        </div>
      </div>`;

    const switchLink = $('[data-switch]', container);
    if (switchLink) switchLink.onclick = (e) => {
      e.preventDefault();
      // Geschlossene Registrierung: Link bleibt sichtbar, zeigt aber nur das Sperr-Pop-up
      if (mode === 'login' && info.registration === false && !info.setup) return showBlocked();
      mode = mode === 'login' ? 'register' : 'login';
      draw();
    };

    // Sprache vor der Anmeldung: nur lokal (Vorschlag aus navigator.language); gespeichert wird sie
    // erst bei der Registrierung bzw. später über den Umschalter der Topbar.
    $('#auth-lang', container).onchange = (e) => {
      setAdminLocale(e.target.value);
      draw();
    };

    $('#auth-form', container).onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type=submit]');
      btn.disabled = true;
      const data = Object.fromEntries(new FormData(e.target));
      try {
        const res = await api.post(`/auth/${mode}`, data);
        // Bestätigung per Mail nötig: noch keine Sitzung, nur Hinweis anzeigen
        if (res.verify_required) {
          container.innerHTML = String(html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>
            <h2>${at('auth.verify.sent_title')}</h2><p>${at('auth.verify.sent')}</p>
            <p><a class="btn" href="#/" id="verify-back">${at('auth.verify.to_login')}</a></p></div></div>`);
          $('#verify-back', container).onclick = (ev) => { ev.preventDefault(); draw(); };
          return;
        }
        if (mode === 'login' && res.user?.locale) setAdminLocale(res.user.locale);
        toast(at(mode === 'login' ? 'auth.toast.welcome_back' : 'auth.toast.registered'), 'success');
        // Neues Konto übernimmt die auf der Anmeldeseite gewählte Sprache
        if (mode === 'register' && getAdminLocale() !== 'de') {
          await api.put('/settings/profile', { locale: getAdminLocale() }).catch(() => {});
        }
        onSuccess(res.user);
      } catch (err) {
        // Aktive Zwei-Faktor-Anmeldung: Code-Feld einblenden und mit Code erneut absenden
        if (mode === 'login' && err.data && err.data.totp_required && !e.target.querySelector('[name=totp]')) {
          const field = document.createElement('div');
          field.className = 'field';
          field.innerHTML = String(html`<label>${at('auth.field.totp')}</label><input name="totp" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required>`);
          btn.before(field);
          field.querySelector('input').focus();
        }
        toast(err.message, 'error');
        btn.disabled = false;
      }
    };
  };
  draw();
  loadInstance().then((/** @type {any} */ d) => {
    info = d || {};
    // Leere Instanz: gleich mit der Ersteinrichtung beginnen, solange noch nichts eingetippt ist
    const form = container.querySelector('#auth-form');
    if (info.setup && mode === 'login' && form && ![...form.querySelectorAll('input')].some((i) => i.value)) {
      mode = 'register';
      draw();
    } else if (mode === 'login' && showDemoHint(info) && form && ![...form.querySelectorAll('input')].some((i) => i.value)) {
      draw();
    }
  });
}

/**
 * Bestätigungslink aus der Registrierungsmail (#/verify/<token>): mit dem Passwort der Registrierung einlösen und
 * angemeldet weiter. Das Passwort stellt sicher, dass nur die Person das Konto aktiviert, die es angelegt hat.
 */
export function renderVerify(container, token) {
  container.innerHTML = String(html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>
    <h2>${at('auth.verify.title')}</h2><p class="muted">${at('auth.verify.password_hint')}</p>
    <form id="verify-form">
      <div class="field"><label>${at('auth.field.password')}</label><input type="password" name="password" required autocomplete="current-password"></div>
      <button class="btn primary" style="width:100%;justify-content:center" type="submit">${at('auth.verify.submit')}</button>
    </form>
    <div class="auth-switch"><a href="#/dashboard">${at('auth.verify.to_login')}</a></div></div></div>`);
  $('#verify-form', container).onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await api.post('/auth/verify', { token, password: new FormData(e.target).get('password') });
      toast(at('auth.verify.ok'), 'success');
      location.hash = '#/dashboard';
      location.reload();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  };
}

/**
 * Link aus der Mail an eine neue Profiladresse (#/email-confirm/<token>): angemeldet per Klick bestätigen. Ohne
 * Anmeldung erst das Login, danach zurück hierher; einlösen kann nur das Konto, das den Wechsel angefordert hat.
 */
export function renderEmailConfirm(container, token) {
  const card = (inner) => {
    container.innerHTML = String(html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>${inner}</div></div>`);
  };
  card(html`<h2>${at('auth.email_confirm.title')}</h2><p class="muted">${at('auth.email_confirm.text')}</p>
    <button class="btn primary" style="width:100%;justify-content:center" id="email-confirm">${at('auth.email_confirm.submit')}</button>
    <div class="auth-switch"><a href="#/dashboard">${at('auth.email_confirm.to_app')}</a></div>`);
  $('#email-confirm', container).onclick = async (e) => {
    const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
    btn.disabled = true;
    try {
      const res = (await api.post('/auth/email/confirm', { token })).data;
      toast(at('auth.email_confirm.ok', { email: res.email }), 'success');
      location.hash = '#/dashboard';
      location.reload();
    } catch (err) {
      if (err.status === 401) {
        renderAuth(container, () => renderEmailConfirm(container, token));
        return;
      }
      toast(err.message, 'error');
      btn.disabled = false;
    }
  };
}
