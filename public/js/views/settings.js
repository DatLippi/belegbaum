import { api, downloadPdf, downloadFile } from '../api.js';
import { $, $$, toast, formToObject, date, money, openModal, confirmDialog, html, todayIso, icon, labelStackTables, debounce } from '../ui.js';
import { checkNumbers, numberOf, numeric } from '../numberInput.js';
import { at, getAdminLocale, LOCALE_NAMES, SUPPORTED_LOCALES } from '../i18n/admin.js';
import '../i18n/locales/settings.js';
import { LOOKS, normalizeLook } from '../look.js';
import { DATEV_ACCOUNTS } from '../datevAccounts.js';
import { SNIPPET_FIELDS } from '../snippets.js';
import { columnAssignment, importResultHtml, readCsvFile } from '../csvColumns.js';
import { addPasskey, passkeyCancelled, passkeysSupported, passkeysUsable } from '../passkeys.js';
import { forgetInstance } from '../instance.js';
import { startsApplyingToPast } from '../smallBusiness.js';
import { loadFailureAlerts, failureAlertsList } from './failureAlerts.js';
const LOOK_LABELS = { leitsystem: () => at('settings.account.look_leitsystem'), klassisch: () => at('settings.account.look_klassisch') };

/** Date with time in the language of the interface (instant, e.g. time stamp or Date). */
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString(getAdminLocale() === 'en' ? 'en-GB' : 'de-DE') : '–');
/** Counter for plural variants: always a number. */
const num = (v) => Number(v) || 0;

export async function renderSettings(container, ctx) {
  let tab = new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || 'company';
  // Administration tabs only with the module "admin" (owner/admin), import/export with the module "exports"
  const can = (mod, level) => (typeof ctx.can === 'function' ? ctx.can(mod, level) : true);
  const isAdmin = can('admin', 'read');
  // Tabs in groups; groups without a visible tab are dropped
  /** @type {Array<[string, string[][]]>} */
  const allGroups = [
    ['settings.group.company', [['company', 'settings.tab.company'], ...(isAdmin ? [['snippets', 'snippets.title'], ['custom', 'settings.tab.custom']] : [])]],
    ['settings.group.money', isAdmin ? [['payments', 'settings.tab.payments']] : []],
    ['settings.group.mail', isAdmin ? [['email', 'settings.tab.email'], ['inbox', 'settings.tab.inbox']] : []],
    ['settings.group.access', [['account', 'settings.tab.account'], ['team', 'settings.tab.team'], ...(isAdmin ? [['api', 'settings.tab.api']] : [])]],
    ['settings.group.data', [
      ...(can('exports', 'write') ? [['import', 'settings.tab.import']] : []),
      ...(can('exports', 'read') ? [['export', 'settings.tab.export']] : []),
    ]],
    // Instance-wide administration (all tenants) – only for instance admins
    ['settings.group.instance', ctx.user?.instance_admin ? [['backup', 'settings.tab.backup'], ['system', 'settings.tab.system']] : []],
  ];
  const groups = allGroups.filter(([, list]) => list.length);
  const tabs = groups.flatMap(([, list]) => list);
  if (!tabs.some(([v]) => v === tab)) tab = 'company';

  const draw = async () => {
    const links = groups.map(([groupKey, list]) => html`<div class="settings-group">${at(groupKey)}</div>
            ${list.map(([v, labelKey]) => html`<button data-tab="${v}" class="${tab === v ? 'active' : ''}" aria-current="${tab === v ? 'page' : 'false'}">${at(labelKey)}</button>`)}`);
    // Narrow screens: the same groups in a list that opens, so that no tab is out of sight
    container.innerHTML = html`
      <div class="settings-layout">
        <nav class="settings-nav settings-nav--side" aria-label="${at('app.nav.settings')}">${links}</nav>
        <details class="settings-pick">
          <summary><strong>${at(tabs.find(([v]) => v === tab)[1])}</strong> <span class="muted">${at('settings.pick_all')}</span> ${icon('chevron')}</summary>
          <nav class="settings-nav" aria-label="${at('app.nav.settings')}">${links}</nav>
        </details>
        <div id="settings-body"><div class="empty"><span class="spinner"></span></div></div>
      </div>`;
    $$('[data-tab]', container).forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.tab;
        // Tab in the address, so that links (tutorial, bookmarks) and reloading find it again
        history.replaceState(null, '', `#/settings?tab=${tab}`);
        draw();
      };
    });
    const body = $('#settings-body', container);
    if (tab === 'company') await renderCompany(body, ctx);
    else if (tab === 'payments') await renderPaymentsSettings(body, container, ctx);
    else if (tab === 'email') await renderEmail(body, ctx);
    else if (tab === 'inbox') await renderEinvoiceInbox(body);
    else if (tab === 'account') await renderAccount(body, ctx);
    else if (tab === 'team') await renderTeam(body, ctx, container);
    else if (tab === 'api') await renderApi(body, ctx, container);
    else if (tab === 'snippets') await renderSnippets(body);
    else if (tab === 'custom') await renderCustom(body, ctx, container);
    else if (tab === 'import') await renderImport(body, ctx);
    else if (tab === 'export') await renderExport(body, ctx);
    else if (tab === 'backup') await renderBackup(body, ctx);
    else if (tab === 'system') await renderSystem(body, ctx);
    sectionIndex(body);
  };
  await draw();
}

/**
 * Sub-items in the navigation for a tab with many cards (e.g. "Firma & Nummern"): one entry per card heading below the
 * active tab, which brings the card into view. With fewer than three cards they are dropped.
 * @param {HTMLElement} body
 */
function sectionIndex(body) {
  const heads = [...body.querySelectorAll(':scope > .card > .section-title h2, :scope > .card > h2')];
  if (heads.length < 3) return;
  for (const active of body.closest('.settings-layout')?.querySelectorAll('.settings-nav [data-tab].active') || []) {
    const sub = document.createElement('div');
    sub.className = 'settings-sub';
    sub.setAttribute('role', 'group');
    sub.setAttribute('aria-label', at('settings.section_index'));
    sub.innerHTML = String(html`${heads.map((h, i) => html`<button type="button" data-jump="${i}">${h.textContent}</button>`)}`);
    active.after(sub);
    sub.querySelectorAll('[data-jump]').forEach((b) => {
      /** @type {HTMLButtonElement} */ (b).onclick = () => {
        /** @type {HTMLDetailsElement | null} */ (b.closest('details'))?.removeAttribute('open');
        const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        heads[Number(/** @type {HTMLElement} */ (b).dataset.jump)].closest('.card')?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
      };
    });
  }
}

