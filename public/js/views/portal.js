import { api } from '../api.js';
import { $, $$, html, raw, money, unitPrice, number, date, dateRange, statusBadge, toast, formToObject, quoteAcceptable, icon, labelStackTables, wireDrawer } from '../ui.js';
import { t, setLocale } from '../i18n.js';
import { totalRows, withoutVat } from './public.js';

// Portal branding of the company: take only checked values into style/attributes
const safeColor = (c) => (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(c || '')) ? String(c) : '');
const safeLogo = (l) => {
  const v = String(l || '');
  return /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v) || /^https:\/\/[^\s"'<>]+$/i.test(v) ? v : '';
};
/** Payment method in the client's language; an unknown value stays as it is. */
const methodName = (method) => {
  const key = `method_${method}`;
  const text = t(key);
  return text === key ? method : text;
};
const brandStyle = (company) => {
  const c = safeColor(company && company.brand_color);
  return c ? html` style="--primary:${c};--primary-dark:${c}"` : '';
};
const brandMark = (company) => {
  const logo = safeLogo(company && company.logo);
  return logo
    ? html`<img src="${logo}" alt="${(company && company.name) || ''}" style="height:36px;max-width:150px;object-fit:contain;border-radius:6px">`
    : raw('<span class="logo" aria-hidden="true"></span>');
};

