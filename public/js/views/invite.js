import { api } from '../api.js';
import { $, toast, html } from '../ui.js';
import { at } from '../i18n/admin.js';
import { renderAuth } from './auth.js';
import '../i18n/locales/invite.js';
import '../i18n/locales/settings.js';

/** Role name in the interface language (known roles from the dictionary, otherwise the server's label). */
function roleName(info) {
  return ['owner', 'admin', 'member', 'accountant', 'viewer'].includes(info.role) ? at(`settings.role.${info.role}`) : info.role_label;
}

/**
 * New address without an account: create an account with one's own password through the invitation. The address is
 * fixed
 * (from the invitation); whoever already has an account signs in instead.
 */
function renderRegister(container, token, preview, card) {
  card(html`<h2>${at('invite.title')}</h2>
    <p>${at('invite.text', { company: preview.company_name, role: roleName(preview) })}</p>
    <p class="muted">${at('invite.register_intro')}</p>
    <form id="invite-register">
      <div class="field"><label>${at('common.field.email')}</label><input type="email" value="${preview.email}" readonly autocomplete="username"></div>
      <div class="field"><label>${at('common.field.name')}</label><input name="name" autocomplete="name"></div>
      <div class="field"><label>${at('invite.password')}</label><input type="password" name="password" minlength="8" required autocomplete="new-password"></div>
      <button class="btn primary" style="width:100%;justify-content:center" type="submit">${at('invite.register_submit')}</button>
    </form>
    <div class="auth-switch"><a href="#" id="invite-login">${at('invite.have_account')}</a></div>`);
  $('#invite-login', container).onclick = (ev) => {
    ev.preventDefault();
    renderAuth(container, () => renderInvite(container, token));
  };
  $('#invite-register', container).onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const form = new FormData(e.target);
      const res = (await api.post('/auth/invite/register', { token, name: form.get('name'), password: form.get('password') })).data;
      toast(at('invite.accepted', { company: res.company_name }), 'success');
      location.hash = '#/dashboard';
      location.reload();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  };
}

/**
 * Accept a team invitation (#/invite/<token>). Also works for accounts without a company of their own. Without a
 * sign-in: if there is no account for the invited address yet, the person creates it here; otherwise first the login,
 * then
 * back here. Only the invited account can accept (checked by the server).
 */
export async function renderInvite(container, token) {
  const card = (inner) => {
    container.innerHTML = html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>${inner}</div></div>`;
  };
  // Without a sign-in go straight to the preview: `/auth/me?optional=1` answers without a 401, the console stays clean
  let signedIn = true;
  try {
    signedIn = !!(await api.get('/auth/me?optional=1')).user;
  } catch (_) {
    /* unclear: decide via /invite/info as before */
  }
  let info;
  try {
    if (!signedIn) throw Object.assign(new Error('Nicht angemeldet'), { status: 401 });
    info = (await api.post('/auth/invite/info', { token })).data;
  } catch (e) {
    if (e.status === 401) {
      let preview;
      try {
        // optional=1: an invalid link comes as { data: null, error } instead of a 404 (clean console)
        const res = await api.post('/auth/invite/preview?optional=1', { token });
        if (!res.data) throw new Error(res.error, { cause: e });
        preview = res.data;
      } catch (pe) {
        card(html`<h2>${at('invite.title')}</h2><p class="muted">${pe.message}</p>
          <p><a class="btn" href="#/dashboard">${at('invite.to_app')}</a></p>`);
        return;
      }
      if (!preview.account_exists) renderRegister(container, token, preview, card);
      else renderAuth(container, () => renderInvite(container, token));
      return;
    }
    card(html`<h2>${at('invite.title')}</h2><p class="muted">${e.message}</p>
      <p><a class="btn" href="#/dashboard">${at('invite.to_app')}</a></p>`);
    return;
  }
  const role = roleName(info);
  card(html`<h2>${at('invite.title')}</h2>
    <p>${at('invite.text', { company: info.company_name, role })}</p>
    <p class="muted" style="font-size:12px">${at('invite.hint')}</p>
    <div class="flex" style="gap:8px;margin-top:16px">
      <button class="btn primary" id="invite-accept">${at('invite.accept')}</button>
      <a class="btn" href="#/dashboard">${at('invite.later')}</a>
    </div>`);
  $('#invite-accept', container).onclick = async () => {
    try {
      const res = (await api.post('/auth/invite/accept', { token })).data;
      await api.post(`/companies/${res.company_id}/switch`);
      toast(at('invite.accepted', { company: res.company_name }), 'success');
      location.hash = '#/dashboard';
      location.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
}