async function renderCompany(body, ctx) {
  const c = (await api.get('/settings/company')).data;
  // Period lock only forwards; correction (earlier/lift) only within 24 h by the owner (GoBD finalisation)
  const lockSetAt = c.lock_date_set_at ? new Date(c.lock_date_set_at).getTime() : 0;
  const lockCorrectableUntil = c.lock_date && lockSetAt + 24 * 60 * 60 * 1000 > Date.now() ? new Date(lockSetAt + 24 * 60 * 60 * 1000) : null;
  const lockHint = !c.lock_date
    ? ''
    : lockCorrectableUntil
      ? at('settings.lock.hint_correctable', { until: dateTime(lockCorrectableUntil) })
      : at('settings.lock.hint_locked');
  const lockCorrectable = !!lockCorrectableUntil && ctx.role === 'owner';
  const designs = (await api.get('/settings/pdf-designs').catch(() => ({ data: [{ id: 'classic', label: at('settings.company.design_classic'), description: '' }] }))).data;
  ctx.company = c;
  window.__belegbaum.company = c;
  body.innerHTML = html`
    <div class="card card-pad">
      <div class="section-title"><h2>${at('settings.company.title')}</h2></div>
      <form id="company-form">
        <div class="form-row"><div class="field"><label>${at('settings.company.name')}</label><input name="name" value="${c.name}"></div>
        <div class="field"><label>${at('common.field.email')}</label><input name="email" value="${c.email}"></div></div>
        <div class="form-row"><div class="field"><label>${at('common.field.phone')}</label><input name="phone" value="${c.phone}"></div>
        <div class="field"><label>${at('settings.company.website')}</label><input name="website" value="${c.website}"></div></div>
        <div class="field"><label>${at('settings.company.street')}</label><input name="address1" value="${c.address1}"></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.company.postal_code')}</label><input name="postal_code" value="${c.postal_code}"></div>
        <div class="field"><label>${at('common.field.city')}</label><input name="city" value="${c.city}"></div>
        <div class="field"><label>${at('settings.company.country')}</label><input name="country" value="${c.country}"></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.company.vat_id')}</label><input name="vat_number" value="${c.vat_number}"></div>
        <div class="field"><label>${at('settings.company.tax_number')}</label><input name="tax_number" value="${c.tax_number || ''}" placeholder="${at('settings.company.tax_number_ph')}"></div>
        <div class="field"><label>${at('common.field.currency')}</label><select name="currency">${['EUR', 'CHF', 'USD', 'GBP'].map((x) => html`<option ${c.currency === x ? 'selected' : ''}>${x}</option>`)}</select></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.company.tax_label')}</label><input name="tax_label" value="${c.tax_label}"></div>
        <div class="field"><label>${at('settings.company.payment_terms')}</label><input type="number" name="payment_terms_days" value="${c.payment_terms_days}"></div>
        <div class="field"><label>${at('settings.company.footer')}</label><input name="invoice_footer" value="${c.invoice_footer}"></div></div>
        <div class="field"><label>${at('settings.company.terms')}</label><textarea name="invoice_terms">${c.invoice_terms}</textarea></div>
        <div class="form-row-3">
          <div class="field"><label>${at('settings.company.logo')}</label>
            <input type="file" id="logo-file" accept="image/png,image/jpeg">
            <input type="hidden" name="logo" id="logo-value" value="${c.logo}">
            <div class="inline" style="margin-top:6px">
              <img id="logo-preview" src="${c.logo}" alt="" style="max-height:40px;${c.logo ? '' : 'display:none'}">
              <button type="button" class="btn ghost sm" id="logo-clear">${at('settings.company.logo_clear')}</button>
            </div>
          </div>
          <div class="field"><label>${at('settings.company.brand_color')}</label><input type="color" name="brand_color" value="${c.brand_color || '#2563eb'}" style="width:60px;height:38px;padding:2px"></div>
          <div class="field"><label>${at('settings.company.locale')}</label><select name="locale">${SUPPORTED_LOCALES.map((v) => html`<option value="${v}" ${c.locale === v ? 'selected' : ''}>${LOCALE_NAMES[v]}</option>`)}</select></div>
        </div>
        <div class="form-row">
          <div class="field"><label>${at('settings.company.pdf_design')}</label>
            <select name="pdf_design" id="pdf-design">${designs.map((d) => html`<option value="${d.id}" ${(c.pdf_design || 'classic') === d.id ? 'selected' : ''}>${designText(d, 'label')}</option>`)}</select>
            <div class="muted" id="pdf-design-desc" style="margin-top:6px"></div>
          </div>
          <div class="field"><label>&nbsp;</label>
            <div><button type="button" class="btn" id="pdf-preview">${at('settings.company.preview')}</button></div>
            <div class="muted" style="margin-top:6px">${at('settings.company.preview_hint')}</div>
          </div>
        </div>
        <button class="btn primary" type="submit">${at('settings.company.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.small.title')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('settings.small.preview')}</p>
      <form id="small-form">
        <div class="field"><label class="inline"><input type="checkbox" name="small_business" style="width:auto" ${c.small_business ? 'checked' : ''}> ${at('settings.small.enabled')}</label></div>
        <div class="form-row" id="small-period" ${c.small_business ? '' : 'hidden'}>
          <div class="field"><label for="small-from">${at('settings.small.from')}</label><input type="date" id="small-from" name="small_business_from" value="${c.small_business_from || ''}"></div>
          <div class="field"><label for="small-until">${at('settings.small.until')}</label><input type="date" id="small-until" name="small_business_until" value="${c.small_business_until || ''}"></div>
        </div>
        <div id="small-watch" ${c.small_business ? '' : 'hidden'}>
          <div class="field"><label class="inline"><input type="checkbox" name="small_business_watch" style="width:auto" ${c.small_business_watch ? 'checked' : ''}> ${at('settings.small.watch')}</label></div>
          <div class="form-row"><div class="field"><label for="business-start">${at('settings.small.start')}</label><input type="date" id="business-start" name="business_start" value="${c.business_start || ''}" aria-describedby="business-start-hint">
            <p class="muted mt-8 mb-0" id="business-start-hint">${at('settings.small.start_hint')}</p></div></div>
          <p class="muted" style="max-width:75ch">${at('settings.small.limits')}</p>
        </div>
        <p class="muted" style="max-width:75ch">${at('settings.small.effect')}</p>
        <p class="muted">${at('settings.small.sources')} <a href="https://www.gesetze-im-internet.de/ustg_1980/__19.html" target="_blank" rel="noopener noreferrer">§ 19 UStG</a>, <a href="https://www.gesetze-im-internet.de/ustdv_1980/__34a.html" target="_blank" rel="noopener noreferrer">§ 34a UStDV</a>, <a href="https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-03-18-sonderregelung-kleinunternehmer.html" target="_blank" rel="noopener noreferrer">${at('settings.small.source_bmf')}</a></p>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.cash.title')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('settings.cash.preview')}</p>
      <form id="cash-form">
        <div class="field"><label class="inline"><input type="checkbox" name="cash_basis_report" style="width:auto" ${c.cash_basis_report ? 'checked' : ''}> ${at('settings.cash.enabled')}</label></div>
        <p class="muted" style="max-width:75ch">${at('settings.cash.effect')}</p>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.assets.title')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('settings.assets.preview')}</p>
      <form id="assets-form">
        <div class="field"><label class="inline"><input type="checkbox" name="asset_register" style="width:auto" ${c.asset_register ? 'checked' : ''}> ${at('settings.assets.enabled')}</label></div>
        <p class="muted" style="max-width:75ch">${at('settings.assets.effect')}</p>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.cash_book.title')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('settings.cash_book.preview')}</p>
      <form id="cash-book-form">
        <div class="field"><label class="inline"><input type="checkbox" name="cash_book" style="width:auto" ${c.cash_book ? 'checked' : ''} ${c.cash_book_start ? 'disabled' : ''}> ${at('settings.cash_book.enabled')}</label></div>
        <p class="muted" style="max-width:75ch">${at('settings.cash_book.effect')} ${at('settings.cash_book.no_till')}</p>
        <p class="muted">${at('settings.small.sources')} <a href="https://www.gesetze-im-internet.de/ao_1977/__146.html" target="_blank" rel="noopener noreferrer">§ 146 AO</a>, <a href="https://www.gesetze-im-internet.de/ao_1977/__146a.html" target="_blank" rel="noopener noreferrer">§ 146a AO</a></p>
        ${c.cash_book_start ? html`<p class="mb-0">${at('settings.cash_book.started', { date: date(c.cash_book_start) })}</p>` : html`<button class="btn primary" type="submit">${at('common.action.save')}</button>`}
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.vat_return.title')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('settings.vat_return.preview')}</p>
      <form id="vat-return-form">
        <div class="field"><label class="inline"><input type="checkbox" name="vat_return_report" style="width:auto" ${c.vat_return_report ? 'checked' : ''}> ${at('settings.vat_return.enabled')}</label></div>
        <p class="muted" style="max-width:75ch">${at('settings.vat_return.effect')}</p>
        <div class="field"><label class="inline"><input type="checkbox" name="vat_on_receipts" style="width:auto" ${c.vat_on_receipts ? 'checked' : ''}> ${at('settings.vat_return.receipts')}</label></div>
        <div class="form-row" id="vat-receipts-period" ${c.vat_on_receipts ? '' : 'hidden'}>
          <div class="field"><label for="vat-receipts-from">${at('settings.small.from')}</label><input type="date" id="vat-receipts-from" name="vat_on_receipts_from" value="${c.vat_on_receipts_from || ''}"></div>
          <div class="field"><label for="vat-receipts-until">${at('settings.small.until')}</label><input type="date" id="vat-receipts-until" name="vat_on_receipts_until" value="${c.vat_on_receipts_until || ''}"></div>
        </div>
        <p class="muted" style="max-width:75ch">${at('settings.vat_return.receipts_hint')}</p>
        <p class="muted">${at('settings.small.sources')} <a href="https://www.gesetze-im-internet.de/ustg_1980/__13.html" target="_blank" rel="noopener noreferrer">§ 13 UStG</a>, <a href="https://www.gesetze-im-internet.de/ustg_1980/__20.html" target="_blank" rel="noopener noreferrer">§ 20 UStG</a></p>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.discount.title')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('settings.discount.preview')}</p>
      <form id="discount-form">
        <div class="field"><label class="inline"><input type="checkbox" name="cash_discount_enabled" style="width:auto" ${c.cash_discount_enabled ? 'checked' : ''}> ${at('settings.discount.enabled')}</label></div>
        <div class="form-row" id="discount-terms" ${c.cash_discount_enabled ? '' : 'hidden'}>
          <div class="field"><label for="cd-percent">${at('settings.discount.percent')}</label><input ${numeric(c.cash_discount_percent ?? '', { min: 0, max: 50 })} id="cd-percent" name="cash_discount_percent"></div>
          <div class="field"><label for="cd-days">${at('settings.discount.days')}</label><input type="number" step="1" min="1" max="365" id="cd-days" name="cash_discount_days" value="${c.cash_discount_days ?? ''}"></div>
        </div>
        <p class="muted" style="max-width:75ch">${at('settings.discount.effect')} ${at('settings.discount.terms_hint')}</p>
        <p class="muted">${at('settings.small.sources')} <a href="https://www.gesetze-im-internet.de/ustg_1980/__14.html" target="_blank" rel="noopener noreferrer">§ 14 UStG</a>, <a href="https://www.gesetze-im-internet.de/ustg_1980/__17.html" target="_blank" rel="noopener noreferrer">§ 17 UStG</a></p>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.einvoice.title')}</h2></div>
      <p class="muted">${at('settings.einvoice.intro_a')} <code>factur-x.xml</code>${at('settings.einvoice.intro_b')}</p>
      <form id="einvoice-form">
        <div class="field"><label class="inline"><input type="checkbox" name="zugferd" style="width:auto" ${c.zugferd ? 'checked' : ''}> ${at('settings.einvoice.zugferd')}</label></div>
        <p class="muted" style="font-size:12px">${at('settings.einvoice.hint')}</p>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.prices.title')}</h2></div>
      <form id="prices-form">
        <div class="field"><label class="inline"><input type="checkbox" name="lock_prices" style="width:auto" ${c.lock_prices ? 'checked' : ''}> ${at('settings.prices.lock')}</label></div>
        <p class="muted" style="font-size:12px">${at('settings.prices.hint')}</p>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.lock.title')}</h2></div>
      <p class="muted">${at('settings.lock.intro')}</p>
      <form id="lock-form">
        <div class="form-row-3">
          <div class="field"><label>${at('settings.lock.date')}</label><input type="date" name="lock_date" max="${todayIso()}" value="${c.lock_date ? String(c.lock_date).slice(0, 10) : ''}"></div>
          <div class="field" style="grid-column:span 2"><label>${at('settings.lock.note')}</label><input name="lock_note" value="${c.lock_note || ''}" placeholder="${at('settings.lock.note_ph')}"></div>
        </div>
        ${lockCorrectable ? html`<div class="field"><label>${at('settings.lock.reason')}</label><input name="lock_reason" placeholder="${at('settings.lock.reason_ph')}"></div>` : ''}
        ${lockHint ? html`<p class="muted" style="font-size:12px">${lockHint}</p>` : ''}
        <div class="inline"><button class="btn primary" type="submit">${at('settings.lock.save')}</button>
        ${lockCorrectable ? html`<button class="btn" type="button" id="unlock">${at('settings.lock.release')}</button>` : ''}</div>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.reminder.title')}</h2></div>
      <p class="muted">${at('settings.reminder.intro')}</p>
      <form id="reminder-form">
        <div class="form-row">
          <div class="field"><label class="inline"><input type="checkbox" name="reminder_before_enabled" style="width:auto" ${c.reminder_before_enabled ? 'checked' : ''}> ${at('settings.reminder.enabled')}</label></div>
          <div class="field"><label class="inline"><input type="checkbox" name="dunning_enabled" style="width:auto" ${c.dunning_enabled ? 'checked' : ''}> ${at('settings.reminder.dunning_enabled')}</label></div>
          <div class="field"><label>${at('settings.reminder.days')}</label><input type="number" name="reminder_before_days" value="${c.reminder_before_days || 3}"></div>
        </div>
        <button class="btn primary" type="submit">${at('common.action.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.numbers.title')}</h2></div>
      <form id="numbers-form">
        <div class="form-row-3"><div class="field"><label>${at('settings.numbers.invoice_prefix')}</label><input name="invoice_prefix" value="${c.invoice_prefix}"></div>
        <div class="field"><label>${at('settings.numbers.next')}</label><input type="number" name="invoice_next_number" value="${c.invoice_next_number}"></div><div class="field"></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.numbers.quote_prefix')}</label><input name="quote_prefix" value="${c.quote_prefix}"></div>
        <div class="field"><label>${at('settings.numbers.next')}</label><input type="number" name="quote_next_number" value="${c.quote_next_number}"></div><div class="field"></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.numbers.order_confirmation_prefix')}</label><input name="order_confirmation_prefix" value="${c.order_confirmation_prefix}"></div>
        <div class="field"><label>${at('settings.numbers.next')}</label><input type="number" name="order_confirmation_next_number" value="${c.order_confirmation_next_number}"></div><div class="field"></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.numbers.delivery_note_prefix')}</label><input name="delivery_note_prefix" value="${c.delivery_note_prefix}"></div>
        <div class="field"><label>${at('settings.numbers.next')}</label><input type="number" name="delivery_note_next_number" value="${c.delivery_note_next_number}"></div><div class="field"></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.numbers.credit_prefix')}</label><input name="credit_prefix" value="${c.credit_prefix}"></div>
        <div class="field"><label>${at('settings.numbers.next')}</label><input type="number" name="credit_next_number" value="${c.credit_next_number}"></div><div class="field"></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.numbers.proforma_prefix')}</label><input name="proforma_prefix" value="${c.proforma_prefix}"></div>
        <div class="field"><label>${at('settings.numbers.next')}</label><input type="number" name="proforma_next_number" value="${c.proforma_next_number}"></div><div class="field"></div></div>
        <div class="form-row-3"><div class="field"><label>${at('settings.numbers.payment_prefix')}</label><input name="payment_prefix" value="${c.payment_prefix}"></div>
        <div class="field"><label>${at('settings.numbers.next')}</label><input type="number" name="payment_next_number" value="${c.payment_next_number}"></div><div class="field"></div></div>
        <button class="btn primary" type="submit">${at('settings.numbers.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.patterns.title')}</h2></div>
      <p class="muted">${at('settings.patterns.placeholders')} <code>{prefix}</code> <code>{YYYY}</code> <code>{YY}</code> <code>{MM}</code> <code>{0000}</code> ${at('settings.patterns.padding')} <code>{SEQ}</code></p>
      <form id="pattern-form">
        <div class="form-row-3"><div class="field"><label>${at('settings.patterns.invoice')}</label><input name="invoice_number_pattern" value="${c.invoice_number_pattern}"></div>
        <div class="field"><label>${at('settings.patterns.quote')}</label><input name="quote_number_pattern" value="${c.quote_number_pattern}"></div>
        <div class="field"><label>${at('settings.patterns.payment')}</label><input name="payment_number_pattern" value="${c.payment_number_pattern}"></div></div>
        <div class="form-row"><div class="field"><label>${at('settings.patterns.credit')}</label><input name="credit_number_pattern" value="${c.credit_number_pattern}"></div>
        <div class="field"><label>${at('settings.patterns.proforma')}</label><input name="proforma_number_pattern" value="${c.proforma_number_pattern}"></div></div>
        <div class="form-row"><div class="field"><label>${at('settings.patterns.order_confirmation')}</label><input name="order_confirmation_number_pattern" value="${c.order_confirmation_number_pattern}"></div>
        <div class="field"><label>${at('settings.patterns.delivery_note')}</label><input name="delivery_note_number_pattern" value="${c.delivery_note_number_pattern}"></div></div>
        <button class="btn primary" type="submit">${at('settings.patterns.save')}</button>
      </form>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.rates.title')}</h2></div>
      <p class="muted">${at('settings.rates.intro')}</p>
      <div id="rates-list"></div>
      <div class="inline mt-16"><input id="rate-cur" placeholder="USD" style="width:100px">
      <input id="rate-val" ${numeric('', { decimals: 6 })} placeholder="${at('settings.rates.value_ph')}" style="width:130px">
      <button class="btn" id="add-rate">${at('settings.rates.save')}</button></div>
    </div>`;
  markCompanyNeeds(body);
  $('#company-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      const saved = formToObject(e.target);
      await api.put('/settings/company', saved);
      Object.assign(ctx.company, saved); // Documents use this to check at once whether mandatory details are missing
      toast(at('settings.company.toast.saved'), 'success');
      // If the way came from the XRechnung check of an invoice, it leads back there after saving
      const back = backTarget();
      if (back) location.hash = back;
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const designSelect = $('#pdf-design', body);
  if (designSelect) {
    const showDesign = () => {
      const d = designs.find((x) => x.id === designSelect.value);
      $('#pdf-design-desc', body).textContent = d ? designText(d, 'description') : '';
    };
    designSelect.onchange = showDesign;
    showDesign();
    $('#pdf-preview', body).onclick = async () => {
      try {
        const blob = await api.blob(`/settings/pdf-preview?design=${encodeURIComponent(designSelect.value)}`);
        const objectUrl = URL.createObjectURL(blob);
        if (!window.open(objectUrl, '_blank')) await downloadPdf('/settings/pdf-preview?design=' + encodeURIComponent(designSelect.value), 'vorschau.pdf');
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
  const logoFile = $('#logo-file', body);
  if (logoFile) {
    logoFile.onchange = () => {
      const file = logoFile.files && logoFile.files[0];
      if (!file) return;
      if (file.size > 1.5 * 1024 * 1024) return toast(at('settings.company.logo_too_big'), 'error');
      const reader = new FileReader();
      reader.onload = () => {
        $('#logo-value', body).value = reader.result;
        const img = $('#logo-preview', body);
        img.src = reader.result;
        img.style.display = '';
      };
      reader.readAsDataURL(file);
    };
    $('#logo-clear', body).onclick = () => {
      $('#logo-value', body).value = '';
      const img = $('#logo-preview', body);
      img.src = '';
      img.style.display = 'none';
    };
  }
  $('#prices-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      const lock = /** @type {HTMLInputElement} */ (e.target.querySelector('[name=lock_prices]')).checked;
      await api.put('/settings/company', { lock_prices: lock });
      ctx.company.lock_prices = lock;
      toast(lock ? at('settings.prices.toast.on') : at('settings.prices.toast.off'), 'success');
      renderCompany(body, ctx);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const smallSwitch = /** @type {HTMLInputElement} */ ($('#small-form [name=small_business]', body));
  smallSwitch.onchange = () => { for (const id of ['#small-period', '#small-watch']) $(id, body).hidden = !smallSwitch.checked; };
  $('#small-form', body).onsubmit = async (e) => {
    e.preventDefault();
    // Without the switch, reports and DATEV treat the exempt time as taxable too: an end date is usually meant
    if (c.small_business && !smallSwitch.checked && !(await confirmDialog(at('settings.small.off.question'), { danger: false, okLabel: at('settings.small.off.ok'), title: at('settings.small.off.title') }))) {
      smallSwitch.checked = true;
      smallSwitch.onchange?.(new Event('change'));
      /** @type {HTMLInputElement} */ ($('#small-until', body)).focus();
      return;
    }
    const from = /** @type {HTMLInputElement} */ ($('#small-from', body));
    if (startsApplyingToPast(c, { small_business: smallSwitch.checked, small_business_from: from.value }) && !(await confirmDialog(at('settings.small.past.question'), { danger: false, okLabel: at('settings.small.past.ok'), title: at('settings.small.past.title') }))) {
      from.focus();
      return;
    }
    try {
      await api.put('/settings/company', { ...formToObject(e.target), small_business: smallSwitch.checked, small_business_watch: /** @type {HTMLInputElement} */ ($('#small-form [name=small_business_watch]', body)).checked });
      toast(at(smallSwitch.checked ? 'settings.small.toast.on' : 'settings.small.toast.off'), 'success');
      renderCompany(body, ctx);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#cash-form', body).onsubmit = async (e) => {
    e.preventDefault();
    const enabled = /** @type {HTMLInputElement} */ (e.target.querySelector('[name=cash_basis_report]')).checked;
    try {
      await api.put('/settings/company', { cash_basis_report: enabled });
      ctx.company.cash_basis_report = enabled;
      toast(at(enabled ? 'settings.cash.toast.on' : 'settings.cash.toast.off'), 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#assets-form', body).onsubmit = async (e) => {
    e.preventDefault();
    const enabled = /** @type {HTMLInputElement} */ (e.target.querySelector('[name=asset_register]')).checked;
    try {
      await api.put('/settings/company', { asset_register: enabled });
      ctx.company.asset_register = enabled;
      ctx.refreshNav();
      toast(at(enabled ? 'settings.assets.toast.on' : 'settings.assets.toast.off'), 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#cash-book-form', body).onsubmit = async (e) => {
    e.preventDefault();
    const enabled = /** @type {HTMLInputElement} */ (e.target.querySelector('[name=cash_book]')).checked;
    try {
      await api.put('/settings/company', { cash_book: enabled });
      ctx.company.cash_book = enabled;
      ctx.refreshNav();
      toast(at(enabled ? 'settings.cash_book.toast.on' : 'settings.cash_book.toast.off'), 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const receiptsSwitch = /** @type {HTMLInputElement} */ ($('#vat-return-form [name=vat_on_receipts]', body));
  receiptsSwitch.onchange = () => { $('#vat-receipts-period', body).hidden = !receiptsSwitch.checked; };
  $('#vat-return-form', body).onsubmit = async (e) => {
    e.preventDefault();
    const enabled = /** @type {HTMLInputElement} */ (e.target.querySelector('[name=vat_return_report]')).checked;
    try {
      await api.put('/settings/company', { ...formToObject(e.target), vat_return_report: enabled, vat_on_receipts: receiptsSwitch.checked });
      ctx.company.vat_return_report = enabled;
      toast(at(enabled ? 'settings.vat_return.toast.on' : 'settings.vat_return.toast.off'), 'success');
      renderCompany(body, ctx);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const discountSwitch = /** @type {HTMLInputElement} */ ($('#discount-form [name=cash_discount_enabled]', body));
  discountSwitch.onchange = () => { $('#discount-terms', body).hidden = !discountSwitch.checked; };
  $('#discount-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api.put('/settings/company', { ...formToObject(e.target), cash_discount_enabled: discountSwitch.checked });
      toast(at(discountSwitch.checked ? 'settings.discount.toast.on' : 'settings.discount.toast.off'), 'success');
      renderCompany(body, ctx);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#einvoice-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      const zugferd = /** @type {HTMLInputElement} */ (e.target.querySelector('[name=zugferd]')).checked;
      await api.put('/settings/company', { zugferd });
      toast(zugferd ? at('settings.einvoice.toast.on') : at('settings.einvoice.toast.off'), 'success');
      renderCompany(body, ctx);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#lock-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api.put('/settings/company', formToObject(e.target));
      toast(at('settings.lock.toast.saved'), 'success');
      renderCompany(body, ctx);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const unlock = $('#unlock', body);
  if (unlock) {
    unlock.onclick = () =>
      openModal({
        title: at('settings.lock.release'),
        bodyHtml: html`<p>${at('settings.lock.release_text')}</p>
          <div class="field"><label>${at('settings.lock.release_reason')}</label><input id="unlock-reason" placeholder="${at('settings.lock.release_reason_ph')}"></div>`,
        footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-ok>${at('settings.lock.release_ok')}</button>`,
        onMount({ el, close }) {
          el.querySelector('[data-cancel]').onclick = close;
          el.querySelector('[data-ok]').onclick = async () => {
            const reason = /** @type {HTMLInputElement} */ (el.querySelector('#unlock-reason')).value.trim();
            if (!reason) return toast(at('settings.lock.toast.reason_required'), 'error');
            try {
              await api.put('/settings/company', { lock_date: '', lock_note: '', lock_reason: reason });
              toast(at('settings.lock.toast.released'), 'success');
              close();
              renderCompany(body, ctx);
            } catch (err) {
              toast(err.message, 'error');
            }
          };
        },
      });
  }
  $('#reminder-form', body).onsubmit = async (e) => {
    e.preventDefault();
    const data = formToObject(e.target);
    data.reminder_before_enabled = e.target.querySelector('[name=reminder_before_enabled]').checked;
    data.dunning_enabled = e.target.querySelector('[name=dunning_enabled]').checked;
    data.reminder_before_days = Number(data.reminder_before_days) || 3;
    try {
      await api.put('/settings/company', data);
      toast(at('settings.reminder.toast.saved'), 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#numbers-form', body).onsubmit = async (e) => {
    e.preventDefault();
    await api.put('/settings/company', formToObject(e.target));
    toast(at('settings.numbers.toast.saved'), 'success');
  };
  $('#pattern-form', body).onsubmit = async (e) => {
    e.preventDefault();
    await api.put('/settings/company', formToObject(e.target));
    toast(at('settings.patterns.toast.saved'), 'success');
  };
  const drawRates = async () => {
    const rates = (await api.get('/exchange-rates')).data;
    $('#rates-list', body).innerHTML = rates.length
      ? html`<div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('common.field.currency')}</th><th class="num">${at('settings.rates.th_rate')}</th><th>${at('common.field.date')}</th><th></th></tr></thead><tbody>${rates
          .map((r) => html`<tr><td class="stack-title">${r.currency}</td><td class="num">${r.rate}</td><td>${date(r.rate_date)}</td><td class="right"><button class="btn ghost sm" data-delrate="${r.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`)}</tbody></table></div>`
      : html`<p class="muted">${at('settings.rates.empty')}</p>`;
    $$('[data-delrate]', body).forEach((b) => (b.onclick = async () => { await api.del(`/exchange-rates/${b.dataset.delrate}`); drawRates(); }));
  };
  await drawRates();
  $('#add-rate', body).onclick = async () => {
    const currency = $('#rate-cur', body).value.trim();
    if (!checkNumbers(body.querySelector('#rate-val').parentElement)) return;
    const rate = numberOf($('#rate-val', body));
    if (!currency || !rate) return toast(at('settings.rates.toast.required'), 'error');
    await api.post('/exchange-rates', { currency, rate });
    $('#rate-cur', body).value = '';
    $('#rate-val', body).value = '';
    toast(at('settings.rates.toast.saved'), 'success');
    drawRates();
  };
  await renderDemoData(body);
}

/** Sample data from the welcome screen: card for removing it, as long as any is remembered. */
async function renderDemoData(body) {
  const status = await api.get('/onboard/status').catch(() => null);
  if (!status?.demo_data_loaded || !status.demo_allowed) return;
  body.insertAdjacentHTML(
    'beforeend',
    String(html`
      <div class="card card-pad mt-16" id="demo-data-card">
        <div class="section-title"><h2>${at('settings.demo.title')}</h2></div>
        <p class="muted">${at('settings.demo.intro')}</p>
        <button class="btn" id="demo-remove">${icon('trash')} ${at('settings.demo.remove')}</button>
      </div>`)
  );
  $('#demo-remove', body).onclick = async () => {
    if (!(await confirmDialog(at('settings.demo.confirm'), { okLabel: at('settings.demo.remove') }))) return;
    try {
      const res = await api.del('/onboard/demo-data');
      toast(res.kept ? at('settings.demo.toast.kept', { n: res.kept }) : at('settings.demo.toast.removed'), 'success');
      if (!res.kept) $('#demo-data-card', body)?.remove();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

/** One line per DNS entry of the sender address: state, what it means, what to do, the entry itself. */
const CHECK_BADGE = { ok: 'paid', missing: 'failed', wrong: 'failed', unclear: 'neutral' };
function senderCheckResult(r) {
  const values = { domain: r.domain };
  const line = (/** @type {string} */ label, /** @type {any} */ f) => html`<div>
    <div><strong>${label}</strong><br><span class="badge ${CHECK_BADGE[f.status]}">${at(`settings.email.check.status.${f.status}`)}</span></div>
    <div><p>${at(`settings.email.check.code.${f.code}`, { ...values, name: f.name, selector: f.selector || '', server: f.server || '', target: f.target || '' })}</p>
      ${f.code === 'dmarc_missing' && !r.mailbox_provider ? html`<p>${at('settings.email.check.dmarc_example')} <code>${f.name} TXT "v=DMARC1; p=none"</code></p>` : ''}
      ${f.record ? html`<p class="muted"><code>${f.record.slice(0, 300)}${f.record.length > 300 ? '…' : ''}</code></p>` : ''}</div>
  </div>`;
  const open = [r.spf, r.dkim, r.dmarc].some((f) => f.status !== 'ok');
  return html`<div class="sender-check">${line('SPF', r.spf)}${line('DKIM', r.dkim)}${line('DMARC', r.dmarc)}</div>
    ${open ? html`<p class="mb-0" style="max-width:75ch">${at(r.mailbox_provider ? 'settings.email.check.who_provider' : 'settings.email.check.who', values)}</p>` : ''}`;
}

async function renderEmail(body, ctx) {
  const [s, tpl] = await Promise.all([api.get('/email/settings').then((r) => r.data), api.get('/email/templates')]);
  const sender = s.mail_from || ctx.company.email;
  body.innerHTML = html`
    <div class="grid cols-2">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.email.smtp_title')}</h2></div>
        <form id="smtp-form">
          <div class="form-row"><div class="field"><label>${at('settings.email.from_email')}</label><input name="mail_from" value="${s.mail_from}"></div>
          <div class="field"><label>${at('settings.email.from_name')}</label><input name="mail_from_name" value="${s.mail_from_name}"></div></div>
          <div class="form-row-3"><div class="field"><label>${at('settings.email.host')}</label><input name="smtp_host" value="${s.smtp_host}" placeholder="${at('settings.email.host_ph')}"></div>
          <div class="field"><label>${at('settings.email.port')}</label><input type="number" name="smtp_port" value="${s.smtp_port}"></div>
          <div class="field"><label class="inline"><input type="checkbox" name="smtp_secure" style="width:auto" ${s.smtp_secure ? 'checked' : ''}> SSL/TLS</label></div></div>
          <div class="form-row"><div class="field"><label>${at('settings.email.user')}</label><input name="smtp_user" value="${s.smtp_user}"></div>
          <div class="field"><label>${s.smtp_pass_set ? at('settings.email.password_set') : at('settings.email.password')}</label><input type="password" name="smtp_pass" placeholder="••••••"></div></div>
          <div class="field mt-16"><label class="inline"><input type="checkbox" name="track_email_opens" style="width:auto" ${s.track_email_opens ? 'checked' : ''}> ${at('settings.email.track')}</label>
          <p class="muted mb-0" style="font-size:12px">${at('settings.email.track_hint')}${s.tracking_available ? '' : html` <strong>${at('settings.email.track_note_label')}</strong> ${at('settings.email.track_note')}`}</p></div>
          <div class="btn-group"><button class="btn primary" type="submit">${at('common.action.save')}</button>
          <button class="btn" type="button" id="test-mail">${at('settings.email.test')}</button></div>
          <p class="muted mt-16 mb-0">${at('settings.email.simulated_hint')}</p>
        </form>
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.email.log_title')}</h2></div>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('settings.email.log_time')}</th><th>${at('common.field.status')}</th><th>${at('settings.email.log_to')}</th><th>${at('settings.field.subject')}</th><th>${at('settings.email.log_opened')}</th></tr></thead>
        <tbody id="mail-log"></tbody></table></div>
      </div>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.email.check.title')}</h2></div>
      <p class="muted mt-0" style="max-width:70ch">${at('settings.email.check.intro')}</p>
      ${sender ? html`<form id="sender-check-form">
        <p>${at('settings.email.check.address')} <strong>${sender}</strong></p>
        <div class="form-row"><div class="field"><label for="dkim-selector">${at('settings.email.check.selector')}</label><input id="dkim-selector" maxlength="100" autocomplete="off" placeholder="selector1" aria-describedby="dkim-selector-hint">
        <p class="muted mb-0" id="dkim-selector-hint" style="font-size:12px">${at('settings.email.check.selector_hint')}</p></div></div>
        <button class="btn" type="submit">${at('settings.email.check.run')}</button>
      </form>
      <div id="sender-check" aria-live="polite"></div>` : html`<p class="mb-0">${at('settings.email.check.no_address')}</p>`}
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.email.templates_title')}</h2></div>
      <p class="muted mt-0" style="max-width:70ch">${at('settings.email.templates_intro')}</p>
      <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('settings.field.type')}</th><th>${at('common.field.name')}</th><th>${at('settings.field.subject')}</th><th></th></tr></thead>
      <tbody>
        ${tpl.data.map((t) => html`<tr><td><strong>${templateKind(t.kind)}</strong></td><td>${t.name || '–'}${t.is_default ? html` <span class="badge paid">${at('settings.email.in_use')}</span>` : ''}</td><td>${t.subject}</td><td class="right" style="white-space:nowrap"><button class="btn ghost sm" data-edittpl="${t.id}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-deltpl="${t.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`)}
        ${tpl.defaults.filter((t) => TEMPLATE_KINDS.includes(t.kind)).map((t) => html`<tr><td><strong>${templateKind(t.kind)}</strong></td><td class="muted">${at('settings.email.builtin')}${tpl.data.some((own) => own.kind === t.kind && own.is_default) ? '' : html` <span class="badge paid">${at('settings.email.in_use')}</span>`}</td><td class="muted">${t.subject}</td><td></td></tr>`)}
      </tbody></table></div>
      <button class="btn mt-16" id="new-tpl">${icon('plus')} ${at('settings.email.new_template')}</button>
    </div>`;

  labelStackTables(body);

  const loadLog = async () => {
    const log = (await api.get('/email/log')).data;
    $('#mail-log', body).innerHTML = log.length
      ? log.map((l) => html`<tr><td class="muted">${date(l.created_at)}</td><td><span class="badge ${l.status === 'sent' ? 'paid' : l.status === 'simulated' ? 'neutral' : 'failed'}">${at(`settings.email.status.${l.status}`)}</span></td><td>${l.to_email}${l.error ? html`<br><span class="muted" style="font-size:12px;overflow-wrap:anywhere">${l.error}</span>` : ''}</td><td class="stack-title">${(l.subject || '–').slice(0, 30)}</td><td class="muted">${l.opened_at ? `${date(l.opened_at)}${l.open_count > 1 ? ` (${l.open_count}×)` : ''}` : l.tracked ? at('settings.email.log_not_yet') : '–'}</td></tr>`).join('')
      : html`<tr><td colspan="5" class="muted">${at('settings.email.log_empty')}</td></tr>`;
  };

  const mailSettings = () => {
    const form = $('#smtp-form', body);
    return { ...formToObject(form), smtp_secure: form.querySelector('[name=smtp_secure]').checked, track_email_opens: form.querySelector('[name=track_email_opens]').checked };
  };
  $('#smtp-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api.put('/email/settings', mailSettings());
    } catch (err) {
      return toast(err.message, 'error');
    }
    toast(at('settings.email.toast.saved'), 'success');
    renderEmail(body, ctx);
  };
  const checkForm = $('#sender-check-form', body);
  if (checkForm) checkForm.onsubmit = async (e) => {
    e.preventDefault();
    const button = $('button', checkForm);
    const result = $('#sender-check', body);
    button.disabled = true;
    result.innerHTML = html`<p class="muted mt-16 mb-0">${at('settings.email.check.running')}</p>`;
    try {
      const { data } = await api.post('/email/sender-check', { selector: $('#dkim-selector', body).value.trim() });
      result.innerHTML = senderCheckResult(data);
    } catch (err) {
      result.innerHTML = '';
      toast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  };
  $('#test-mail', body).onclick = async () => {
    const button = /** @type {HTMLButtonElement} */ ($('#test-mail', body));
    button.disabled = true;
    try {
      // The test uses what is stored: save first, otherwise it reports a mail server as missing that stands in the form
      await api.put('/email/settings', mailSettings());
      const res = await api.post('/email/test', {});
      toast(res.data.status === 'sent' ? at('settings.email.toast.test_sent') : at('settings.email.toast.test_failed', { error: res.data.error }), res.data.status === 'sent' ? 'success' : 'error');
      await loadLog();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  };
  $('#new-tpl', body).onclick = () => tplModal(null, tpl.data, loadTplReload);
  function loadTplReload() {
    renderEmail(body, ctx);
  }
  $$('[data-edittpl]', body).forEach((b) => {
    b.onclick = () => tplModal(tpl.data.find((t) => t.id === Number(b.dataset.edittpl)), tpl.data, loadTplReload);
  });
  $$('[data-deltpl]', body).forEach((b) => {
    b.onclick = async () => {
      const own = tpl.data.find((t) => t.id === Number(b.dataset.deltpl));
      if (await confirmDialog(at(own?.is_default ? 'settings.email.confirm_delete_default' : 'settings.email.confirm_delete_template'))) {
        await api.del(`/email/templates/${b.dataset.deltpl}`);
        loadTplReload();
      }
    };
  });
  await loadLog(); // last, so that the buttons work while it is still loading
}

const placeLabel = (/** @type {string} */ field) => at(`snippets.place.${field || 'any'}`);

async function renderSnippets(body) {
  const list = (await api.get('/text-snippets')).data;
  body.innerHTML = html`
    <div class="card card-pad">
      <div class="section-title"><h2>${at('snippets.title')}</h2><button class="btn sm" id="new-snippet">${icon('plus')} ${at('snippets.new')}</button></div>
      <p class="muted mt-0" style="max-width:70ch">${at('snippets.intro')}</p>
      ${list.length ? html`<div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('snippets.field.name')}</th><th>${at('snippets.field.place')}</th><th>${at('snippets.field.body')}</th><th></th></tr></thead>
      <tbody>${list.map((s) => html`<tr><td><strong>${s.name}</strong></td><td>${placeLabel(s.field)}</td><td class="muted">${s.body.length > 90 ? `${s.body.slice(0, 90)}…` : s.body}</td>
        <td class="right" style="white-space:nowrap"><button class="btn ghost sm" data-edit="${s.id}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-del="${s.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`)}</tbody></table></div>`
        : html`<p class="mb-0">${at('snippets.empty')}</p>`}
    </div>`;
  labelStackTables(body);
  const find = (id) => list.find((s) => String(s.id) === id);
  const reload = () => renderSnippets(body);
  $('#new-snippet', body).onclick = () => snippetModal(null, reload);
  $$('[data-edit]', body).forEach((b) => { b.onclick = () => snippetModal(find(b.dataset.edit), reload); });
  $$('[data-del]', body).forEach((b) => {
    b.onclick = async () => {
      if (!(await confirmDialog(at('snippets.confirm_delete', { name: find(b.dataset.del).name })))) return;
      try {
        await api.del(`/text-snippets/${b.dataset.del}`);
        toast(at('snippets.toast.deleted'), 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
      await reload();
    };
  });
}

function snippetModal(s, onSaved) {
  openModal({
    title: at(s ? 'snippets.edit' : 'snippets.new'),
    bodyHtml: html`<form id="snippet-form">
      <div class="form-row"><div class="field"><label for="snippet-name">${at('snippets.field.name')}</label><input id="snippet-name" name="name" maxlength="100" required value="${s?.name}" placeholder="${at('snippets.field.name_ph')}"></div>
      <div class="field"><label for="snippet-field">${at('snippets.field.place')}</label><select id="snippet-field" name="field">${SNIPPET_FIELDS
        .map((f) => html`<option value="${f}" ${(s?.field || '') === f ? 'selected' : ''}>${placeLabel(f)}</option>`)}</select></div></div>
      <div class="field"><label for="snippet-body">${at('snippets.field.body')}</label><textarea id="snippet-body" name="body" rows="7" maxlength="5000" required>${s?.body}</textarea></div>
    </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" type="submit" form="snippet-form">${at('common.action.save')}</button>`,
    onMount({ el, body, close }) {
      el.querySelector('[data-cancel]').onclick = close;
      /** @type {HTMLFormElement} */ (body.querySelector('form')).onsubmit = async (e) => {
        e.preventDefault();
        const data = formToObject(e.target);
        try {
          await (s ? api.put(`/text-snippets/${s.id}`, data) : api.post('/text-snippets', data));
          toast(at('snippets.toast.saved'), 'success');
          close();
          onSaved();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

async function renderEinvoiceInbox(body) {
  const cfg = (await api.get('/einvoice-inbox')).data;
  body.innerHTML = html`
    <div class="grid cols-2">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.inbox.title')}</h2></div>
        <p class="muted">${at('settings.inbox.intro')}</p>
        <form id="inbox-form">
          <div class="field"><label class="inline"><input type="checkbox" name="enabled" style="width:auto" ${cfg.enabled ? 'checked' : ''}> ${at('settings.inbox.enabled')}</label></div>
          <div class="form-row-3">
            <div class="field"><label>${at('settings.inbox.host')}</label><input name="host" value="${cfg.host}" placeholder="${at('settings.inbox.host_ph')}"></div>
            <div class="field"><label>${at('settings.inbox.port')}</label><input type="number" name="port" value="${cfg.port}"></div>
            <div class="field"><label class="inline"><input type="checkbox" name="secure" style="width:auto" ${cfg.secure ? 'checked' : ''}> ${at('settings.inbox.secure')}</label></div>
          </div>
          <div class="form-row">
            <div class="field"><label>${at('settings.inbox.username')}</label><input name="username" value="${cfg.username}"></div>
            <div class="field"><label>${cfg.password_set ? at('settings.inbox.password_set') : at('settings.inbox.password')}</label><input type="password" name="password" placeholder="••••••" autocomplete="off"></div>
          </div>
          <div class="field"><label>${at('settings.inbox.folder')}</label><input name="folder" value="${cfg.folder}" placeholder="${at('settings.inbox.folder_ph')}"></div>
          <div class="field"><label class="inline"><input type="checkbox" name="receipt_drafts" style="width:auto" aria-describedby="inbox-drafts-hint" ${cfg.receipt_drafts ? 'checked' : ''}> ${at('settings.inbox.receipt_drafts')}</label>
            <small class="muted" id="inbox-drafts-hint">${at('settings.inbox.receipt_drafts_hint')}</small></div>
          <div class="btn-group">
            <button class="btn primary" type="submit">${at('common.action.save')}</button>
            <button class="btn" type="button" id="inbox-test">${at('settings.inbox.test')}</button>
            <button class="btn" type="button" id="inbox-run">${at('settings.inbox.run')}</button>
          </div>
        </form>
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.inbox.status_title')}</h2></div>
        <table class="kv">
          <tr><th>${at('settings.inbox.last_checked')}</th><td>${cfg.last_checked_at ? date(cfg.last_checked_at) : at('settings.inbox.never')}</td></tr>
          <tr><th>${at('settings.inbox.imported_count')}</th><td>${cfg.imported_count}</td></tr>
          ${cfg.last_error ? html`<tr><th>${at('settings.inbox.last_error_label')}</th><td class="muted">${cfg.last_error}${cfg.last_error_at ? ` (${date(cfg.last_error_at)})` : ''}</td></tr>` : ''}
        </table>
      </div>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.inbox.failures_title')}</h2></div>
      <p class="muted">${at('settings.inbox.failures_hint')}</p>
      <div class="table-wrap"><table class="stack stack-full"><thead><tr>
        <th>${at('settings.inbox.failures.at')}</th><th>${at('settings.inbox.failures.subject')}</th><th>${at('settings.inbox.failures.from')}</th><th>${at('settings.inbox.failures.error')}</th>
      </tr></thead><tbody>
        ${cfg.recent_failures.length
          ? [...cfg.recent_failures].reverse().map((f) => html`<tr><td class="muted">${f.at ? date(f.at) : '–'}</td><td class="stack-title">${f.subject || '–'}</td><td>${f.from || '–'}</td><td>${f.error}</td></tr>`)
          : html`<tr><td colspan="4" class="muted">${at('settings.inbox.failures_empty')}</td></tr>`}
      </tbody></table></div>
    </div>`;

  $('#inbox-form', body).onsubmit = async (e) => {
    e.preventDefault();
    const data = formToObject(e.target);
    data.enabled = e.target.elements.namedItem('enabled').checked;
    data.secure = e.target.elements.namedItem('secure').checked;
    data.receipt_drafts = e.target.elements.namedItem('receipt_drafts').checked;
    try {
      await api.put('/einvoice-inbox', data);
      toast(at('settings.inbox.toast.saved'), 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
    await renderEinvoiceInbox(body);
  };
  $('#inbox-test', body).onclick = async () => {
    const res = (await api.post('/einvoice-inbox/test', {})).data;
    toast(res.ok ? at('settings.inbox.toast.test_ok') : at('settings.inbox.toast.test_failed', { error: res.error }), res.ok ? 'success' : 'error');
  };
  $('#inbox-run', body).onclick = async () => {
    try {
      const res = (await api.post('/einvoice-inbox/run', {})).data;
      toast(at('settings.inbox.toast.run_result', { imported: res.imported, drafts: res.drafts, duplicates: res.duplicates, skipped: res.skipped, failed: res.failed }), res.failed ? 'error' : 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      await renderEinvoiceInbox(body);
    }
  };
}

/** Mails that Belegbaum sends with a template (a stored template of another kind is still listed). */
const TEMPLATE_KINDS = ['invoice', 'reminder_before', 'reminder1', 'reminder2', 'reminder3', 'portal_invite', 'portal_magic_link'];
const templateKind = (/** @type {string} */ kind) => ([...TEMPLATE_KINDS, 'quote'].includes(kind) ? at(`settings.email.kind.${kind}`) : kind);

function tplModal(t, all, onSaved) {
  const isEdit = !!t;
  openModal({
    title: isEdit ? at('settings.email.tpl.edit') : at('settings.email.tpl.new'),
    wide: true,
    bodyHtml: html`<form>
      <div class="form-row"><div class="field"><label>${at('settings.field.type')}</label><select name="kind">${[...TEMPLATE_KINDS, ...(t && !TEMPLATE_KINDS.includes(t.kind) ? [t.kind] : [])]
        .map((k) => html`<option value="${k}" ${t?.kind === k ? 'selected' : ''}>${templateKind(k)}</option>`)}</select></div>
      <div class="field"><label>${at('common.field.name')}</label><input name="name" value="${t?.name}"></div></div>
      <div class="field"><label>${at('settings.field.subject')}</label><input name="subject" value="${t?.subject}"></div>
      <div class="field"><label>${at('settings.email.tpl.body')}</label><textarea name="body" rows="8">${t?.body}</textarea></div>
      <div class="field mb-0"><label class="inline"><input type="checkbox" name="is_default" ${t?.is_default ? 'checked' : ''}> ${at('settings.email.tpl.is_default')}</label>
      <p class="muted mb-0">${at('settings.email.tpl.is_default_hint')}</p></div>
    </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('common.action.save')}</button>`,
    onMount({ el, body, close }) {
      const kind = /** @type {HTMLSelectElement} */ (body.querySelector('[name=kind]'));
      const isDefault = /** @type {HTMLInputElement} */ (body.querySelector('[name=is_default]'));
      // The first template of a kind is meant to be used; a further one only if the user says so
      let decided = isEdit;
      const suggest = () => { if (!decided) isDefault.checked = !all.some((o) => o.kind === kind.value && o.is_default); };
      isDefault.onchange = () => { decided = true; };
      kind.onchange = suggest;
      suggest();
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const data = formToObject(body.querySelector('form'));
        delete data.is_default;
        // Only a changed tick counts, so that an old view does not take the mark back from another template
        if (!isEdit || isDefault.checked !== t.is_default) data.is_default = isDefault.checked;
        isEdit ? await api.put(`/email/templates/${t.id}`, data) : await api.post('/email/templates', data);
        toast(at('settings.email.tpl.toast.saved'), 'success');
        close();
        onSaved();
      };
    },
  });
}

async function renderAccount(body, ctx) {
  const u = ctx.user;
  const status = await api.get('/2fa/status'); // response: { enabled }
  body.innerHTML = html`
    <div class="grid cols-2">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.account.profile_title')}</h2></div>
        <form id="profile-form"><div class="form-row"><div class="field"><label>${at('common.field.name')}</label><input name="name" value="${u.name}"></div>
        <div class="field"><label>${at('common.field.email')}</label><input type="email" name="email" value="${u.email}" autocomplete="username"></div></div>
        <div class="field"><label>${at('settings.account.look')}</label><select name="look">${LOOKS.map((v) => html`<option value="${v}" ${normalizeLook(u.look) === v ? 'selected' : ''}>${LOOK_LABELS[v]()}</option>`)}</select></div>
        <div class="field" id="profile-pw-field" hidden><label>${at('settings.account.current_password_confirm')}</label><input type="password" name="current_password" autocomplete="current-password"></div>
        <button class="btn primary" type="submit">${at('settings.account.save_profile')}</button></form>
        <hr style="border:0;border-top:1px solid var(--border);margin:20px 0">
        <form id="password-form"><div class="form-row"><div class="field"><label>${at('settings.account.current_password')}</label><input type="password" name="current" autocomplete="current-password"></div>
        <div class="field"><label>${at('settings.account.new_password')}</label><input type="password" name="next" minlength="8" autocomplete="new-password"></div></div>
        <button class="btn" type="submit">${at('settings.account.change_password')}</button></form>
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.account.tfa.title')}</h2></div>
        <p class="muted">${at('settings.account.tfa.status')} ${status.enabled ? html`<span class="badge paid">${at('settings.account.tfa.enabled')}</span>` : html`<span class="badge neutral">${at('settings.account.tfa.disabled')}</span>`}</p>
        <div id="tfa-box"></div>
        <hr style="border:0;border-top:1px solid var(--border);margin:20px 0">
        <div class="section-title"><h2>${at('settings.account.passkey.title')}</h2></div>
        <p class="muted">${at('settings.account.passkey.intro')}</p>
        <div id="passkey-box"></div>
      </div>
    </div>`;

  // New email address only with password confirmation (the server requires `current_password`)
  const pwField = $('#profile-pw-field', body);
  const emailInput = /** @type {HTMLInputElement} */ ($('#profile-form input[name=email]', body));
  emailInput.oninput = () => {
    pwField.hidden = emailInput.value.trim().toLowerCase() === String(u.email || '').toLowerCase();
  };
  $('#profile-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api.put('/settings/profile', formToObject(e.target));
      // With mail confirmation the new address applies only after the link (response `email_pending`)
      if (res.email_pending) toast(at('settings.account.toast.email_pending', { email: res.email_pending }), 'success');
      else toast(at('settings.account.toast.profile_saved'), 'success');
      /** @type {HTMLInputElement} */ ($('input[name=current_password]', pwField)).value = '';
      emailInput.value = res.data.email;
      u.email = res.data.email;
      u.look = res.data.look;
      pwField.hidden = true;
      window.dispatchEvent(new CustomEvent('belegbaum:user', { detail: res.data }));
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#password-form', body).onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api.put('/settings/password', formToObject(e.target));
      e.target.reset();
      toast(at('settings.account.toast.password_changed'), 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const box = $('#tfa-box', body);
  const render2fa = async () => {
    const st = await api.get('/2fa/status');
    if (st.enabled) {
      box.innerHTML = html`<p>${at('settings.account.tfa.active_hint')}</p>
        <div class="field"><label>${at('settings.account.tfa.code')}</label><input id="tfa-code" placeholder="123456"></div>
        <button class="btn danger" id="tfa-disable">${at('settings.account.tfa.disable')}</button>`;
      $('#tfa-disable', box).onclick = async () => {
        try {
          await api.post('/2fa/disable', { token: $('#tfa-code', box).value });
          toast(at('settings.account.tfa.toast.disabled'), 'success');
          render2fa();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    } else {
      box.innerHTML = html`<button class="btn primary" id="tfa-setup">${at('settings.account.tfa.setup')}</button>`;
      $('#tfa-setup', box).onclick = async () => {
        const d = (await api.post('/2fa/setup')).data;
        box.innerHTML = html`<p class="muted">${at('settings.account.tfa.scan')}</p>
          <img src="${d.qr}" alt="QR" style="width:180px;height:180px;border:1px solid var(--border);border-radius:8px">
          <p class="muted" style="font-size:11px;word-break:break-all">${at('settings.account.tfa.secret', { secret: d.secret })}</p>
          <div class="field"><label>${at('settings.account.tfa.code')}</label><input id="tfa-code" placeholder="123456"></div>
          <div class="field"><label>${at('settings.api.confirm_password')}</label><input id="tfa-password" type="password" autocomplete="current-password"></div>
          <button class="btn primary" id="tfa-enable">${at('settings.account.tfa.enable')}</button>`;
        $('#tfa-enable', box).onclick = async () => {
          try {
            await api.post('/2fa/enable', { token: $('#tfa-code', box).value, password: $('#tfa-password', box).value });
            toast(at('settings.account.tfa.toast.enabled'), 'success');
            render2fa();
          } catch (e) {
            toast(e.message, 'error');
          }
        };
      };
    }
  };
  await render2fa();
  await renderPasskeys($('#passkey-box', body));
}

/** Passkeys of the account: list, add (with password and, if used, 2FA code) and remove. */
async function renderPasskeys(/** @type {any} */ box) {
  const { data, origin } = await api.get('/passkeys');
  const obstacle = !origin
    ? at('settings.account.passkey.no_address')
    : origin !== location.origin
      ? at('settings.account.passkey.other_address', { origin })
      : !passkeysSupported()
        ? at('settings.account.passkey.unsupported')
        : '';
  box.innerHTML = html`
    ${data.length
      ? html`<div class="table-wrap"><table class="stack stack-full"><tbody>${data.map((/** @type {any} */ k) => html`<tr>
          <td class="stack-title"><div>${k.name}<br><span class="muted">${at('settings.account.passkey.created', { date: date(k.created_at) })}, ${k.last_used_at ? at('settings.account.passkey.last_used', { date: date(k.last_used_at) }) : at('settings.account.passkey.never_used')}</span>
          ${origin && !k.usable ? html`<br><span class="muted">${at('settings.account.passkey.old_address', { host: k.rp_id })}</span>` : ''}</div></td>
          <td class="right"><button class="btn ghost sm" data-passkey="${k.id}" title="${at('common.action.remove')}">${icon('trash', at('common.action.remove'))}</button></td></tr>`)}</tbody></table></div>`
      : obstacle ? '' : html`<p>${at('settings.account.passkey.none')}</p>`}
    ${obstacle ? html`<p class="muted mb-0">${obstacle}</p>` : html`<button class="btn mt-16" id="passkey-add">${at('settings.account.passkey.add')}</button>`}`;

  $$('[data-passkey]', box).forEach((b) => {
    b.onclick = async () => {
      const key = data.find((/** @type {any} */ k) => String(k.id) === b.dataset.passkey);
      if (!(await confirmDialog(at('settings.account.passkey.confirm_remove', { name: key.name }), { okLabel: at('common.action.remove') }))) return;
      try {
        await api.del(`/passkeys/${key.id}`);
        forgetInstance();
        toast(at('settings.account.passkey.toast.removed'), 'success');
      } catch (e) {
        toast(e.message, 'error');
      }
      renderPasskeys(box);
    };
  });

  const addBtn = $('#passkey-add', box);
  if (addBtn && passkeysUsable(origin)) addBtn.onclick = async () => {
    const { enabled } = await api.get('/2fa/status');
    const form = /** @type {any} */ (document.createElement('form'));
    form.className = 'mt-16';
    form.innerHTML = String(html`
      <div class="field"><label for="passkey-name">${at('settings.account.passkey.name')}</label><input id="passkey-name" name="name" maxlength="60" placeholder="${at('settings.account.passkey.name_ph')}" autocomplete="off"></div>
      <div class="field"><label for="passkey-password">${at('settings.api.confirm_password')}</label><input id="passkey-password" type="password" name="password" required autocomplete="current-password"></div>
      ${enabled ? html`<div class="field"><label for="passkey-totp">${at('settings.restore.totp')}</label><input id="passkey-totp" name="totp" required inputmode="numeric" autocomplete="one-time-code" maxlength="7"></div>` : ''}
      <div class="btn-group"><button class="btn primary" type="submit">${at('settings.account.passkey.create')}</button>
      <button class="btn" type="button" data-cancel>${at('common.action.cancel')}</button></div>`);
    addBtn.replaceWith(form);
    /** @type {HTMLInputElement} */ ($('#passkey-name', form)).focus();
    $('[data-cancel]', form).onclick = () => renderPasskeys(box);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const submit = /** @type {HTMLButtonElement} */ ($('button[type=submit]', form));
      submit.disabled = true;
      const values = Object.fromEntries(new FormData(form));
      try {
        await addPasskey(/** @type {any} */ (values));
        forgetInstance();
        toast(at('settings.account.passkey.toast.added'), 'success');
        renderPasskeys(box);
      } catch (err) {
        if (passkeyCancelled(err)) toast(at('settings.account.passkey.cancelled'));
        else if (err.name === 'InvalidStateError') toast(at('settings.account.passkey.exists'), 'error');
        else toast(err.message, 'error');
        submit.disabled = false;
        // The code is used up once the server has accepted it: the next attempt needs a new one
        const code = /** @type {HTMLInputElement | null} */ ($('#passkey-totp', form));
        if (code) {
          code.value = '';
          code.focus();
        }
      }
    };
  };
}

// [role, key of the label, key of the short description] – the text is resolved only when rendering
const ROLE_OPTIONS = [
  ['member', 'settings.role.member', 'settings.role.member_hint'],
  ['accountant', 'settings.role.accountant', 'settings.role.accountant_hint'],
  ['viewer', 'settings.role.viewer', 'settings.role.viewer_hint'],
  ['admin', 'settings.role.admin', 'settings.role.admin_hint'],
  ['owner', 'settings.role.owner', 'settings.role.owner_hint'],
];
const roleLabel = (r) => {
  const option = ROLE_OPTIONS.find(([v]) => v === r);
  return option ? at(option[1]) : r;
};
const LEVEL_KEY = { none: 'settings.level.none', read: 'settings.level.read', write: 'settings.level.write' };
const levelLabel = (l) => (LEVEL_KEY[l] ? at(LEVEL_KEY[l]) : undefined);

/** Summary of the effective rights for the team list. */
function permSummary(u, modules) {
  if (u.role === 'owner' || u.role === 'admin') return html`<span class="muted">${at('settings.team.all_rights')}</span>`;
  const eff = u.effective_permissions || {};
  const parts = modules
    .filter((m) => m.id !== 'admin')
    .map((m) => html`<span title="${m.label}: ${levelLabel(eff[m.id]) || eff[m.id]}" class="badge ${eff[m.id] === 'write' ? 'paid' : eff[m.id] === 'read' ? 'neutral' : 'draft'}">${m.label}${eff[m.id] === 'read' ? ` ${at('settings.team.flag_read')}` : eff[m.id] === 'none' ? ' ✕' : ''}</span>`);
  return html`<span class="perm-list">${parts}</span>${u.permissions ? html` <span class="muted">${at('settings.team.customised')}</span>` : ''}`;
}

async function renderTeam(body, ctx, container) {
  const manage = ctx.role === 'owner' || ctx.role === 'admin';
  const [companies, team, invites] = await Promise.all([
    api.get('/companies').then((r) => r.data),
    api.get('/companies/users'),
    manage ? api.get('/companies/invites').then((r) => r.data).catch(() => []) : Promise.resolve([]),
  ]);
  const users = team.data;
  const modules = team.modules || [];
  const presets = Object.fromEntries((team.roles || []).map((r) => [r.id, r.preset]));
  const myRole = ctx.role;
  const canManage = myRole === 'owner' || myRole === 'admin';
  const roleChoices = ROLE_OPTIONS.filter(([v]) => v !== 'owner' || myRole === 'owner');
  const list = Array.isArray(companies) ? companies : companies.data || [];
  body.innerHTML = html`
    <div class="grid cols-2">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.team.companies_title')}</h2><button class="btn sm" id="new-company">${icon('plus')} ${at('settings.team.add_company')}</button></div>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('settings.team.th_company')}</th><th>${at('settings.team.th_role')}</th><th></th></tr></thead>
        <tbody>${list.map((c) => html`<tr><td class="stack-title"><div>${c.name} ${c.id === ctx.company.id ? html`<span class="badge paid">${at('settings.state.active')}</span>` : ''}</div></td><td>${roleLabel(c.role)}</td>
        <td class="right">${c.id === ctx.company.id ? '' : html`<button class="btn sm" data-switch="${c.id}">${at('settings.team.switch')}</button>`}</td></tr>`)}</tbody></table></div>
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.team.team_title')}</h2>${canManage ? html`<button class="btn sm" id="add-user">${icon('plus')} ${at('settings.team.add_member')}</button>` : ''}</div>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('settings.team.th_user')}</th><th>${at('settings.team.th_role_perms')}</th><th></th></tr></thead>
        <tbody>${users.map((u) => {
          const editable = canManage && (u.role !== 'owner' || myRole === 'owner');
          // Without team administration the API returns only name and role (no email, no rights)
          return html`<tr><td class="stack-title"><div>${u.name || u.email || at('settings.team.member_default')}${u.email ? html`<br><span class="muted">${u.email}</span>` : ''}</div></td>
          <td><strong>${roleLabel(u.role)}</strong>${u.effective_permissions || u.role === 'owner' || u.role === 'admin' ? html`<br>${permSummary(u, modules)}` : ''}</td>
          <td class="right" style="white-space:nowrap">${editable ? html`<button class="btn ghost sm" data-edituser="${u.id}" title="${at('settings.team.edit_title')}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-deluser="${u.id}" title="${at('common.action.remove')}">${icon('trash', at('common.action.delete'))}</button>` : ''}</td></tr>`;
        })}</tbody></table></div>
        ${canManage && invites.length
          ? html`<h3 class="mt-16">${at('settings.team.invites_title')}</h3>
        <div class="table-wrap"><table class="stack stack-full"><tbody>${invites.map((i) => html`<tr><td class="stack-title"><div>${i.email}<br><span class="muted">${roleLabel(i.role)}</span></div></td>
          <td>${i.expired ? html`<span class="badge draft">${at('settings.team.invite_expired')}</span>` : html`<span class="muted">${at('settings.team.invite_until', { date: date(i.expires_at) })}</span>`}</td>
          <td class="right"><button class="btn ghost sm" data-revoke="${i.id}" title="${at('settings.team.invite_revoke')}">${icon('trash', at('common.action.delete'))}</button></td></tr>`)}</tbody></table></div>`
          : ''}
        ${canManage ? '' : html`<p class="muted mt-16">${at('settings.team.manage_hint')}</p>`}
      </div>
    </div>`;

  $$('[data-revoke]', body).forEach((b) => {
    b.onclick = async () => {
      if (!(await confirmDialog(at('settings.team.confirm_revoke')))) return;
      try {
        await api.del(`/companies/invites/${b.dataset.revoke}`);
        renderSettings(container, ctx);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  });

  $$('[data-switch]', body).forEach((b) => {
    b.onclick = async () => {
      await api.post(`/companies/${b.dataset.switch}/switch`);
      location.reload();
    };
  });
  $('#new-company', body).onclick = () =>
    openModal({
      title: at('settings.team.new_company_title'),
      bodyHtml: html`<form><div class="field"><label>${at('settings.company.name')}</label><input name="name" required></div><div class="field"><label>${at('common.field.currency')}</label><select name="currency">${['EUR', 'CHF', 'USD', 'GBP'].map((x) => html`<option>${x}</option>`)}</select></div></form>`,
      footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('settings.action.create')}</button>`,
      onMount({ el, body: b2, close }) {
        el.querySelector('[data-cancel]').onclick = close;
        el.querySelector('[data-save]').onclick = async () => {
          const d = formToObject(b2.querySelector('form'));
          await api.post('/companies', d);
          toast(at('settings.team.toast.company_created'), 'success');
          close();
          renderSettings(container, ctx);
        };
      },
    });

  const roleSelect = (current) =>
    html`<select name="role">${roleChoices.map(([v, labelKey, hintKey]) => html`<option value="${v}" ${v === current ? 'selected' : ''}>${at('settings.team.role_option', { label: at(labelKey), hint: at(hintKey) })}</option>`)}</select>`;

  /** Rights matrix: per module "Preset" or none/read/write; hidden for owner/admin. */
  const matrixHtml = (role, overrides = {}) => {
    if (role === 'owner' || role === 'admin') return html`<p class="muted">${at('settings.team.matrix_owner_admin')}</p>`;
    const preset = presets[role] || {};
    const levels = role === 'viewer' ? ['none', 'read'] : ['none', 'read', 'write'];
    const rows = modules
      .filter((m) => m.id !== 'admin')
      .map((m) => {
        const cur = overrides && overrides[m.id] ? overrides[m.id] : 'preset';
        const opts = [['preset', at('settings.team.preset', { level: levelLabel(preset[m.id]) || '–' })], ...levels.map((l) => [l, levelLabel(l)])];
        return html`<tr><td class="stack-title"><div>${m.label}<br><span class="muted" style="font-size:11px">${m.hint || ''}</span></div></td>
          <td><select data-perm="${m.id}" aria-label="${m.label}">${opts.map(([v, l]) => html`<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`)}</select></td></tr>`;
      });
    return html`<div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('settings.team.th_module')}</th><th>${at('settings.team.th_permission')}</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted" style="font-size:12px">${at('settings.team.matrix_note')}${role === 'viewer' ? ` ${at('settings.team.matrix_note_viewer')}` : ''}</p>`;
  };
  const readOverrides = (root) => {
    const out = {};
    $$('[data-perm]', root).forEach((sel) => {
      if (sel.value !== 'preset') out[sel.dataset.perm] = sel.value;
    });
    return Object.keys(out).length ? out : null;
  };

  /**
   * Invitation created: note; if mail sending is missing, show the link for passing on. For new addresses with active
   * mail confirmation the server does not give out the link (`link_withheld`).
   */
  const showInvite = (inv) => {
    if (inv.mailed) {
      toast(at('settings.team.toast.invited_mail', { email: inv.email }), 'success');
      return;
    }
    const linkPart = inv.link_withheld
      ? html`<p class="muted">${at('settings.team.invite_withheld')}</p>`
      : html`${inv.link ? html`<div class="field"><input readonly value="${inv.link}" id="invite-link"></div>` : html`<p class="muted">${at('settings.team.invite_no_link')}</p>`}
        <p class="muted" style="font-size:12px">${at('settings.team.invite_link_hint')}</p>`;
    openModal({
      title: at('settings.team.invite_link_title'),
      bodyHtml: html`<p>${at(inv.new_account ? 'settings.team.invite_link_text_new' : 'settings.team.invite_link_text', { email: inv.email })}</p>
        ${linkPart}`,
      footerHtml: html`<button class="btn primary" data-cancel>${at('common.action.close')}</button>`,
      onMount({ el, close }) {
        el.querySelector('[data-cancel]').onclick = close;
        const input = /** @type {HTMLInputElement | null} */ (el.querySelector('#invite-link'));
        if (input) input.onclick = () => input.select();
      },
    });
  };

  const addBtn = $('#add-user', body);
  if (addBtn)
    addBtn.onclick = () =>
      openModal({
        title: at('settings.team.add_title'),
        bodyHtml: html`<form><div class="field"><label>${at('common.field.email')}</label><input name="email" required></div>
          <div class="field"><label>${at('common.field.name')}</label><input name="name"></div>
          <div class="field"><label>${at('settings.team.th_role')}</label>${roleSelect('member')}</div></form>
          <p class="muted" style="font-size:12px">${at('settings.team.add_hint')}</p>`,
        footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('common.action.add')}</button>`,
        onMount({ el, body: b2, close }) {
          el.querySelector('[data-cancel]').onclick = close;
          el.querySelector('[data-save]').onclick = async () => {
            try {
              const res = await api.post('/companies/users', formToObject(b2.querySelector('form')));
              close();
              showInvite(res.data);
              renderSettings(container, ctx);
            } catch (e) {
              toast(e.message, 'error');
            }
          };
        },
      });

  $$('[data-edituser]', body).forEach((b) => {
    b.onclick = () => {
      const u = users.find((x) => String(x.id) === b.dataset.edituser);
      if (!u) return;
      openModal({
        title: at('settings.team.edit_modal_title', { name: u.name || u.email }),
        wide: true,
        bodyHtml: html`<form><div class="field"><label>${at('settings.team.th_role')}</label>${roleSelect(u.role)}</div></form><div id="perm-matrix">${matrixHtml(u.role, u.permissions || {})}</div>`,
        footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn" data-reset>${at('settings.team.reset_preset')}</button><button class="btn primary" data-save>${at('common.action.save')}</button>`,
        onMount({ el, body: b2, close }) {
          const sel = b2.querySelector('select[name="role"]');
          const matrix = b2.querySelector('#perm-matrix');
          sel.onchange = () => {
            matrix.innerHTML = String(matrixHtml(sel.value, readOverrides(matrix) || {}));
          };
          const save = async (permissions) => {
            try {
              await api.put(`/companies/users/${u.id}`, { role: sel.value, permissions });
              toast(at('settings.team.toast.permissions_saved'), 'success');
              close();
              renderSettings(container, ctx);
            } catch (e) {
              toast(e.message, 'error');
            }
          };
          el.querySelector('[data-cancel]').onclick = close;
          el.querySelector('[data-reset]').onclick = () => save(null);
          el.querySelector('[data-save]').onclick = () => save(readOverrides(matrix));
        },
      });
    };
  });
  $$('[data-deluser]', body).forEach((b) => {
    b.onclick = async () => {
      if (await confirmDialog(at('settings.team.confirm_remove'))) {
        try {
          await api.del(`/companies/users/${b.dataset.deluser}`);
          renderSettings(container, ctx);
        } catch (e) {
          toast(e.message, 'error');
        }
      }
    };
  });
}

const READ_SCOPE = (id) => (id === 'admin' ? 'none' : 'read');
/** Short label of the token rights (null = like the creator). */
function scopeLabel(scopes, modules) {
  if (!scopes) return at('settings.api.scope.full');
  return modules.every((m) => scopes[m.id] === READ_SCOPE(m.id)) ? at('settings.api.scope.read') : at('settings.api.scope.custom');
}

async function renderApi(body, ctx, container) {
  const [tokenRes, hooks] = await Promise.all([api.get('/api-tokens'), api.get('/webhooks').then((r) => r.data)]);
  const tokens = tokenRes.data;
  const modules = tokenRes.modules || [];
  body.innerHTML = html`
    <div class="grid cols-2">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.api.tokens_title')}</h2><button class="btn sm" id="new-token">${icon('plus')} ${at('settings.api.new_token')}</button></div>
        <p class="muted">${at('settings.api.tokens_hint_a')} <code>Authorization: Bearer &lt;token&gt;</code> ${at('settings.api.tokens_hint_b')} <code>/api/…</code></p>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('common.field.name')}</th><th>${at('settings.api.th_rights')}</th><th>${at('settings.api.last_used')}</th><th></th></tr></thead>
        <tbody>${tokens.length ? tokens.map((t) => html`<tr><td class="stack-title">${t.name}</td><td class="muted">${scopeLabel(t.scopes, modules)}</td><td class="muted">${t.last_used_at ? date(t.last_used_at) : '–'}</td>
        <td class="right"><button class="btn ghost sm" data-deltok="${t.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`) : html`<tr><td colspan="4" class="muted">${at('settings.api.tokens_empty')}</td></tr>`}</tbody></table></div>
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.api.hooks_title')}</h2><button class="btn sm" id="new-hook">${icon('plus')} ${at('settings.api.new_hook')}</button></div>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>URL</th><th>Event</th><th></th></tr></thead>
        <tbody>${hooks.length ? hooks.map((h) => html`<tr><td class="muted stack-title hook-url">${h.url}</td><td>${h.event}</td>
        <td class="right"><button class="btn ghost sm" data-delhook="${h.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`) : html`<tr><td colspan="3" class="muted">${at('settings.api.hooks_empty')}</td></tr>`}</tbody></table></div>
      </div>
    </div>`;

  const showToken = (res) =>
    openModal({
      title: at('settings.api.token_created'),
      bodyHtml: html`<p>${at('settings.api.token_once')}</p><div class="chip" style="word-break:break-all">${res.data.token}</div>`,
      footerHtml: '<button class="btn primary" data-close>OK</button>',
      onMount({ el, close }) {
        el.querySelector('[data-close]').onclick = () => {
          close();
          renderSettings(container, ctx);
        };
      },
    });
  $('#new-token', body).onclick = () =>
    openModal({
      title: at('settings.api.new_token_title'),
      bodyHtml: html`<form>
        <div class="field"><label>${at('common.field.name')}</label><input name="name" value="API-Token" maxlength="100"></div>
        <div class="field"><label>${at('settings.api.th_rights')}</label><select id="tok-scope">
          <option value="full">${at('settings.api.scope.full')}</option>
          <option value="read">${at('settings.api.scope.read')}</option>
          <option value="custom">${at('settings.api.scope.custom')}</option>
        </select></div>
        <div id="tok-modules" hidden>${modules.map(
          (m) => html`<div class="flex-between" style="padding:2px 0"><span>${m.label}</span><select data-scope="${m.id}">${['none', 'read', 'write'].map(
            (l) => html`<option value="${l}" ${l === READ_SCOPE(m.id) ? 'selected' : ''}>${levelLabel(l)}</option>`
          )}</select></div>`
        )}</div>
        <p class="muted">${at('settings.api.scope_hint')}</p>
        <div class="field"><label>${at('settings.api.confirm_password')}</label><input type="password" name="password" autocomplete="current-password" required></div>
        ${ctx.user?.totp_enabled ? html`<div class="field"><label>${at('settings.restore.totp')}</label><input name="code" inputmode="numeric" autocomplete="one-time-code"></div>` : ''}</form>`,
      footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('settings.action.create')}</button>`,
      onMount({ el, body: b2, close }) {
        const sel = /** @type {HTMLSelectElement} */ (b2.querySelector('#tok-scope'));
        const grid = /** @type {HTMLElement} */ (b2.querySelector('#tok-modules'));
        sel.onchange = () => {
          grid.hidden = sel.value !== 'custom';
        };
        el.querySelector('[data-cancel]').onclick = close;
        el.querySelector('[data-save]').onclick = async () => {
          const scopes =
            sel.value === 'custom'
              ? Object.fromEntries([...grid.querySelectorAll('select[data-scope]')].map((s) => [/** @type {HTMLSelectElement} */ (s).dataset.scope, /** @type {HTMLSelectElement} */ (s).value]))
              : sel.value;
          const form = formToObject(b2.querySelector('form'));
          try {
            const res = await api.post('/api-tokens', { name: form.name, scopes, password: form.password, code: form.code });
            close();
            showToken(res);
          } catch (e) {
            toast(e.message, 'error');
          }
        };
      },
    });
  $('#new-hook', body).onclick = () =>
    openModal({
      title: at('settings.api.hook_title'),
      bodyHtml: html`<form><div class="field"><label>URL</label><input name="url" placeholder="https://…" required></div>
      <div class="field"><label>Event</label><input name="event" value="*"></div></form>`,
      footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('settings.action.create')}</button>`,
      onMount({ el, body: b2, close }) {
        el.querySelector('[data-cancel]').onclick = close;
        el.querySelector('[data-save]').onclick = async () => {
          const created = (await api.post('/webhooks', formToObject(b2.querySelector('form')))).data;
          close();
          // Show the signature secret only this once (after that only the last characters)
          openModal({
            title: at('settings.api.toast.hook_created'),
            bodyHtml: html`<p class="muted">${at('settings.api.hook_secret_hint')}</p><div class="field"><input readonly value="${created.secret}" id="hook-secret"></div>`,
            footerHtml: html`<button class="btn primary" data-cancel>${at('common.action.close')}</button>`,
            onMount({ el: m, close: done }) {
              m.querySelector('[data-cancel]').onclick = done;
            },
          });
          renderSettings(container, ctx);
        };
      },
    });
  $$('[data-deltok]', body).forEach((b) => (b.onclick = async () => {
    await api.del(`/api-tokens/${b.dataset.deltok}`);
    renderSettings(container, ctx);
  }));
  $$('[data-delhook]', body).forEach((b) => (b.onclick = async () => {
    await api.del(`/webhooks/${b.dataset.delhook}`);
    renderSettings(container, ctx);
  }));
}

async function renderCustom(body, ctx, container) {
  const fields = (await api.get('/custom-fields')).data;
  body.innerHTML = html`
    <div class="card card-pad">
      <div class="section-title"><h2>${at('settings.custom.title')}</h2><button class="btn sm" id="new-cf">${icon('plus')} ${at('settings.custom.add')}</button></div>
      <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('settings.custom.th_entity')}</th><th>${at('common.field.name')}</th><th>${at('settings.custom.th_label')}</th><th>${at('settings.field.type')}</th><th></th></tr></thead>
      <tbody>${fields.length ? fields.map((f) => html`<tr><td>${f.entity}</td><td>${f.name}</td><td class="stack-title">${f.label}</td><td>${f.field_type}</td>
      <td class="right"><button class="btn ghost sm" data-delcf="${f.id}">${icon('trash', at('common.action.delete'))}</button></td></tr>`) : html`<tr><td colspan="5" class="muted">${at('settings.custom.empty')}</td></tr>`}</tbody></table></div>
    </div>`;
  $('#new-cf', body).onclick = () =>
    openModal({
      title: at('settings.custom.modal_title'),
      bodyHtml: html`<form><div class="form-row"><div class="field"><label>${at('settings.custom.th_entity')}</label><select name="entity">${['client', 'invoice', 'quote', 'product', 'expense', 'project']
        .map((e) => html`<option>${e}</option>`)}</select></div>
      <div class="field"><label>${at('settings.field.type')}</label><select name="field_type"><option value="text">${at('settings.custom.type_text')}</option><option value="number">${at('settings.custom.type_number')}</option><option value="date">${at('common.field.date')}</option></select></div></div>
      <div class="form-row"><div class="field"><label>${at('settings.custom.name_internal')}</label><input name="name" required></div>
      <div class="field"><label>${at('settings.custom.th_label')}</label><input name="label"></div></div></form>`,
      footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('settings.action.create')}</button>`,
      onMount({ el, body: b2, close }) {
        el.querySelector('[data-cancel]').onclick = close;
        el.querySelector('[data-save]').onclick = async () => {
          await api.post('/custom-fields', formToObject(b2.querySelector('form')));
          toast(at('settings.custom.toast.created'), 'success');
          close();
          renderSettings(container, ctx);
        };
      },
    });
  $$('[data-delcf]', body).forEach((b) => (b.onclick = async () => {
    await api.del(`/custom-fields/${b.dataset.delcf}`);
    renderSettings(container, ctx);
  }));
}

// Label and note as dictionary keys (text is resolved only when rendering); `file` = file name of the template
const IMPORT_KINDS = [
  { kind: 'clients', labelKey: 'settings.import.kind.clients', hintKey: 'settings.import.hint.clients', file: 'kunden-vorlage.csv' },
  { kind: 'products', labelKey: 'settings.import.kind.products', hintKey: 'settings.import.hint.products', file: 'produkte-vorlage.csv' },
  { kind: 'projects', labelKey: 'settings.import.kind.projects', hintKey: 'settings.import.hint.projects', file: 'projekte-vorlage.csv' },
  { kind: 'tasks', labelKey: 'settings.import.kind.tasks', hintKey: 'settings.import.hint.tasks', file: 'aufgaben-vorlage.csv' },
  { kind: 'time_entries', labelKey: 'settings.import.kind.time_entries', hintKey: 'settings.import.hint.time_entries', file: 'zeiten-vorlage.csv' },
  { kind: 'vendors', labelKey: 'settings.import.kind.vendors', hintKey: 'settings.import.hint.vendors', file: 'lieferanten-vorlage.csv' },
  { kind: 'expenses', labelKey: 'settings.import.kind.expenses', hintKey: 'settings.import.hint.expenses', file: 'ausgaben-vorlage.csv' },
  { kind: 'quotes', labelKey: 'settings.import.kind.quotes', hintKey: 'settings.import.hint.quotes', file: 'angebote-vorlage.csv' },
  { kind: 'invoices', labelKey: 'settings.import.kind.invoices', hintKey: 'settings.import.hint.invoices', file: 'rechnungen-vorlage.csv' },
  { kind: 'legacy_invoices', labelKey: 'settings.import.kind.legacy_invoices', hintKey: 'settings.import.hint.legacy_invoices', file: 'altbelege-vorlage.csv' },
  { kind: 'payments', labelKey: 'settings.import.kind.payments', hintKey: 'settings.import.hint.payments', file: 'zahlungen-vorlage.csv' },
];

async function renderImport(body, ctx) {
  const currency = ctx.company.currency || 'EUR';
  body.innerHTML = html`
    <div class="card card-pad" style="margin-bottom:16px">
      <strong>${at('settings.import.heading')}</strong>
      <ul style="margin:6px 0 0 18px">
        <li>${at('settings.import.intro_1')}</li>
        <li>${at('settings.import.intro_2')}</li>
        <li>${at('settings.import.intro_columns')}</li>
        <li>${at('settings.import.intro_3_a')} <em>${at('settings.import.dry_run')}</em>${at('settings.import.intro_3_b')}</li>
        <li>${at('settings.import.intro_legacy')}</li>
        <li>${at('settings.import.intro_4_a')} <strong>${at('settings.import.intro_4_draft')}</strong> ${at('settings.import.intro_4_b')}</li>
      </ul>
    </div>
    <div class="grid cols-2">
      ${IMPORT_KINDS.map((k) => html`
        <div class="card card-pad">
          <div class="section-title"><h2>${at('settings.import.card_title', { label: at(k.labelKey) })}</h2><button class="btn sm" data-tpl="${k.kind}">${at('settings.import.template')}</button></div>
          <p class="muted" style="margin:0 0 8px">${at(k.hintKey)}</p>
          <div class="field"><label for="imp-file-${k.kind}">${at('settings.import.file')}</label><input type="file" id="imp-file-${k.kind}" data-file="${k.kind}" accept=".csv,.txt"></div>
          <div class="field"><label for="imp-${k.kind}">${at('settings.import.csv_content')}</label><textarea id="imp-${k.kind}" rows="4"></textarea></div>
          <div id="imp-columns-${k.kind}"></div>
          <div class="inline">
            <button class="btn" data-run="${k.kind}" data-dry="1">${at('settings.import.dry_run')}</button>
            <button class="btn primary" data-run="${k.kind}">${at('common.action.import')}</button>
          </div>
          <div id="imp-result-${k.kind}"></div>
        </div>`)}
    </div>`;
  IMPORT_KINDS.forEach((k) => {
    const content = $(`#imp-${k.kind}`, body);
    const columns = columnAssignment({ host: $(`#imp-columns-${k.kind}`, body), kind: k.kind, url: `/import/${k.kind}/columns` });
    const clearResult = () => $(`#imp-result-${k.kind}`, body).replaceChildren();
    $(`[data-tpl="${k.kind}"]`, body).onclick = () =>
      downloadPdf(`/import/templates/${k.kind}`, k.file).catch((e) => toast(e.message, 'error'));
    $(`[data-file="${k.kind}"]`, body).onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      content.value = await readCsvFile(f);
      clearResult();
      await columns.load(content.value);
    };
    content.oninput = debounce(() => {
      if (columns.shows(content.value)) return;
      clearResult();
      columns.load(content.value);
    });
    $$(`[data-run="${k.kind}"]`, body).forEach((btn) => (btn.onclick = async () => {
      const csv = content.value;
      if (!csv.trim()) return toast(at('settings.import.toast.empty'), 'error');
      const dry = !!btn.dataset.dry;
      const buttons = $$(`[data-run="${k.kind}"]`, body);
      buttons.forEach((b) => (b.disabled = true));
      try {
        const input = await columns.input(csv);
        if (!input) return;
        const res = (await api.post(`/import/${k.kind}${dry ? '?dry_run=1' : ''}`, input)).data;
        if (!dry && res.created) columns.remember();
        const label = at(k.labelKey);
        $(`#imp-result-${k.kind}`, body).innerHTML = importResultHtml(res, label, res.totals && at('settings.import.totals', { total: money(res.totals.total, currency), paid: money(res.totals.paid, currency), open: money(res.totals.open, currency) }));
        toast(dry ? at('settings.import.toast.dry', { created: res.created, label, skipped: res.skipped }) : at('settings.import.toast.done', { created: res.created, label, skipped: res.skipped }), res.errors.length ? 'info' : 'success');
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    }));
  });
}

// Payment methods of the provider cards: key of the label per method
const GATEWAY_METHOD_KEY = {
  credit_card: 'common.method.credit_card',
  sepa: 'common.method.sepa',
  paypal: 'common.method.paypal',
  bank_transfer: 'settings.payments.method_bank_transfer',
};

async function renderPaymentsSettings(body, container, ctx) {
  const c = (await api.get('/settings/company')).data;
  ctx.company.online_payment = c.online_payment; // may have just changed below; documents ask for it before issuing
  const gateways = (await api.get('/gateways')).data;
  body.innerHTML = html`
    <div class="grid cols-2">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.payments.bank_title')}</h2></div>
        <form id="bank-form">
          <div class="field"><label>${at('settings.payments.bank_details')}</label><textarea name="bank_details" placeholder="${at('settings.payments.bank_details_ph')}">${c.bank_details}</textarea>
            <small class="muted">${at('settings.payments.bank_details_hint')}</small></div>
          <div class="field"><label class="inline"><input type="checkbox" name="girocode" style="width:auto" ${c.girocode ? 'checked' : ''}> ${at('settings.payments.girocode')}</label>
            <small class="muted">${at('settings.payments.girocode_hint')}</small></div>
          <div class="field"><label>${at('settings.payments.tax_mode')}</label><select name="default_tax_mode">
            ${[['standard', 'settings.payments.tax_mode.standard'], ['reverse_charge', 'settings.payments.tax_mode.reverse_charge'], ['intra_eu', 'settings.payments.tax_mode.intra_eu'], ['export', 'settings.payments.tax_mode.export']]
              .map(([v, labelKey]) => html`<option value="${v}" ${c.default_tax_mode === v ? 'selected' : ''}>${at(labelKey)}</option>`)}
          </select></div>
          <div class="field"><label>${at('settings.payments.portal_welcome')}</label><textarea name="portal_welcome">${c.portal_welcome}</textarea></div>
          <button class="btn primary" type="submit">${at('common.action.save')}</button>
        </form>
      </div>
    </div>
    <div class="section-title mt-16"><h2>${at('settings.payments.gateways_title')}</h2></div>
    <p class="muted">${at('settings.payments.gateways_intro')}</p>
    <div class="grid cols-2">${gateways.map((g) => html`
      <div class="card card-pad">
        <div class="section-title"><h2>${g.label}</h2><span class="chip">${g.configured ? at('settings.payments.configured') : at('settings.payments.not_configured')}</span></div>
        ${g.config_error ? html`<p class="muted" role="alert">${g.config_error}</p>` : ''}
        <form class="gateway-form" data-gateway="${g.gateway}">
          <div class="field"><label><input type="checkbox" name="enabled" ${g.enabled ? 'checked' : ''}> ${at('settings.payments.portal_enabled')}</label></div>
          ${g.gateway === 'bank_transfer' ? '' : html`<div class="field"><label><input type="checkbox" name="test_mode" ${g.test_mode ? 'checked' : ''}> ${at('settings.payments.test_mode')}</label></div>`}
          ${(g.fields || []).map((f) => html`
            <div class="field"><label>${f.label}</label>
              <input data-config-field="${f.key}" type="${f.secret ? 'password' : 'text'}" autocomplete="off"
                value="${f.secret ? '' : g.config[f.key] || ''}"
                placeholder="${f.secret && g.secrets[f.key]?.set ? at('settings.payments.secret_kept') : f.placeholder || ''}">
            </div>`)}
          <div class="field"><label>${at('settings.payments.methods')}</label>
            <div class="inline">${(g.supported_methods || []).map((m) => html`
              <label><input type="checkbox" name="methods" value="${m}" ${g.methods.includes(m) ? 'checked' : ''}> ${GATEWAY_METHOD_KEY[m] ? at(GATEWAY_METHOD_KEY[m]) : m}</label>
            `)}</div>
          </div>
          ${g.webhook_url ? html`<div class="field"><label>${at('settings.payments.webhook_url')}</label><input readonly value="${g.webhook_url}" aria-label="${at('settings.payments.webhook_url_aria')}"></div>` : ''}
          <div class="inline"><button class="btn primary" type="submit">${at('common.action.save')}</button>
            ${g.gateway !== 'bank_transfer' ? html`<button class="btn" type="button" data-test>${at('settings.payments.test_connection')}</button>` : ''}
            ${g.webhook_url ? html`<button class="btn" type="button" data-rotate-webhook>${at('settings.payments.rotate_webhook')}</button>` : ''}</div>
        </form>
      </div>`)}</div>`;
  markCompanyNeeds(body);
  $('#bank-form', body).onsubmit = async (e) => {
    e.preventDefault();
    const girocode = /** @type {HTMLInputElement} */ (e.target.querySelector('[name=girocode]')).checked;
    try {
      const saved = formToObject(e.target);
      await api.put('/settings/company', { ...saved, girocode });
      ctx.company.bank_details = saved.bank_details; // documents ask for it before issuing
      toast(at('common.state.saved'), 'success');
      const back = backTarget();
      if (back) location.hash = back;
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $$('.gateway-form', body).forEach((form) => {
    const id = form.dataset.gateway;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const config = Object.fromEntries($$('[data-config-field]', form).map((input) => [input.dataset.configField, input.value]));
      const methods = $$('[name="methods"]:checked', form).map((input) => input.value);
      try {
        await api.put(`/gateways/${id}`, {
          enabled: form.elements.namedItem('enabled').checked,
          test_mode: id === 'bank_transfer' ? false : form.elements.namedItem('test_mode').checked,
          methods,
          config,
        });
        toast(at('settings.payments.toast.gateway_saved', { gateway: id }), 'success');
        await renderPaymentsSettings(body, container, ctx);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const rotateButton = $('[data-rotate-webhook]', form);
    if (rotateButton) rotateButton.onclick = async () => {
      if (!(await confirmDialog(at('settings.payments.confirm_rotate_webhook')))) return;
      try {
        await api.post(`/gateways/${id}/rotate-webhook-key`);
        toast(at('settings.payments.toast.webhook_rotated'), 'success');
        await renderPaymentsSettings(body, container, ctx);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const testButton = $('[data-test]', form);
    if (testButton) testButton.onclick = async () => {
      try {
        const result = (await api.post(`/gateways/${id}/test`)).data;
        toast(result.message || at('settings.payments.toast.connection_ok'), 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
}

const DATEV_REASONS = { tax_rate: 'settings.export.datev_skip.tax_rate', currency: 'settings.export.datev_skip.currency', vat_id: 'settings.export.datev_skip.vat_id', vat_payment: 'settings.export.datev_skip.vat_payment', country: 'settings.export.datev_skip.country', split: 'settings.export.datev_skip.split', import_vat: 'settings.export.datev_skip.import_vat', recipient_owes: 'settings.export.datev_skip.recipient_owes', total: 'settings.export.datev_skip.total' };

/** What the downloaded DATEV batch contains, and which documents are missing from it and why. */
function datevResult(check) {
  const list = (documents, intro) => (documents.length ? html`<p>${at(intro, { count: documents.length })}</p>
      <ul>${documents.slice(0, 20).map((s) => html`<li>${at(`settings.export.datev_type.${s.type}`)} ${s.type === 'invoice' ? html`<a href="#/invoices/${s.id}">${s.number}</a>` : s.number}: ${at(DATEV_REASONS[s.reason])}</li>`)}</ul>
      ${documents.length > 20 ? html`<p>${at('settings.export.datev_more', { count: documents.length - 20 })}</p>` : ''}` : '');
  // Documents whose VAT belongs to another month than the one in the file, one sentence per reason
  const otherMonth = { service_month: 'settings.export.datev_service_month', refund_month: 'settings.export.datev_refund_month' };
  const months = Object.entries(otherMonth).map(([reason, text]) => ({ text, found: check.review.filter((r) => r.reason === reason) })).filter((m) => m.found.length);
  return html`<div class="export-note">
    <p><strong>${at('settings.export.datev_count', { count: check.bookings })}</strong></p>
    ${check.numbers_missing ? html`<p>${at('settings.export.datev_numbers_missing')}</p>` : ''}
    ${list(check.skipped, 'settings.export.datev_skipped')}
    ${list(check.review.filter((r) => !otherMonth[r.reason]), 'settings.export.datev_review')}
    ${check.legacy.count ? html`<p>${at('settings.export.datev_legacy', { count: check.legacy.count, list: check.legacy.numbers.join(', ') + (check.legacy.count > check.legacy.numbers.length ? ' …' : '') })}</p>` : ''}
    ${months.map(({ text, found }) => html`<p>${at(text, { count: found.length, list: found.slice(0, 20).map((r) => r.number).join(', ') + (found.length > 20 ? ' …' : '') })}</p>`)}
  </div>`;
}

async function renderExport(body, ctx) {
  const c = ctx.company;
  const from = `${new Date().getFullYear()}-01-01`;
  const to = todayIso();
  const dl = (path, name) => downloadPdf(path, name).catch((e) => toast(e.message, 'error'));
  body.innerHTML = html`
    <div class="card card-pad">
      <div class="section-title"><h2>${at('settings.export.title')}</h2></div>
      <div class="form-row"><div class="field"><label>${at('settings.export.from')}</label><input type="date" id="ex-from" value="${from}"></div>
      <div class="field"><label>${at('settings.export.to')}</label><input type="date" id="ex-to" value="${to}"></div></div>
      <div class="btn-group">
        <button class="btn" data-ex="invoices">${at('settings.export.invoices')}</button>
        <button class="btn" data-ex="expenses">${at('settings.export.expenses')}</button>
        <button class="btn" data-ex="payments">${at('settings.export.payments')}</button>
        <button class="btn" data-ex="clients">${at('settings.export.clients')}</button>
        <button class="btn" data-ex="products">${at('settings.export.products')}</button>
        <button class="btn primary" data-ex="datev">${at('settings.export.datev')}</button>
      </div>
      <div id="datev-result" role="status"></div>
    </div>
    ${ctx.can('admin', 'write') ? html`<div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.export.all_title')}</h2></div>
      <p class="muted export-all-text">${at('settings.export.all_intro')}</p>
      <p class="muted export-all-text">${at('settings.export.all_private')}</p>
      <button class="btn" id="ex-all">${icon('download')} ${at('settings.export.all_button')}</button>
      <p class="muted export-all-text" id="ex-all-status" role="status"></p>
    </div>` : ''}
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.export.datev_title')}</h2></div>
      <p class="muted">${at('settings.export.datev_intro')}</p>
      <form id="datev-form">
        <div class="form-row-3"><div class="field"><label for="datev-consultant">${at('settings.export.datev_consultant')}</label><input id="datev-consultant" name="datev_consultant_number" inputmode="numeric" maxlength="7" value="${c.datev_consultant_number}"></div>
        <div class="field"><label for="datev-client">${at('settings.export.datev_client')}</label><input id="datev-client" name="datev_client_number" inputmode="numeric" maxlength="5" value="${c.datev_client_number}"></div>
        <div class="field"><label for="datev-chart">${at('settings.export.datev_chart')}</label><select id="datev-chart" name="datev_chart">${['03', '04'].map((v) => html`<option value="${v}" ${c.datev_chart === v ? 'selected' : ''}>SKR ${v}</option>`)}</select></div></div>
        <p class="muted">${at('settings.export.datev_accounts_hint')}</p>
        <div class="datev-accounts">${Object.keys(DATEV_ACCOUNTS).map((name) => html`
          <div class="field"><label for="${name}">${at(`settings.export.${name}`)}</label><input id="${name}" name="${name}" inputmode="numeric" maxlength="9" value="${c[name]}"></div>`)}
        </div>
        <button class="btn primary" type="submit">${at('settings.export.datev_save')}</button>
      </form>
    </div>`;
  const chart = $('#datev-chart', body);
  const showDefaults = () => {
    for (const [name, defaults] of Object.entries(DATEV_ACCOUNTS)) $(`#${name}`, body).placeholder = defaults[chart.value];
  };
  chart.onchange = showDefaults;
  showDefaults();
  const all = $('#ex-all', body);
  if (all) {
    all.onclick = async () => {
      const status = $('#ex-all-status', body);
      status.textContent = '';
      all.disabled = true;
      try {
        // The browser saves the file itself while it arrives; it can be larger than the memory of a tab
        const { url } = (await api.post('/exports/company')).data;
        const a = document.createElement('a');
        a.href = url;
        a.download = '';
        document.body.append(a);
        a.click();
        a.remove();
        status.textContent = at('settings.export.all_started');
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        all.disabled = false;
      }
    };
  }
  $$('[data-ex]', body).forEach((b) => {
    b.onclick = async () => {
      const q = `?from=${$('#ex-from', body).value}&to=${$('#ex-to', body).value}`;
      const type = b.dataset.ex;
      if (type === 'datev') {
        const result = $('#datev-result', body);
        result.innerHTML = '';
        b.disabled = true;
        try {
          const check = (await api.get(`/exports/datev/check${q}`)).data;
          await downloadPdf(`/exports/datev.csv${q}`, `EXTF_Buchungsstapel_${check.from}_${check.to}.csv`);
          result.innerHTML = datevResult(check);
        } catch (e) {
          toast(e.message, 'error');
        } finally {
          b.disabled = false;
        }
        return;
      }
      const names = { invoices: 'rechnungen.csv', expenses: 'ausgaben.csv', payments: 'zahlungen.csv', clients: 'kunden.csv', products: 'produkte.csv' };
      dl(`/exports/${type}.csv${q}`, names[type]);
    };
  });
  $('#datev-form', body).onsubmit = async (e) => {
    e.preventDefault();
    await api.put('/settings/company', formToObject(e.target));
    Object.assign(c, formToObject(e.target));
    toast(at('settings.export.toast.datev_saved'), 'success');
  };
}

/* ------------------------------------------------------------------ *
 * Backups (instance admins only, concerns all companies)
 * ------------------------------------------------------------------ */
const BACKUP_KIND = { manual: 'settings.backup.kind.manual', auto: 'settings.backup.kind.auto', 'pre-restore': 'settings.backup.kind.pre_restore', update: 'settings.backup.kind.update' };
const fileSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`);

async function renderBackup(body, ctx) {
  const [res, restores] = await Promise.all([api.get('/backups'), api.get('/backups/restores').then((r) => r.data)]);
  const list = res.data;
  const tools = res.tools || {};
  body.innerHTML = html`
    <div class="grid cols-2">
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.backup.title')}</h2><button class="btn primary" id="bk-create">${at('settings.backup.create')}</button></div>
        <p class="muted" style="margin-top:0">${at('settings.backup.intro_a')} <strong>${at('settings.backup.all_companies')}</strong> ${at('settings.backup.intro_b')}</p>
        ${
          tools.compatible
            ? html`<p class="muted" style="margin-bottom:0;font-size:12px">${[tools.pg_dump_version, tools.pg_restore_version].filter(Boolean).join(' · ')}</p>`
            : html`<p style="margin-bottom:0"><span class="badge overdue">${at('settings.backup.attention')}</span> ${at('settings.backup.tools_warning', { version: [tools.pg_dump_version, tools.pg_restore_version].filter(Boolean).join(' / ') || at('settings.backup.not_found'), server: String(tools.server_major ?? '?') })}</p>`
        }
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('settings.backup.from_file_title')}</h2></div>
        <p class="muted" style="margin-top:0">${at('settings.backup.from_file_text')}</p>
        <div class="inline"><input type="file" id="bk-file" accept=".gz,.tgz,application/gzip" style="width:auto"><button class="btn danger" id="bk-upload">${at('settings.backup.restore_upload')}</button></div>
      </div>
    </div>
    <div class="card mt-16"><div class="table-wrap"><table class="stack">
      <thead><tr><th>${at('settings.backup.th_created')}</th><th>${at('common.field.type')}</th><th class="num">${at('settings.backup.th_size')}</th><th class="num">${at('settings.backup.th_companies')}</th><th>${at('settings.backup.th_file')}</th><th></th></tr></thead>
      <tbody>${
        list.length
          ? list
              .map(
                (b) => html`<tr>
        <td class="stack-title">${dateTime(b.created_at)}</td>
        <td><span class="badge ${b.kind === 'pre-restore' || b.kind === 'update' ? 'partial' : 'neutral'}">${BACKUP_KIND[b.kind] ? at(BACKUP_KIND[b.kind]) : b.kind}</span></td>
        <td class="num">${fileSize(b.size)}</td>
        <td class="num">${b.companies_count ?? '–'}</td>
        <td class="muted" style="font-size:12px">${b.name}</td>
        <td class="right" style="white-space:nowrap">
          <button class="btn sm" data-bk-dl="${b.name}" title="${at('common.action.download')}">${icon('download')}</button>
          <button class="btn sm" data-bk-restore="${b.name}">${at('settings.backup.restore')}</button>
          ${b.deletable ? html`<button class="btn ghost sm" data-bk-del="${b.name}" title="${at('common.action.delete')}">${icon('trash', at('common.action.delete'))}</button>` : ''}
        </td></tr>`
              )
          : html`<tr><td colspan="6" class="muted">${at('settings.backup.empty')}</td></tr>`
      }</tbody>
    </table></div></div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.backup.restores_title')}</h2></div>
      ${
        restores.length
          ? html`<div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('settings.backup.th_time')}</th><th>${at('settings.backup.th_source')}</th><th>${at('settings.backup.th_safety')}</th><th>${at('settings.backup.th_result')}</th></tr></thead><tbody>
        ${restores
          .map(
            (r) => html`<tr><td class="stack-title">${dateTime(r.at)}</td><td>${r.backup || ''}</td><td class="muted" style="font-size:12px">${r.pre_restore_backup || '–'}</td>
          <td>${r.ok ? html`<span class="badge paid">${at('settings.backup.result_ok')}</span>` : html`<span class="badge overdue">${at('settings.backup.result_failed')}</span> <span class="muted">${r.error || ''}</span>`}</td></tr>`
          )}
      </tbody></table></div>`
          : html`<p class="muted" style="margin:0">${at('settings.backup.restores_empty')}</p>`
      }
    </div>`;

  const reload = () => renderBackup(body, ctx);
  const createBtn = $('#bk-create', body);
  createBtn.onclick = async () => {
    createBtn.disabled = true;
    createBtn.textContent = at('settings.backup.creating');
    try {
      const r = await api.post('/backups');
      toast(at('settings.backup.toast.created', { name: r.data.name }), 'success');
      await reload();
    } catch (err) {
      toast(err.message, 'error');
      createBtn.disabled = false;
      createBtn.textContent = at('settings.backup.create');
    }
  };
  $$('[data-bk-dl]', body).forEach((b) => {
    b.onclick = () => downloadFile(`/backups/${encodeURIComponent(b.dataset.bkDl)}/download`, b.dataset.bkDl).catch((e) => toast(e.message, 'error'));
  });
  $$('[data-bk-del]', body).forEach((b) => {
    b.onclick = async () => {
      if (!(await confirmDialog(at('settings.backup.confirm_delete', { name: b.dataset.bkDel })))) return;
      try {
        await api.del(`/backups/${encodeURIComponent(b.dataset.bkDel)}`);
        toast(at('settings.backup.toast.deleted'), 'success');
        await reload();
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  });
  $$('[data-bk-restore]', body).forEach((b) => {
    const name = b.dataset.bkRestore;
    b.onclick = () => confirmRestore(ctx, name, (creds) => api.post(`/backups/${encodeURIComponent(name)}/restore`, creds), name);
  });
  $('#bk-upload', body).onclick = () => {
    const file = $('#bk-file', body).files[0];
    if (!file) return toast(at('settings.backup.toast.choose_file'), 'error');
    confirmRestore(ctx, file.name, (creds) => {
      const form = new FormData();
      form.append('file', file);
      form.append('password', creds.password);
      if (creds.totp) form.append('totp', creds.totp);
      return api.upload('/backups/restore-upload', form);
    });
  };
}

/** Confirmation of a restore with the password (and the 2FA code, if used). */
function confirmRestore(ctx, label, run, impactOf = '') {
  openModal({
    title: at('settings.restore.title'),
    bodyHtml: html`
      <p style="margin-top:0"><strong>${at('settings.restore.warning_label')}</strong> ${at('settings.restore.text_a')} <strong>${at('settings.backup.all_companies')}</strong> ${at('settings.restore.text_b')} <em>${label}</em>${at('settings.restore.text_c')}</p>
      <p class="muted">${at('settings.restore.maintenance')}</p>
      <div id="rs-impact"></div>
      <div class="field"><label>${at('settings.restore.password')}</label><input type="password" id="rs-pw" autocomplete="current-password"></div>
      ${ctx.user?.totp_enabled ? html`<div class="field"><label>${at('settings.restore.totp')}</label><input id="rs-totp" inputmode="numeric" autocomplete="one-time-code"></div>` : ''}
      <p class="muted" id="rs-status" style="margin-bottom:0"></p>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn danger" data-ok>${at('settings.restore.run')}</button>`,
    onMount({ el, close }) {
      const okBtn = $('[data-ok]', el);
      $('[data-cancel]', el).onclick = close;
      // Whatever was created after the backup is missing afterwards: show it first. The button stays locked until the
      // effect
      // is known and – if there are losses, or if they cannot be determined – has been confirmed explicitly.
      okBtn.disabled = true;
      const box = $('#rs-impact', el);
      if (impactOf) box.innerHTML = html`<p class="muted"><span class="spinner"></span> ${at('settings.restore.impact_loading')}</p>`;
      const askToConfirm = (content) => {
        box.innerHTML = html`${content}<label class="inline impact-confirm"><input type="checkbox" id="rs-impact-ok"> <span>${at('settings.restore.impact_confirm')}</span></label>`;
        $('#rs-impact-ok', el).onchange = (e) => { okBtn.disabled = !e.target.checked; };
      };
      if (!impactOf) {
        askToConfirm(html`<p class="muted">${at('settings.restore.impact_upload')}</p>`);
      } else {
        api.get(`/backups/${encodeURIComponent(impactOf)}/impact`).then((r) => {
          const lost = r.data.lost;
          if (lost && (lost.firmen.length || lost.benutzer.length)) {
            askToConfirm(html`<p><span class="badge overdue">${at('settings.restore.impact_badge')}</span> ${at('settings.restore.impact_text')}</p>
              <ul>${lost.firmen.map((f) => html`<li>${at('settings.restore.impact_item', {
                company: f.name,
                parts: [f.chain_links ? at('settings.restore.impact_links', { n: f.chain_links }) : '', f.archive_versions ? at('settings.restore.impact_versions', { n: f.archive_versions }) : ''].filter(Boolean).join(', '),
              })}${f.abweichend ? ` ${at('settings.restore.impact_diverged')}` : ''}</li>`)}
              ${lost.benutzer.length ? html`<li>${at('settings.restore.impact_users', { n: lost.benutzer.length, names: lost.benutzer.slice(0, 5).map((u) => u.email).join(', ') })}</li>` : ''}</ul>`);
          } else if (lost === null) {
            askToConfirm(html`<p class="muted">${at('settings.restore.impact_unknown')}</p>`);
          } else {
            box.innerHTML = '';
            okBtn.disabled = false; // nothing is lost
          }
        }).catch(() => askToConfirm(html`<p class="muted">${at('settings.restore.impact_error')}</p>`));
      }
      okBtn.onclick = async () => {
        const password = $('#rs-pw', el).value;
        if (!password) return toast(at('settings.restore.toast.password_required'), 'error');
        okBtn.disabled = true;
        $('#rs-status', el).innerHTML = html`<span class="spinner"></span> ${at('settings.restore.running')}`;
        try {
          const totpInput = $('#rs-totp', el);
          const res = await run({ password, totp: totpInput ? totpInput.value : '' });
          const verify = res.data.verify || [];
          const failed = verify.filter((v) => !v.ok);
          close();
          openModal({
            title: at('settings.restore.done_title'),
            bodyHtml: html`<p style="margin-top:0">${at('settings.restore.done_a')} <strong>${dateTime(res.data.backup_created_at)}</strong> ${at('settings.restore.done_b')}</p>
              <p>${at('settings.restore.gobd_check')} ${
                failed.length
                  ? html`<span class="badge overdue">${at('settings.restore.failed_badge', { failed: failed.length, n: verify.length })}</span> ${at('settings.restore.check_archive')}`
                  : html`<span class="badge paid">${at('settings.restore.chain_ok')}</span> ${at('settings.restore.companies_count', { n: verify.length })}`
              }</p>
              <p class="muted" style="margin-bottom:0">${at('settings.restore.pre_saved', { name: res.data.pre_restore_backup })}</p>`,
            footerHtml: html`<button class="btn primary" data-reload>${at('settings.restore.reload')}</button>`,
            onMount: ({ el: m }) => {
              $('[data-reload]', m).onclick = () => location.reload();
            },
          });
        } catch (err) {
          const checkbox = $('#rs-impact-ok', el);
          okBtn.disabled = checkbox ? !checkbox.checked : false;
          $('#rs-status', el).textContent = '';
          toast(err.message, 'error');
        }
      };
    },
  });
}

/* ------------------------------------------------------------------ *
 * System & errors (monitoring, instance admins only)
 * ------------------------------------------------------------------ */
/**
 * Database time stamp ('YYYY-MM-DD HH:MM:SS', server time) unchanged as a date (language of the interface) with
 * 'HH:MM'.
 */
const dbTime = (v) => (v ? `${date(v)} ${String(v).slice(11, 16)}` : '–');

function uptimeLabel(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? at('settings.system.uptime_dh', { d, h }) : h ? at('settings.system.uptime_hm', { h, m }) : at('settings.system.uptime_m', { m });
}

async function renderSystem(body, ctx, filter = '0') {
  const [alerts, st, errs] = await Promise.all([loadFailureAlerts(ctx), api.get('/monitoring/status').then((r) => r.data), api.get(`/monitoring/errors?resolved=${filter}&limit=100`)]);
  const last = st.backup.last;
  const backupAgeDays = last ? (Date.now() - new Date(last.created_at).getTime()) / 86400000 : Infinity;
  const onOff = (on, text) => html`<span class="badge ${on ? 'paid' : 'neutral'}">${on ? at('settings.state.active') : at('settings.state.off')}</span> <span class="muted">${text}</span>`;
  body.innerHTML = html`
    <div class="grid cols-4">
      <div class="card kpi ${st.db.ok ? 'success' : 'danger'}"><div class="label">${at('settings.system.db')}</div><div class="value">${st.db.ok ? at('settings.system.db_ok') : at('settings.system.db_error')}</div>
        <div class="sub">${at('settings.system.pool', { n: num(st.db.pool.total), waiting: st.db.pool.waiting })}</div></div>
      <div class="card kpi ${st.errors.open ? 'danger' : 'success'}"><div class="label">${at('settings.system.open_errors')}</div><div class="value">${st.errors.open ?? '–'}</div>
        <div class="sub">${at('settings.system.server_errors', { n: num(st.requests.server_errors) })}</div></div>
      <div class="card kpi ${backupAgeDays > 7 ? 'warning' : 'success'}"><div class="label">${at('settings.system.last_backup')}</div><div class="value">${last ? date(last.created_at) : at('settings.system.no_backup')}</div>
        <div class="sub">${st.backup.auto_interval_h ? at('settings.system.auto_backup', { hours: st.backup.auto_interval_h }) : at('settings.system.no_auto_backup')}</div></div>
      <div class="card kpi accent"><div class="label">${at('settings.system.uptime')}</div><div class="value">${uptimeLabel(st.uptime_s)}</div>
        <div class="sub">${at('settings.system.version', { version: st.version, node: st.node })}</div></div>
    </div>
    <div class="card card-pad mt-16">
      <div class="section-title"><h2>${at('settings.system.services')}</h2></div>
      <div class="grid cols-2">
        <div>${at('settings.system.scheduler')} ${onOff(st.scheduler.enabled, st.scheduler.last_run_at ? at('settings.system.scheduler_last_run', { time: dateTime(st.scheduler.last_run_at), n: num(st.scheduler.last_error_count) }) : at('settings.system.scheduler_no_run'))}</div>
        <div>Sentry: ${onOff(st.sentry.enabled, st.sentry.enabled ? at('settings.system.sentry_on') : at('settings.system.sentry_off'))}</div>
        <div>${at('settings.system.metrics')} ${onOff(st.metrics.enabled, st.metrics.enabled ? at('settings.system.metrics_on') : at('settings.system.metrics_off'))}</div>
        <div>${at('settings.system.maintenance')} ${st.maintenance.active ? html`<span class="badge overdue">${at('settings.state.active')}</span> <span class="muted">${st.maintenance.reason}</span>` : html`<span class="badge neutral">${at('settings.state.off')}</span>`}</div>
      </div>
    </div>
    ${failureAlertsList(alerts)}
    <div class="card mt-16">
      <div class="card-pad section-title" style="margin-bottom:0">
        <h2>${at('settings.system.errors_title', { total: errs.total })}</h2>
        <div class="inline">
          <select id="err-filter" style="width:auto">
            ${[['0', 'settings.system.filter.open'], ['1', 'settings.system.filter.resolved'], ['all', 'settings.system.filter.all']].map(([v, labelKey]) => html`<option value="${v}" ${v === filter ? 'selected' : ''}>${at(labelKey)}</option>`)}
          </select>
          <button class="btn sm" id="err-clear">${at('settings.system.clear_resolved')}</button>
        </div>
      </div>
      <div class="table-wrap"><table class="stack stack-full">
        <thead><tr><th>${at('settings.system.th_last')}</th><th class="num">${at('settings.system.th_count')}</th><th>${at('settings.system.th_source')}</th><th>${at('settings.system.th_error')}</th><th>${at('settings.system.th_path')}</th><th>${at('settings.system.th_request_id')}</th><th></th></tr></thead>
        <tbody>${
          errs.data.length
            ? errs.data
                .map(
                  (e) => html`<tr>
          <td style="white-space:nowrap">${dbTime(e.last_seen)}</td>
          <td class="num">${e.count}</td>
          <td><span class="badge neutral">${e.source}</span></td>
          <td class="stack-title">${e.name}: ${e.message}</td>
          <td class="muted" style="font-size:12px">${e.last_method || ''} ${e.last_path || ''}</td>
          <td class="muted" style="font-size:11px">${e.last_request_id || '–'}</td>
          <td class="right" style="white-space:nowrap"><button class="btn sm" data-err-show="${e.id}">${at('common.action.details')}</button>
            ${e.resolved ? '' : html`<button class="btn sm" data-err-resolve="${e.id}">${at('settings.system.resolve')}</button>`}</td></tr>`
                )
            : html`<tr><td colspan="7" class="muted">${at('settings.system.no_errors')}</td></tr>`
        }</tbody>
      </table></div>
    </div>`;

  const redraw = (f = filter) => renderSystem(body, ctx, f);
  $('#err-filter', body).onchange = (e) => redraw(e.target.value);
  $('#err-clear', body).onclick = async () => {
    const r = await api.del('/monitoring/errors');
    toast(at('settings.system.toast.cleared', { n: num(r.deleted) }), 'success');
    redraw();
  };
  $$('[data-err-resolve]', body).forEach((b) => {
    b.onclick = async () => {
      await api.post(`/monitoring/errors/${b.dataset.errResolve}/resolve`);
      toast(at('settings.system.toast.resolved'), 'success');
      redraw();
    };
  });
  $$('[data-err-show]', body).forEach((b) => {
    b.onclick = async () => {
      const e = (await api.get(`/monitoring/errors/${b.dataset.errShow}`)).data;
      openModal({
        title: `${e.name}: ${e.message}`.slice(0, 120),
        wide: true,
        onMount: null,
        bodyHtml: html`<p class="muted" style="margin-top:0">${at('settings.system.detail_line', {
            count: e.count,
            first: dbTime(e.first_seen),
            last: dbTime(e.last_seen),
            source: e.source,
            status: String(e.last_status ?? '–'),
            requestId: e.last_request_id || '–',
          })}</p>
          <pre style="white-space:pre-wrap;font-size:11px;max-height:50vh;overflow:auto;margin:0">${e.stack}</pre>`,
      });
    };
  });
}

/** Name and description of a PDF design in the language of the interface; unknown designs show the server's text. */
function designText(d, field) {
  const key = `settings.company.design.${d.id}.${field}`;
  const text = at(key);
  return text === key ? d[field] : text;
}

/** Way back from `#/settings?tab=company&back=#/invoices/7` – only to a document, never to foreign addresses. */
function backTarget() {
  const back = new URLSearchParams(location.hash.split('?')[1] || '').get('back') || '';
  return /^#\/(invoices|quotes)\/\d+$/.test(back) ? back : '';
}

/** Fields per finding (`need=phone,address`): from the XRechnung check or from the question when issuing. */
const NEED_FIELDS = { name: ['name'], street: ['address1'], email: ['email'], phone: ['phone'], address: ['postal_code', 'city'], country: ['country'], vat_number: ['vat_number', 'tax_number'], bank_details: ['bank_details'] };

/** If the way comes from the XRechnung check: mark missing fields, explain briefly, jump to the first. */
function markCompanyNeeds(body) {
  const need = (new URLSearchParams(location.hash.split('?')[1] || '').get('need') || '').split(',').filter((n) => NEED_FIELDS[n]);
  if (!need.length) return;
  const inputs = need.flatMap((n) => NEED_FIELDS[n]).map((name) => $(`#company-form [name="${name}"], #bank-form [name="${name}"]`, body)).filter(Boolean);
  if (!inputs.length) return;
  inputs.forEach((input) => input.closest('.field')?.classList.add('need'));
  const note = document.createElement('p');
  note.className = 'need-note';
  note.textContent = at(backTarget() ? 'settings.company.need_back' : 'settings.company.need');
  inputs[0].closest('form')?.before(note);
  inputs[0]?.focus();
  inputs[0]?.scrollIntoView({ block: 'center' });
}
