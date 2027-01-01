import { api } from '../api.js';
import { $, toast, html } from '../ui.js';
import { loadInstance, forgetInstance, showBlocked } from '../instance.js';
import { at, getAdminLocale, setAdminLocale, SUPPORTED_LOCALES, LOCALE_NAMES } from '../i18n/admin.js';
import { passkeysUsable, passkeyCancelled, signInWithPasskey } from '../passkeys.js';
import '../i18n/locales/auth.js';

// Show the demo credentials (npm run seed) only in local development, never on a public instance.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
// Name the demo access only if the account exists (`npm run seed`) and the page runs locally
const showDemoHint = (/** @type {any} */ info) => !!info.demo && LOCAL_HOSTS.includes(window.location.hostname);

// The session cookie only survives HTTPS or this computer; over a plain network address the sign-in would succeed and
// then show the sign-in page again. The form is locked instead and says why.
const needsHttps = (/** @type {any} */ info) => !!info.https_required && !window.isSecureContext;

// Registration and first setup come from /api/instance: if registration is closed, the link stays visible and opens the
// blocked pop-up; if the instance is still empty (`setup`), the form starts with the first setup.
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
          <p class="muted">${at(setup ? 'auth.setup.intro' : mode === 'register' && info.first_account ? 'auth.first.intro' : mode === 'login' ? 'auth.intro.login' : 'auth.intro.register')}</p>
          ${needsHttps(info) ? html`<div class="need-note" role="alert"><strong>${at('auth.https.title')}</strong> ${at('auth.https.text')}</div>` : ''}
          <form id="auth-form">
            ${mode === 'register' ? html`
              <div class="field"><label>${at('auth.field.name')}</label><input name="name" placeholder="${at('auth.field.name_ph')}" required></div>
              <div class="field"><label>${at('auth.field.company')}</label><input name="company_name" placeholder="${at('auth.field.company_ph')}"></div>` : ''}
            <div class="field"><label>${at('auth.field.email')}</label><input type="email" name="email" placeholder="${at('auth.field.email_ph')}" required autocomplete="username"></div>
            <div class="field"><label>${at('auth.field.password')}</label><input type="password" name="password" placeholder="••••••••" required ${mode === 'register' ? html`minlength="8" autocomplete="new-password" aria-describedby="auth-password-hint"` : html`autocomplete="current-password"`}>
              ${mode === 'register' ? html`<small class="muted" id="auth-password-hint">${at('auth.field.password_hint')}</small>` : ''}</div>
            ${setup ? html`<div class="field"><label>${at('auth.setup.code')}</label><input name="setup_code" required autocomplete="off" spellcheck="false">
              <small class="muted">${at('auth.setup.code_hint')}</small></div>` : ''}
            <button class="btn primary" style="width:100%;justify-content:center" type="submit" ${needsHttps(info) ? 'disabled' : ''}>${at(mode === 'login' ? 'auth.submit.login' : 'auth.submit.register')}</button>
            ${mode === 'login' ? html`<button type="button" class="btn auth-passkey" id="auth-passkey" ${passkeysUsable(info.passkey_origin) ? '' : 'hidden'}>${at('auth.passkey.submit')}</button>` : ''}
          </form>
          ${setup ? '' : html`<div class="auth-switch">
            ${mode === 'login'
              ? html`${at('auth.switch.to_register')} <a href="#" data-switch>${at('auth.switch.to_register_link')}</a>`
              : html`${at('auth.switch.to_login')} <a href="#" data-switch>${at('auth.switch.to_login_link')}</a>`}
          </div>`}
          ${mode === 'login' && info.password_reset ? html`<div class="auth-switch"><a href="#/password-forgot" id="auth-forgot">${at('auth.forgot.link')}</a></div>` : ''}
          ${mode === 'login' && showDemoHint(info) ? html`<div class="auth-switch"><button type="button" class="btn sm" id="auth-demo">${at('auth.demo_fill')}</button></div>` : ''}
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
      // Registration closed: the link stays visible but only shows the blocked pop-up
      if (mode === 'login' && info.registration === false && !info.setup) return showBlocked();
      mode = mode === 'login' ? 'register' : 'login';
      draw();
    };

    // Language before the sign-in: local only (suggestion from navigator.language); it is saved
    // only at registration or later via the switch in the top bar.
    $('#auth-lang', container).onchange = (e) => {
      setAdminLocale(e.target.value);
      draw();
    };

    // Demo access (local only, see showDemoHint): fills in the fields, the sign-in happens only with the button
    const demoBtn = $('#auth-demo', container);
    if (demoBtn) demoBtn.onclick = () => {
      const f = /** @type {HTMLFormElement} */ ($('#auth-form', container));
      /** @type {HTMLInputElement} */ (f.elements.namedItem('email')).value = 'demo@example.org';
      /** @type {HTMLInputElement} */ (f.elements.namedItem('password')).value = 'demo1234';
      /** @type {HTMLButtonElement} */ (f.querySelector('button[type=submit]')).focus();
    };
    const passkeyBtn = /** @type {HTMLButtonElement | null} */ ($('#auth-passkey', container));
    if (passkeyBtn) passkeyBtn.onclick = async () => {
      passkeyBtn.disabled = true;
      try {
        const user = await signInWithPasskey();
        if (user.locale) setAdminLocale(user.locale);
        toast(at('auth.toast.welcome_back'), 'success');
        onSuccess(user);
      } catch (err) {
        if (passkeyCancelled(err)) toast(at('auth.passkey.cancelled'));
        else toast(err.message, 'error');
        passkeyBtn.disabled = false;
      }
    };
    $('#auth-form', container).onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type=submit]');
      btn.disabled = true;
      const data = Object.fromEntries(new FormData(e.target));
      try {
        const res = await api.post(`/auth/${mode}`, data);
        if (mode === 'register') {
          forgetInstance(); // it is no longer empty: signing out leads to the sign-in
          info = { ...info, setup: false, first_account: false };
        }
        // Confirmation by mail needed: no session yet, only show a note
        if (res.verify_required) {
          container.innerHTML = String(html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>
            <h2>${at('auth.verify.sent_title')}</h2><p>${at('auth.verify.sent')}</p>
            <p><a class="btn" href="#/" id="verify-back">${at('auth.verify.to_login')}</a></p></div></div>`);
          $('#verify-back', container).onclick = (ev) => { ev.preventDefault(); mode = 'login'; draw(); };
          return;
        }
        if (mode === 'login' && res.user?.locale) setAdminLocale(res.user.locale);
        toast(at(mode === 'login' ? 'auth.toast.welcome_back' : 'auth.toast.registered'), 'success');
        // A new account takes over the language selected on the sign-in page
        if (mode === 'register' && getAdminLocale() !== 'de') {
          await api.put('/settings/profile', { locale: getAdminLocale() }).catch(() => {});
        }
        onSuccess(res.user);
      } catch (err) {
        // Active two-factor sign-in: show the code field and submit again with the code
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
    if (needsHttps(info)) return draw();
    // Without redrawing the form: a password manager may already have filled it in
    const passkeyBtn = container.querySelector('#auth-passkey');
    if (passkeyBtn) passkeyBtn.hidden = !passkeysUsable(info.passkey_origin);
    // Empty instance: begin with the first setup right away, as long as nothing has been typed yet
    const form = container.querySelector('#auth-form');
    if ((info.setup || info.first_account) && mode === 'login' && form && ![...form.querySelectorAll('input')].some((i) => i.value)) {
      mode = 'register';
      draw();
    } else if (mode === 'login' && (showDemoHint(info) || info.password_reset) && form && ![...form.querySelectorAll('input')].some((i) => i.value)) {
      draw();
    }
  });
}

/**
 * Confirmation link from the registration mail (#/verify/<token>): redeem it with the password from the registration
 * and continue signed in. The password makes sure that only the person who created the account activates it.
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
 * Link from the mail to a new profile address (#/email-confirm/<token>): confirm with a click while signed in. Without
 * a sign-in first the login, then back here; only the account that requested the change can redeem it.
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

/** Header of every card before the sign-in (logo and name). */
const authCard = (container, inner) => {
  container.innerHTML = String(html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>${inner}</div></div>`);
};

/**
 * Forgot password (#/password-forgot): enter the address, the link comes by mail. The server answers the same for known
 * and unknown addresses; the page therefore only says that a mail will come if the account exists.
 */
export function renderPasswordForgot(container) {
  authCard(container, html`<h2>${at('auth.forgot.title')}</h2><p class="muted">${at('auth.forgot.intro')}</p>
    <form id="forgot-form">
      <div class="field"><label>${at('auth.field.email')}</label><input type="email" name="email" placeholder="${at('auth.field.email_ph')}" required autocomplete="username"></div>
      <button class="btn primary" style="width:100%;justify-content:center" type="submit">${at('auth.forgot.submit')}</button>
    </form>
    <div class="auth-switch"><a href="#/dashboard">${at('auth.verify.to_login')}</a></div>`);
  $('#forgot-form', container).onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await api.post('/auth/password/forgot', { email: new FormData(e.target).get('email') });
      authCard(container, html`<h2>${at('auth.forgot.sent_title')}</h2><p>${at('auth.forgot.sent')}</p>
        <p><a class="btn" href="#/dashboard">${at('auth.verify.to_login')}</a></p>`);
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  };
}