export async function renderPortal(container, query = {}, path = '/portal') {
  container.className = '';
  document.title = 'Kundenportal · Belegbaum';

  const state = { me: null, tab: 'dashboard', invoice: null, quote: null, draw: 0 };

  // One-time link from the email: #/portal/invite/<token> or #/portal/magic/<token>
  const linkMatch = /^\/portal\/(invite|magic)\/([A-Za-z0-9_-]+)$/.exec(path);

  /** After signing in by link: remove the token from the address bar (without routing again). */
  const leaveLinkPage = async () => {
    try {
      history.replaceState(null, '', '#/portal');
    } catch (_) {
      /* without the History API the address stays */
    }
    await boot();
  };

  /**
   * Sign-in card; with `company` (from the one-time link) in the company's design, otherwise neutral. `inner` is an
   * `html`
   * result. All values in the portal go through the `html` tag (escaped automatically).
   */
  const authCard = (inner, company = null) => html`
      <div class="auth-wrap"${brandStyle(company)}>
        <div class="auth-card">
          <div class="brand">${brandMark(company)} ${t('portal')}</div>
          ${company && company.name ? html`<div class="muted" style="margin:-2px 0 10px;font-weight:600">${company.name}</div>` : ''}
          ${company && company.portal_welcome ? html`<p style="margin:0 0 10px">${company.portal_welcome}</p>` : ''}
          ${inner}
        </div>
      </div>`;

  // Ask for the two-factor code and repeat the request with `code`
  const drawTotp = (send, company = null) => {
    container.innerHTML = authCard(html`
          <p class="muted">${t('totp_intro')}</p>
          <form id="portal-totp">
            <div class="field"><label>${t('totp_code')}</label><input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus></div>
            <button class="btn primary" style="width:100%;justify-content:center" type="submit">${t('confirm')}</button>
          </form>
          <div class="auth-switch"><a href="#/portal" data-back>← ${t('back_to_login')}</a></div>`, company);
    $('[data-back]', container).onclick = (e) => {
      e.preventDefault();
      history.replaceState(null, '', '#/portal');
      drawLogin();
    };
    $('#portal-totp', container).onsubmit = async (e) => {
      e.preventDefault();
      try {
        await send(formToObject(e.target).code.replace(/\s/g, ''));
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  };

  /** Evaluate the login step: company selection, second factor or signed in. */
  const afterLogin = async (creds, res) => {
    if (res.choose) return drawChooser(creds, res.choose);
    if (res.totp_required) {
      return drawTotp(async (code) => {
        await api.post('/portal/login', { ...creds, code });
        await boot();
      });
    }
    await boot();
  };

  const boot = async () => {
    try {
      const res = await api.get('/portal/me');
      state.me = res;
      setLocale(res.company && res.company.locale);
      drawApp();
    } catch (_) {
      drawLogin();
    }
  };

  const drawLogin = () => {
    container.innerHTML = html`
      <div class="auth-wrap">
        <div class="auth-card">
          <div class="brand"><span class="logo" aria-hidden="true"></span> ${t('portal')}</div>
          <p class="muted">${t('portal_intro')}</p>
          <form id="portal-login">
            <div class="field"><label>${t('email')}</label><input type="email" name="email" required></div>
            <div class="field"><label>${t('password')}</label><input type="password" name="password" required></div>
            <button class="btn primary" style="width:100%;justify-content:center" type="submit">${t('sign_in')}</button>
          </form>
          <div class="auth-switch"><a href="#/portal" id="portal-magic-open">${t('magic_link_request')}</a></div>
          <div class="auth-switch muted" style="font-size:12px">${t('access_note')}</div>
        </div>
      </div>`;
    $('#portal-magic-open', container).onclick = (e) => {
      e.preventDefault();
      drawMagicRequest($('#portal-login [name=email]', container).value);
    };
    $('#portal-login', container).onsubmit = async (e) => {
      e.preventDefault();
      const creds = formToObject(e.target);
      try {
        await afterLogin(creds, await api.post('/portal/login', creds));
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  };

  // Request a sign-in link: the answer is always the same (no statement on whether access exists)
  const drawMagicRequest = (email = '') => {
    container.innerHTML = authCard(html`
          <p class="muted">${t('magic_link_intro')}</p>
          <form id="portal-magic">
            <div class="field"><label>${t('email')}</label><input type="email" name="email" required value="${email}"></div>
            <button class="btn primary" style="width:100%;justify-content:center" type="submit">${t('send_link')}</button>
          </form>
          <div class="auth-switch"><a href="#/portal" data-back>← ${t('back_to_login')}</a></div>`);
    $('[data-back]', container).onclick = (e) => {
      e.preventDefault();
      drawLogin();
    };
    $('#portal-magic', container).onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api.post('/portal/magic-link/request', formToObject(e.target));
        $('#portal-magic', container).outerHTML = html`<div class="card card-pad soft"><p class="mb-0">${t('magic_link_sent')}</p></div>`;
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  };

  const drawLinkInvalid = () => {
    container.innerHTML = authCard(html`
          <p>${t('link_invalid')}</p>
          <button class="btn primary" style="width:100%;justify-content:center" id="portal-new-link">${t('magic_link_request')}</button>
          <div class="auth-switch"><a href="#/portal" data-back>← ${t('back_to_login')}</a></div>`);
    $('#portal-new-link', container).onclick = () => drawMagicRequest();
    $('[data-back]', container).onclick = (e) => {
      e.preventDefault();
      history.replaceState(null, '', '#/portal');
      drawLogin();
    };
  };

  /**
   * The link could not be checked (rate limit, maintenance, network): do not report it as "invalid" – otherwise the
   * client requests a new link unnecessarily –, but let them try again.
   */
  const drawLinkRetry = (kind, token, err) => {
    container.innerHTML = authCard(html`
          <p>${err && err.status === 429 ? t('too_many_requests') : t('link_check_failed')}</p>
          <button class="btn primary" style="width:100%;justify-content:center" id="portal-link-retry">${t('retry')}</button>
          <div class="auth-switch"><a href="#/portal" data-back>← ${t('back_to_login')}</a></div>`);
    $('#portal-link-retry', container).onclick = () => drawLinkPage(kind, token);
    $('[data-back]', container).onclick = (e) => {
      e.preventDefault();
      history.replaceState(null, '', '#/portal');
      drawLogin();
    };
  };

  /**
   * Page for one-time links. Redeemed only by a click (POST) – link scanners in mail programs
   * only fetch the page and thus do not use up the link.
   */
  const drawLinkPage = async (kind, token) => {
    let info;
    try {
      info = (await api.post('/portal/link-info', { token, purpose: kind })).data;
    } catch (err) {
      // Only 400 means "invalid or expired" (server: LINK_INVALID)
      return err && err.status === 400 ? drawLinkInvalid() : drawLinkRetry(kind, token, err);
    }
    const company = info.company || {};
    setLocale(company.locale);
    const invite = kind === 'invite';
    container.innerHTML = authCard(html`
          <h2 style="font-size:17px;margin:4px 0 8px">${invite ? t('invite_title') : t('magic_link_title')}</h2>
          <p class="muted">${invite ? t('invite_intro', { company: company.name, email: info.client.email }) : t('magic_link_confirm', { company: company.name })}</p>
          <form id="portal-link-form">
            ${invite ? html`
            <div class="field"><label>${t('new_password')}</label><input type="password" name="password" minlength="8" required autocomplete="new-password" placeholder="${t('password_min')}"></div>
            <div class="field"><label>${t('repeat_password')}</label><input type="password" name="password2" minlength="8" required autocomplete="new-password"></div>` : ''}
            ${info.totp_required ? html`<div class="field"><label>${t('totp_code')}</label><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></div>` : ''}
            <button class="btn primary" style="width:100%;justify-content:center" type="submit">${invite ? t('set_password_sign_in') : t('sign_in')}</button>
          </form>`, company);
    $('#portal-link-form', container).onsubmit = async (e) => {
      e.preventDefault();
      const f = formToObject(e.target);
      if (invite && f.password !== f.password2) return toast(t('passwords_mismatch'), 'error');
      try {
        const code = f.code ? String(f.code).replace(/\s/g, '') : undefined;
        const res = invite
          ? await api.post('/portal/invite/accept', { token, password: f.password, code })
          : await api.post('/portal/magic-link/consume', { token, code });
        if (res.totp_required) return toast(t('totp_intro'), 'error');
        await leaveLinkPage();
      } catch (err) {
        if (err.status === 400 && !invite) return drawLinkInvalid();
        toast(err.status === 429 ? t('too_many_requests') : err.message, 'error');
      }
    };
  };

  // Same email at several companies: select the company, then sign in with client_id
  const drawChooser = (creds, options) => {
    container.innerHTML = html`
      <div class="auth-wrap">
        <div class="auth-card">
          <div class="brand"><span class="logo" aria-hidden="true"></span> ${t('portal')}</div>
          <p class="muted">${t('choose_company_intro')}</p>
          <div id="portal-choose">
            ${options
              .map(
                (o) => html`<button class="btn" style="width:100%;justify-content:space-between;margin-bottom:8px" data-client="${o.client_id}">
                  <strong>${o.company_name}</strong><span class="muted">${o.client_name}</span></button>`
              )}
          </div>
          <div class="auth-switch"><a href="#/portal" id="portal-choose-back">← ${t('back_to_login')}</a></div>
        </div>
      </div>`;
    $$('[data-client]', container).forEach((b) => {
      b.onclick = async () => {
        try {
          const picked = { ...creds, client_id: Number(b.dataset.client) };
          await afterLogin(picked, await api.post('/portal/login', picked));
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
    $('#portal-choose-back', container).onclick = (e) => {
      e.preventDefault();
      drawLogin();
    };
  };

  const drawApp = async () => {
    container.innerHTML = html`
      <div class="layout"${brandStyle(state.me.company)}>
        <aside class="sidebar" id="portal-sidebar">
          <div class="brand">${brandMark(state.me.company)} ${t('portal')}</div>
          <nav class="nav">
            <a href="#/portal" data-tab="dashboard"><span class="ic">${icon('dashboard')}</span> ${t('overview')}</a>
            <a href="#/portal" data-tab="invoices"><span class="ic">${icon('invoice')}</span> ${t('invoices')}</a>
            <a href="#/portal" data-tab="quotes"><span class="ic">${icon('quote')}</span> ${t('quotes')}</a>
            <a href="#/portal" data-tab="payments"><span class="ic">${icon('coin')}</span> ${t('payments')}</a>
            <a href="#/portal" data-tab="profile"><span class="ic">${icon('user')}</span> ${t('my_data')}</a>
          </nav>
          <div class="foot">
            <div class="who">${state.me.client.name}</div>
            <div class="who-sub">${state.me.client.email || ''}</div>
            <button class="btn ghost sm" id="portal-logout">${t('logout')}</button>
          </div>
        </aside>
        <div class="main">
          <header class="topbar">
            <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="portal-sidebar" aria-label="${t('menu')}">${icon('menu')}</button>
            <h1 id="portal-title">${t('overview')}</h1>
            <span class="chip">${state.me.company.name}</span></header>
          <main class="content" id="portal-view"></main>
        </div>
      </div>`;
    $('#portal-logout', container).onclick = async () => {
      await api.post('/portal/logout');
      // Back to the portal sign-in without a hashchange (location.hash = '' led to the administration sign-in)
      history.replaceState(null, '', '#/portal');
      drawLogin();
    };
    wireDrawer($('.layout', container));
    // Tables become cards on phones, no matter when a tab redraws
    const view = $('#portal-view', container);
    new MutationObserver(() => labelStackTables(view)).observe(view, { childList: true, subtree: true });
    const markTab = () => $$('[data-tab]', container).forEach((x) => {
      const current = x.dataset.tab === state.tab;
      x.classList.toggle('active', current);
      if (current) x.setAttribute('aria-current', 'page');
      else x.removeAttribute('aria-current');
    });
    $$('[data-tab]', container).forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault(); // tabs have no address of their own
        state.tab = a.dataset.tab;
        markTab();
        drawTab();
      };
    });
    markTab();

    // Process the return from an online payment (new flow with payment attempts)
    if (query.pay === 'success') {
      toast(t('payment_success'), 'success');
    } else if (query.pay === 'pending') {
      toast(t('payment_pending'), 'info');
    } else if (query.pay === 'failed') {
      toast(t('payment_failed'), 'error');
    } else if (query.pay === 'cancel') {
      toast(t('payment_cancelled'), 'error');
    }
    // Compatibility: Stripe sessions started before payment attempts existed
    // Only a number as the invoice ID: path parts from the fragment ("../", "?") would otherwise hit another endpoint
    if (query.stripe === 'success' && /^\d+$/.test(String(query.invoice || ''))) {
      try {
        await api.post(`/portal/invoices/${query.invoice}/confirm`, { session_id: query.session_id });
        toast(t('payment_success'), 'success');
      } catch (e) {
        toast(e.message, 'error');
      }
    } else if (query.stripe === 'cancel') {
      toast(t('payment_cancelled'), 'error');
    }
    await drawTab();
  };

  const drawTab = async () => {
    const view = $('#portal-view', container);
    const titles = {
      dashboard: t('overview'),
      invoices: t('invoices'),
      quotes: t('quotes'),
      payments: t('payments'),
      profile: t('my_data'),
    };
    $('#portal-title', container).textContent = titles[state.tab];
    view.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    // Fast tab change: discard answers of an older call (they would otherwise overwrite the new tab)
    const draw = ++state.draw;
    const stale = () => draw !== state.draw;
    const cur = state.me.company.currency;

    if (state.tab === 'dashboard') {
      const s = (await api.get('/portal/summary')).data;
      if (stale()) return;
      // Documents whose exchange rate is missing are not in the sums: name them in their own currency
      const sums = (field) => [money(s[field], cur), ...(s.without_rate || []).filter((r) => r[field]).map((r) => money(r[field], r.currency))]
        .filter((_, i, all) => i || all.length === 1 || s[field]).map((x) => html`<div class="value">${x}</div>`);
      view.innerHTML = html`
        ${state.me.company.portal_welcome ? html`<div class="card card-pad mb-0"><p style="margin:0">${state.me.company.portal_welcome}</p></div>` : ''}
        <div class="grid cols-3 mt-16">
          <div class="card kpi warning"><div class="label">${t('open_amount')}</div>${sums('open')}</div>
          <div class="card kpi success"><div class="label">${t('paid')}</div>${sums('paid')}</div>
          <div class="card kpi"><div class="label">${t('invoices')}</div><div class="value">${s.invoice_count}</div></div>
        </div>`;
    } else if (state.tab === 'invoices') {
      const rows = (await api.get('/portal/invoices')).data;
      // Credit notes are stored with positive amounts and count negative, as in the overview
      const signed = (doc, amount) => (doc.invoice_type === 'credit' ? 0 - amount : amount);
      if (stale()) return;
      view.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${t('no')}</th><th>${t('date')}</th><th>${t('service_date')}</th><th>${t('due_date')}</th><th>${t('status')}</th><th class="num">${t('total')}</th><th class="num">${t('balance')}</th><th></th></tr></thead>
        <tbody>${rows.length ? rows.map((i) => html`<tr>
          <td><strong>${i.number}</strong></td><td>${date(i.invoice_date)}</td><td>${i.service_from ? dateRange(i.service_from, i.service_to) : '–'}</td><td>${date(i.due_date)}</td>
          <td>${raw(statusBadge(i.effective_status))}</td>
          <td class="num">${money(signed(i, i.total), i.currency || cur)}</td><td class="num">${money(signed(i, i.balance), i.currency || cur)}</td>
          <td class="right">${i.is_legacy ? '' : html`<button class="btn ghost sm" data-pdf="${i.id}">${icon('download', 'PDF')}</button>`}${i.payable > 0 ? html`<button class="btn primary sm" data-pay="${i.id}">${t('pay')}${i.payable < i.balance ? ` (${money(i.payable, i.currency || cur)})` : ''}</button>` : ''}</td>
        </tr>`) : html`<tr><td colspan="8" class="muted">${t('no_invoices')}</td></tr>`}</tbody>
      </table></div></div>`;
      $$('[data-pdf]', view).forEach((b) => (b.onclick = () => download(`/portal/invoices/${b.dataset.pdf}/pdf`, `rechnung-${b.dataset.pdf}.pdf`)));
      $$('[data-pay]', view).forEach((b) => (b.onclick = () => payInvoice(b.dataset.pay)));
    } else if (state.tab === 'quotes') {
      const rows = (await api.get('/portal/quotes')).data;
      if (stale()) return;
      view.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${t('no')}</th><th>${t('date')}</th><th>${t('valid_until_col')}</th><th>${t('status')}</th><th class="num">${t('sum')}</th><th></th></tr></thead>
        <tbody>${rows.length ? rows.map((q) => html`<tr>
          <td><strong>${q.number}</strong></td><td>${date(q.quote_date)}</td><td>${date(q.valid_until)}</td>
          <td>${raw(statusBadge(q.status))}</td><td class="num">${money(q.total, q.currency || cur)}</td>
          <td class="right"><button class="btn ghost sm" data-pdf="${q.id}">${icon('download', 'PDF')}</button><button class="btn sm" data-q="${q.id}">${t('details')}</button></td>
        </tr>`) : html`<tr><td colspan="6" class="muted">${t('no_quotes')}</td></tr>`}</tbody>
      </table></div></div>`;
      $$('[data-pdf]', view).forEach((b) => (b.onclick = () => download(`/portal/quotes/${b.dataset.pdf}/pdf`, `angebot-${b.dataset.pdf}.pdf`)));
      $$('[data-q]', view).forEach((b) => (b.onclick = () => openQuote(b.dataset.q)));
    } else if (state.tab === 'payments') {
      const rows = (await api.get('/portal/payments')).data;
      if (stale()) return;
      view.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${t('no')}</th><th>${t('date')}</th><th>${t('invoices')}</th><th class="num">${t('amount')}</th><th>${t('method')}</th></tr></thead>
        <tbody>${rows.length ? rows.map((p) => html`<tr><td class="stack-title">${p.number}</td><td>${date(p.payment_date)}</td><td>${p.invoice_number || '–'}</td><td class="num">${money(p.amount, cur)}${p.cash_discount > 0 ? html`<div class="muted">${t('cash_discount')} ${money(p.cash_discount, cur)}</div>` : ''}</td><td>${methodName(p.method)}</td></tr>`) : html`<tr><td colspan="5" class="muted">${t('no_payments')}</td></tr>`}</tbody>
      </table></div></div>`;
    } else {
      const c = state.me.client;
      view.innerHTML = html`<div class="card card-pad" style="max-width:640px">
        <div class="section-title"><h2>${t('my_data')}</h2></div>
        <form id="portal-profile">
          <div class="form-row"><div class="field"><label>${t('company_name')}</label><input name="company" value="${c.name}" disabled></div>
          <div class="field"><label>${t('contact')}</label><input name="contact_name" value="${c.contact_name}"></div></div>
          <div class="form-row"><div class="field"><label>${t('phone')}</label><input name="phone" value="${c.phone}"></div>
          <div class="field"><label>${t('email')}</label><input value="${c.email}" disabled></div></div>
          <div class="field"><label>${t('address')}</label><input name="address1" value="${c.address1}"></div>
          <div class="form-row-3"><div class="field"><label>${t('postal_code')}</label><input name="postal_code" value="${c.postal_code}"></div>
          <div class="field"><label>${t('city')}</label><input name="city" value="${c.city}"></div>
          <div class="field"><label>${t('country')}</label><input name="country" value="${c.country}"></div></div>
          <button class="btn primary" type="submit">${t('save')}</button>
        </form>
      </div>`;
      $('#portal-profile', view).onsubmit = async (e) => {
        e.preventDefault();
        await api.put('/portal/profile', formToObject(e.target));
        toast(t('data_saved'), 'success');
      };
      drawSecurity(view);
    }
  };

  // Security: password, two-factor sign-in, sign out everywhere
  const drawSecurity = (view) => {
    const c = state.me.client;
    view.insertAdjacentHTML(
      'beforeend',
      html`<div class="card card-pad mt-16" style="max-width:640px" id="portal-security">
        <div class="section-title"><h2>${t('security')}</h2></div>
        <form id="portal-password">
          <h3 style="font-size:14px">${c.password_set ? t('change_password') : t('set_password')}</h3>
          <div class="form-row">
            ${c.password_set ? html`<div class="field"><label>${t('current_password')}</label><input type="password" name="current" required autocomplete="current-password"></div>` : ''}
            <div class="field"><label>${t('new_password')}</label><input type="password" name="new" minlength="8" required autocomplete="new-password" placeholder="${t('password_min')}"></div>
            ${c.totp_enabled ? html`<div class="field"><label>${t('totp_code')}</label><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></div>` : ''}
          </div>
          <button class="btn" type="submit">${t('save')}</button>
        </form>
        <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
        <h3 style="font-size:14px">${t('twofa')}</h3>
        <p class="muted">${c.totp_enabled ? t('twofa_on') : t('twofa_off')}</p>
        <div id="portal-2fa">${c.totp_enabled
          ? html`<form id="portal-2fa-disable" class="flex-between"><div class="field" style="flex:1;margin:0"><input type="password" name="secret" required placeholder="${t('code_or_password')}" autocomplete="off"></div>
              <button class="btn" type="submit">${t('twofa_disable')}</button></form>`
          : html`<button class="btn" id="portal-2fa-setup" type="button">${t('twofa_setup')}</button>`}</div>
        <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
        <div class="flex-between"><span class="muted">${t('logout_all_hint')}</span><button class="btn" id="portal-logout-all" type="button">${t('logout_all')}</button></div>
      </div>`
    );
    const refresh = async () => {
      state.me = await api.get('/portal/me');
      drawTab();
    };
    $('#portal-password', view).onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api.post('/portal/password', formToObject(e.target));
        toast(t('password_changed'), 'success');
        await refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const disable = $('#portal-2fa-disable', view);
    if (disable) {
      disable.onsubmit = async (e) => {
        e.preventDefault();
        const v = String(formToObject(e.target).secret || '').trim();
        try {
          await api.post('/portal/2fa/disable', /^\d{6}$/.test(v.replace(/\s/g, '')) ? { code: v.replace(/\s/g, '') } : { password: v });
          toast(t('twofa_disabled_msg'), 'success');
          await refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
    const setup = $('#portal-2fa-setup', view);
    if (setup) {
      setup.onclick = async () => {
        try {
          const d = (await api.post('/portal/2fa/setup')).data;
          $('#portal-2fa', view).innerHTML = html`
            <p>${t('twofa_scan')}</p>
            <img src="${d.qr}" alt="QR" style="width:180px;height:180px;display:block;margin:8px 0">
            <p class="muted" style="font-size:12px">${t('twofa_key')}: <code>${d.secret}</code></p>
            <form id="portal-2fa-enable" class="flex-between"><div class="field" style="flex:1;margin:0"><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required placeholder="${t('totp_code')}"></div>
              <div class="field" style="flex:1;margin:0"><input name="password" type="password" autocomplete="current-password" placeholder="${t('password')}"></div>
              <button class="btn primary" type="submit">${t('twofa_enable')}</button></form>`;
          $('#portal-2fa-enable', view).onsubmit = async (e) => {
            e.preventDefault();
            try {
              const f = formToObject(e.target);
              await api.post('/portal/2fa/enable', { code: String(f.code).replace(/\s/g, ''), password: f.password });
              toast(t('twofa_enabled_msg'), 'success');
              await refresh();
            } catch (err) {
              toast(err.message, 'error');
            }
          };
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
    $('#portal-logout-all', view).onclick = async () => {
      await api.post('/portal/logout-all');
      history.replaceState(null, '', '#/portal');
      drawLogin();
    };
  };

  const payInvoice = async (id) => {
    try {
      const res = (await api.post(`/portal/invoices/${id}/pay`, {})).data;
      if (res.pending) {
        toast(t('payment_pending'), 'info');
        return;
      }
      if (!res.methods || !res.methods.length) {
        toast(t('payment_unavailable'), 'error');
        return;
      }
      if (res.methods.length === 1 && res.methods[0].method === 'bank_transfer') {
        openPayModal(res.bank_transfer);
        return;
      }
      openMethodModal(id, res);
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  const startPayment = async (id, method) => {
    try {
      const res = (await api.post(`/portal/invoices/${id}/pay`, { method })).data;
      // Only https redirects (payment providers) or our own pages
      if (res.redirect_url && /^(https:\/\/|\/)/.test(String(res.redirect_url))) {
        location.href = res.redirect_url;
        return;
      }
      if (method === 'bank_transfer' && res.reference) openPayModal(res);
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  const openMethodModal = (invoiceId, res) => {
    const buttons = res.methods.map((m) => html`<button class="btn ghost" data-method="${m.method}">${m.label}</button>`);
    const bodyHtml = html`
      <p>${t('pay_choose_method')}</p>
      <div class="column" style="gap:8px">${buttons}</div>`;
    import('../ui.js').then(({ openModal }) =>
      openModal({
        title: t('pay'),
        bodyHtml,
        onMount({ el, close }) {
          el.querySelectorAll('[data-method]').forEach((b) => {
            b.onclick = () => {
              close();
              startPayment(invoiceId, b.dataset.method);
            };
          });
        },
      })
    );
  };

  const openPayModal = (info) => {
    const bodyHtml = html`
      <p>${t('transfer_text')}</p>
      <div class="card card-pad soft">
        <div class="flex-between"><span class="muted">${t('amount')}</span><strong>${money(info.amount, info.currency)}</strong></div>
        <div class="flex-between"><span class="muted">${t('reference')}</span><strong>${info.reference}</strong></div>
        <div class="flex-between"><span class="muted">${t('bank_details')}</span><strong>${info.bank_details || '–'}</strong></div>
      </div>`;
    import('../ui.js').then(({ openModal }) =>
      openModal({ title: t('transfer_title'), bodyHtml, footerHtml: html`<button class="btn primary" data-close>${t('understood')}</button>`, onMount({ el, close }) { el.querySelector('[data-close]').onclick = close; } })
    );
  };

  const openQuote = async (id) => {
    const q = (await api.get(`/portal/quotes/${id}`)).data;
    const noVat = withoutVat(q);
    const items = q.items.map((it, i) => html`<tr><td>${i + 1}</td><td class="stack-title">${it.description}</td><td class="num">${number(it.quantity, 2)}</td><td class="num">${unitPrice(it.unit_price, q.currency)}</td>${noVat ? '' : html`<td class="num">${it.tax_rate}%</td>`}<td class="num">${money(it.line_total, q.currency)}</td></tr>`);
    const { openModal } = await import('../ui.js');
    openModal({
      title: `${t('quote')} ${q.number}`,
      wide: true,
      bodyHtml: html`
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>#</th><th>${t('description')}</th><th class="num">${t('qty')}</th><th class="num">${t('price')}</th>${noVat ? '' : html`<th class="num">${t('vat')}</th>`}<th class="num">${t('amount')}</th></tr></thead><tbody>${items}</tbody></table></div>
        <div class="totals-box">${totalRows(q, q.currency)}</div>
        ${noVat ? html`<p class="mt-16 mb-0">${t('tax_small_business')}</p>` : ''}
        ${q.status === 'approved' ? html`<p class="mt-16"><span class="badge paid">${t('accepted')}</span> ${date(q.created_at)}</p>` : !quoteAcceptable(q) ? html`<p class="mt-16 muted">${t('quote_not_acceptable')}</p>` : html`
        <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
        <h3 style="font-size:14px">${t('accept_quote')}</h3>
        <div class="field"><label>${t('your_name')}</label><input id="sig-name" placeholder=""></div>
        <div class="field"><label>${t('signature')}</label>
          <canvas id="sig-canvas" width="600" height="140" class="sig-canvas"></canvas></div>
        <button class="btn sm" id="sig-clear" type="button">${t('clear_signature')}</button>`}`,
      footerHtml: !quoteAcceptable(q)
        ? html`<button class="btn" data-close>${t('close')}</button>`
        : html`<button class="btn" data-close>${t('cancel')}</button><button class="btn primary" id="accept-quote">${t('accept_now')}</button>`,
      onMount({ el, close }) {
        labelStackTables(el);
        el.querySelector('[data-close]').onclick = close;
        const canvas = el.querySelector('#sig-canvas');
        let dataUrl = '';
        if (canvas) {
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 2;
          let drawing = false;
          const pos = (e) => {
            const r = canvas.getBoundingClientRect();
            const p = e.touches ? e.touches[0] : e;
            return [(p.clientX - r.left) * (canvas.width / r.width), (p.clientY - r.top) * (canvas.height / r.height)];
          };
          const start = (e) => { drawing = true; ctx.beginPath(); ctx.moveTo(...pos(e)); e.preventDefault(); };
          const move = (e) => { if (!drawing) return; ctx.lineTo(...pos(e)); ctx.stroke(); e.preventDefault(); };
          const end = () => { drawing = false; dataUrl = canvas.toDataURL('image/png'); };
          canvas.addEventListener('mousedown', start); canvas.addEventListener('mousemove', move); window.addEventListener('mouseup', end);
          canvas.addEventListener('touchstart', start); canvas.addEventListener('touchmove', move); canvas.addEventListener('touchend', end);
          el.querySelector('#sig-clear').onclick = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); dataUrl = ''; };
        }
        const accept = el.querySelector('#accept-quote');
        if (accept)
          accept.onclick = async () => {
            const name = el.querySelector('#sig-name').value.trim();
            if (!name) return toast(t('name_required'), 'error');
            if (!dataUrl) return toast(t('signature_required'), 'error');
            try {
              await api.post(`/portal/quotes/${id}/accept`, { signer_name: name, signature_data: dataUrl });
              toast(t('accepted_thanks'), 'success');
              close();
              drawTab();
            } catch (e) {
              toast(e.message, 'error');
            }
          };
      },
    });
  };

  const download = async (url, filename) => {
    const blob = await api.blob(url);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  };

  if (linkMatch) await drawLinkPage(linkMatch[1], linkMatch[2]);
  else await boot();
}
