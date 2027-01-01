import { api } from '../api.js';
import { $, $$, money, date, legacyBadge, toast, openModal, confirmDialog, emptyState, html } from '../ui.js';
import { checkNumbers, numberOf, numeric } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/dunning.js';

const HISTORY_STATUS = { sent: 'dunning.history.status.sent', simulated: 'dunning.history.status.simulated', failed: 'dunning.history.status.failed' };
/** Label of the sending status of a reminder (unknown values stay unchanged). */
const historyStatus = (s) => (HISTORY_STATUS[s] ? at(HISTORY_STATUS[s]) : s);

/** After several failures in a row a run stops: `remaining` were not tried. */
const runToast = (/** @type {{ count: number, failed: number, remaining: number }} */ { count, failed, remaining }, /** @type {string} */ done) =>
  (failed ? toast([at('dunning.run.toast_failed', { count, failed }), remaining ? at('dunning.run.toast_remaining', { n: remaining }) : ''].join(' ').trim(), 'error') : toast(at(done, { count }), 'success'));

export async function renderDunning(container, ctx) {
  const cur = ctx.company.currency;
  let tab = 'preview';

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [preview, levels, history, previewReminders] = await Promise.all([
      api.get('/dunning/preview').then((r) => r.data),
      api.get('/dunning/levels').then((r) => r.data),
      api.get('/dunning/history').then((r) => r.data),
      api.get('/dunning/preview-reminders').then((r) => r.data),
    ]);

    container.innerHTML = html`
      <div class="toolbar">
        <div class="pill-tabs">
          <button data-tab="preview" class="${tab === 'preview' ? 'active' : ''}">${at('dunning.tab.preview')}</button>
          <button data-tab="reminders" class="${tab === 'reminders' ? 'active' : ''}">${at('dunning.tab.reminders')}</button>
          <button data-tab="levels" class="${tab === 'levels' ? 'active' : ''}">${at('dunning.tab.levels')}</button>
          <button data-tab="history" class="${tab === 'history' ? 'active' : ''}">${at('dunning.tab.history')}</button>
        </div>
        <div style="flex:1"></div>
        ${tab === 'preview' ? html`<button class="btn primary" id="run-dunning" ${preview.length ? '' : 'disabled'}>${at('dunning.run.button', { n: preview.length })}</button>` : ''}
        ${tab === 'reminders' ? html`<button class="btn primary" id="run-reminders" ${previewReminders.length ? '' : 'disabled'}>${at('dunning.run.reminders_button', { n: previewReminders.length })}</button>` : ''}
      </div>
      ${ctx.company.dunning_enabled ? '' : html`<p class="muted">${at('dunning.auto_disabled')}</p>`}
      <div id="dunning-body"></div>`;

    const body = $('#dunning-body', container);
    if (tab === 'preview') {
      body.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('dunning.col.invoice')}</th><th>${at('common.field.client')}</th><th>${at('common.field.due_date')}</th><th class="num">${at('dunning.col.days_overdue')}</th><th class="num">${at('dunning.col.open')}</th><th>${at('dunning.col.next_level')}</th><th class="num">${at('dunning.col.fee')}</th><th class="num">${at('dunning.col.default_interest')}</th></tr></thead>
        <tbody>${preview.length ? preview.map((x) => html`<tr>
          <td class="stack-title"><strong>${x.invoice.number}</strong>${legacyBadge(x.invoice)}</td>
          <td data-label="${at('common.field.client')}">${x.invoice.client_name || ''}</td>
          <td data-label="${at('common.field.due_date')}">${date(x.invoice.due_date)}</td>
          <td class="num" data-label="${at('dunning.col.days_overdue')}">${x.days_overdue}</td>
          <td class="num" data-label="${at('dunning.col.open')}">${money(x.invoice.balance, cur)}</td>
          <td data-label="${at('dunning.col.next_level')}"><span class="badge ${x.level.level >= 3 ? 'overdue' : 'partial'}">${at('dunning.level_n', { level: x.level.level })}</span></td>
          <td class="num" data-label="${at('dunning.col.fee')}">${money(x.level.fee, cur)}</td>
          <td class="num" data-label="${at('dunning.col.default_interest')}">${x.interest ? money(x.interest, cur) : '–'}</td>
        </tr>`) : html`<tr><td colspan="8">${emptyState(at('dunning.preview.empty'))}</td></tr>`}</tbody>
      </table></div></div>
      ${preview.length ? html`<p class="muted mt-16">${at('dunning.preview.hint')}</p>` : ''}`;
      const runBtn = $('#run-dunning', container);
      if (runBtn)
        runBtn.onclick = async () => {
          // Goes to all clients at once: name the number and have it confirmed
          if (!(await confirmDialog(at('dunning.run.confirm', { n: preview.length }), { danger: false, okLabel: at('dunning.run.confirm_ok') }))) return;
          const res = await api.post('/dunning/run');
          runToast(res.data, 'dunning.run.toast_processed');
          draw();
        };
    } else if (tab === 'reminders') {
      body.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('dunning.col.invoice')}</th><th>${at('common.field.client')}</th><th>${at('common.field.due_date')}</th><th class="num">${at('dunning.col.days_until_due')}</th><th class="num">${at('dunning.col.open')}</th></tr></thead>
        <tbody>${previewReminders.length ? previewReminders.map((x) => html`<tr>
          <td><strong>${x.invoice.number}</strong>${legacyBadge(x.invoice)}</td>
          <td>${x.invoice.client_name || ''}</td>
          <td>${date(x.invoice.due_date)}</td>
          <td class="num">${x.days_until_due}</td>
          <td class="num">${money(x.invoice.balance, cur)}</td>
        </tr>`) : html`<tr><td colspan="5">${emptyState(at('dunning.reminders.empty'))}</td></tr>`}</tbody>
      </table></div></div>
      ${!ctx.company.reminder_before_enabled ? html`<p class="muted mt-16">${at('dunning.reminders.disabled')}</p>` : ''}`;
      const runRem = $('#run-reminders', container);
      if (runRem)
        runRem.onclick = async () => {
          if (!(await confirmDialog(at('dunning.run.confirm_reminders', { n: previewReminders.length }), { danger: false, okLabel: at('dunning.run.confirm_ok') }))) return;
          const res = await api.post('/dunning/run-reminders');
          runToast(res.data, 'dunning.run.toast_reminders');
          draw();
        };
    } else if (tab === 'levels') {
      body.innerHTML = html`<div class="card card-pad">
        <p class="muted">${at('dunning.levels.intro')}</p>
        <div class="table-wrap"><table>
          <thead><tr><th>${at('dunning.col.level')}</th><th class="num">${at('dunning.col.days_after_due')}</th><th class="num">${at('dunning.col.fee')}</th></tr></thead>
          <tbody>${levels.map((l) => html`<tr><td>${at('dunning.level_n', { level: l.level })}</td><td class="num">${l.days_after_due}</td><td class="num">${money(l.fee, cur)}</td></tr>`)}</tbody>
        </table></div>
        <button class="btn mt-16" id="edit-levels">${at('dunning.levels.edit')}</button>
        <hr class="mt-16">
        <p class="muted">${at('dunning.levels.interest_hint')}</p>
        <form id="interest-form" class="form-row">
          <div class="field"><label>${at('dunning.levels.interest_rate')}</label><input ${numeric(Number(ctx.company.dunning_interest_rate) || 0, { min: 0, max: 100 })} name="dunning_interest_rate"></div>
          <div class="field" style="align-self:end"><button class="btn primary" type="submit">${at('dunning.levels.interest_save')}</button></div>
        </form>
      </div>`;
      $('#interest-form', container).onsubmit = async (e) => {
        e.preventDefault();
        const rate = numberOf(e.target.querySelector('[name=dunning_interest_rate]')) || 0;
        try {
          const res = await api.put('/settings/company', { dunning_interest_rate: rate });
          ctx.company.dunning_interest_rate = res.data.dunning_interest_rate;
          toast(at('dunning.levels.toast_interest'), 'success');
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      $('#edit-levels', container).onclick = () =>
        openModal({
          title: at('dunning.levels.modal_title'),
          bodyHtml: html`<div id="lv-rows">${levels
            .map(
              (l) => html`<div class="form-row-3" data-lv>
              <div class="field"><label>${at('dunning.col.level')}</label><input type="number" data-f="level" value="${l.level}"></div>
              <div class="field"><label>${at('dunning.col.days_after_due')}</label><input type="number" data-f="days_after_due" value="${l.days_after_due}"></div>
              <div class="field"><label>${at('dunning.col.fee')}</label><input ${numeric(l.fee)} data-f="fee"></div>
            </div>`
            )}</div>`,
          footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('common.action.save')}</button>`,
          onMount({ el, body: mbody, close }) {
            el.querySelector('[data-cancel]').onclick = close;
            el.querySelector('[data-save]').onclick = async () => {
              if (!checkNumbers(mbody)) return;
              const arr = $$('[data-lv]', mbody).map((row) => ({
                level: Number(row.querySelector('[data-f=level]').value),
                days_after_due: Number(row.querySelector('[data-f=days_after_due]').value),
                fee: numberOf(row.querySelector('[data-f=fee]')) || 0,
              }));
              await api.put('/dunning/levels', { levels: arr });
              toast(at('dunning.levels.toast_saved'), 'success');
              close();
              draw();
            };
          },
        });
    } else {
      body.innerHTML = html`<div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('common.field.date')}</th><th>${at('dunning.col.invoice')}</th><th>${at('common.field.client')}</th><th>${at('dunning.col.level')}</th><th class="num">${at('dunning.col.fee')}</th><th class="num">${at('dunning.col.interest')}</th><th>${at('dunning.col.recipient')}</th><th>${at('common.field.status')}</th></tr></thead>
        <tbody>${history.length ? history.map((r) => html`<tr>
          <td>${date(r.sent_at)}</td><td><strong>${r.number}</strong></td><td>${r.client_name}</td>
          <td>${at('dunning.level_n', { level: r.level })}</td><td class="num">${money(r.fee, cur)}</td><td class="num">${r.interest ? money(r.interest, cur) : '–'}</td><td>${r.to_email}</td>
          <td><span class="badge ${r.status === 'sent' ? 'paid' : r.status === 'failed' ? 'failed' : 'neutral'}">${historyStatus(r.status)}</span></td>
        </tr>`) : html`<tr><td colspan="8">${emptyState(at('dunning.history.empty'))}</td></tr>`}</tbody>
      </table></div></div>`;
    }

    $$('[data-tab]', container).forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.tab;
        draw();
      };
    });
  };
  await draw();
}
