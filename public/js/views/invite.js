import { api } from '../api.js';
import { $, toast, html } from '../ui.js';
import { at } from '../i18n/admin.js';
import { renderAuth } from './auth.js';
import '../i18n/locales/invite.js';
import '../i18n/locales/settings.js';

/** Rollenname in der Oberflächensprache (bekannte Rollen aus dem Wörterbuch, sonst die Server-Bezeichnung). */
function roleName(info) {
  return ['owner', 'admin', 'member', 'accountant', 'viewer'].includes(info.role) ? at(`settings.role.${info.role}`) : info.role_label;
}

/**
 * Neue Adresse ohne Konto: Konto mit eigenem Passwort über die Einladung anlegen. Die Adresse steht fest (aus der
 * Einladung); wer schon ein Konto hat, meldet sich stattdessen an.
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
 * Team-Einladung annehmen (#/invite/<token>). Funktioniert auch für Konten ohne eigene Firma. Ohne Anmeldung: Gibt
 * es für die eingeladene Adresse noch kein Konto, legt die Person es hier an; sonst erst das Login, danach zurück
 * hierher. Annehmen kann nur das eingeladene Konto (prüft der Server).
 */
export async function renderInvite(container, token) {
  const card = (inner) => {
    container.innerHTML = html`<div class="auth-wrap"><div class="auth-card"><div class="brand"><span class="logo" aria-hidden="true"></span> Belegbaum</div>${inner}</div></div>`;
  };
  // Ohne Anmeldung gleich zur Vorschau: `/auth/me?optional=1` antwortet ohne 401, die Konsole bleibt sauber
  let signedIn = true;
  try {
    signedIn = !!(await api.get('/auth/me?optional=1')).user;
  } catch (_) {
    /* unklar: wie bisher über /invite/info entscheiden */
  }
  let info;
  try {
    if (!signedIn) throw Object.assign(new Error('Nicht angemeldet'), { status: 401 });
    info = (await api.post('/auth/invite/info', { token })).data;
  } catch (e) {
    if (e.status === 401) {
      let preview;
      try {
        // optional=1: ein ungültiger Link kommt als { data: null, error } statt als 404 (saubere Konsole)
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