/**
 * Link from the mail "Passwort zurücksetzen" (#/password-reset/<token>): enter a new password twice. After that all
 * sessions have ended and a new sign-in is needed (with a two-factor code if set up).
 */
export function renderPasswordReset(container, token) {
  authCard(container, html`<h2>${at('auth.reset.title')}</h2><p class="muted">${at('auth.reset.intro')}</p>
    <form id="reset-form">
      <div class="field"><label>${at('auth.reset.password')}</label><input type="password" name="password" required minlength="8" autocomplete="new-password"></div>
      <div class="field"><label>${at('auth.reset.repeat')}</label><input type="password" name="repeat" required minlength="8" autocomplete="new-password"></div>
      <button class="btn primary" style="width:100%;justify-content:center" type="submit">${at('auth.reset.submit')}</button>
    </form>
    <div class="auth-switch"><a href="#/password-forgot">${at('auth.reset.new_link')}</a></div>`);
  $('#reset-form', container).onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    const data = new FormData(e.target);
    if (data.get('password') !== data.get('repeat')) {
      toast(at('auth.reset.mismatch'), 'error');
      return;
    }
    btn.disabled = true;
    try {
      await api.post('/auth/password/reset', { token, password: data.get('password') });
      authCard(container, html`<h2>${at('auth.reset.done_title')}</h2><p>${at('auth.reset.done')}</p>
        <p><a class="btn primary" href="#/dashboard" id="reset-login">${at('auth.verify.to_login')}</a></p>`);
      // The old session has ended: reload the page so that the sign-in appears
      $('#reset-login', container).onclick = (ev) => {
        ev.preventDefault();
        location.hash = '#/dashboard';
        location.reload();
      };
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  };
}
