import { api } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, emptyState, html, todayIso, icon } from '../ui.js';
import { checkNumbers, numeric, setNumber } from '../numberInput.js';
import { at, getAdminLocale } from '../i18n/admin.js';
import '../i18n/locales/time.js';
import { isSmallBusiness } from '../invoiceCheck.js';

/** Hours from minutes in the number notation of the interface language (without fixed decimal places). */
const hours = (minutes, maxDigits) =>
  (minutes / 60).toLocaleString(getAdminLocale() === 'en' ? 'en-GB' : 'de-DE', { maximumFractionDigits: maxDigits });

export async function renderTime(container, ctx) {
  const cur = ctx.company.currency;
  const [projects, clients] = await Promise.all([api.get('/projects').then((r) => r.data), api.get('/clients').then((r) => r.data)]);
  const selected = new Set();
  // Load page by page (large amounts of data); the server delivers totals over all entries
  const page = { limit: 100, offset: 0 };

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [res, timerRes] = await Promise.all([api.get(`/time?limit=${page.limit}&offset=${page.offset}`), api.get('/time/timer')]);
    const rows = res.data;
    const total = res.total ?? rows.length;
    const timer = timerRes.data;

    container.innerHTML = html`
      <div class="card card-pad mb-16" id="timer-box" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        ${timer ? html`
          <span style="font-size:24px;font-variant-numeric:tabular-nums" id="timer-clock">00:00:00</span>
          <span class="muted" style="flex:1">${timer.description ? at('time.timer.project_description', { project: timer.project_name || at('time.timer.no_project'), description: timer.description }) : timer.project_name || at('time.timer.no_project')}</span>
          <button class="btn" id="timer-discard">${at('time.timer.discard')}</button>
          <button class="btn primary" id="timer-stop">${at('time.timer.stop')}</button>` : html`
          <select id="timer-project" style="max-width:220px"><option value="">${at('time.timer.project_ph')}</option>${projects
            .map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select>
          <input id="timer-desc" placeholder="${at('time.timer.description_ph')}" style="flex:1;min-width:160px">
          <button class="btn primary" id="timer-start">${at('time.timer.start')}</button>`}
      </div>
      <div class="toolbar">
        <span class="chip">${at('time.list.total')} <strong>${hours(res.total_minutes, 1)} h</strong></span>
        <span class="chip">${at('time.list.unbilled')} <strong>${money(res.unbilled, cur)}</strong></span>
        <div style="flex:1"></div>
        <button class="btn" id="invoice-selected" disabled>${at('time.list.invoice_selected')} (<span id="sel-count">0</span>)</button>
        <button class="btn primary" id="new-time">${icon('plus')} ${at('time.list.new')}</button>
      </div>
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th></th><th>${at('common.field.date')}</th><th>${at('time.list.col.project')}</th><th>${at('common.field.description')}</th><th class="num">${at('time.list.col.duration')}</th><th class="num">${at('time.list.col.rate')}</th><th class="num">${at('common.field.amount')}</th><th>${at('common.field.status')}</th><th></th></tr></thead>
        <tbody>${rows.length ? rows.map((t) => {
          const billable = t.billable && !t.invoiced_invoice_id;
          return html`<tr>
            <td>${billable ? html`<label class="check-hit"><input type="checkbox" data-pick="${t.id}" style="width:auto" aria-label="${at('time.list.pick', { date: date(t.entry_date) })}"></label>` : ''}</td>
            <td>${date(t.entry_date)}</td>
            <td class="stack-title">${t.project_name || '–'}</td>
            <td>${t.description}</td>
            <td class="num">${hours(t.minutes, 2)} h</td>
            <td class="num">${money(t.hourly_rate, cur)}</td>
            <td class="num">${money((t.minutes * t.hourly_rate) / 60, cur)}</td>
            <td>${t.invoiced_invoice_id ? html`<span class="badge paid">${at('time.list.entry.invoiced')}</span>` : t.billable ? html`<span class="badge sent">${at('time.list.entry.open')}</span>` : html`<span class="badge draft">${at('time.list.entry.no')}</span>`}</td>
            <td class="right"><button class="btn ghost sm" data-del="${t.id}">${icon('trash', at('common.action.delete'))}</button></td>
          </tr>`;
        }) : html`<tr><td colspan="9">${emptyState(at('time.list.empty'))}</td></tr>`}</tbody>
      </table></div></div>
      ${total > page.limit ? html`<div class="flex-between mt-16">
        <span class="muted">${at('time.list.range', { from: page.offset + 1, to: Math.min(page.offset + rows.length, total), total })}</span>
        <div class="btn-group">
          <button class="btn" id="page-prev" ${page.offset <= 0 ? 'disabled' : ''}>${icon('back')} ${at('common.action.back')}</button>
          <button class="btn" id="page-next" ${page.offset + page.limit >= total ? 'disabled' : ''}>${at('time.list.next')} ${icon('arrow')}</button>
        </div>
      </div>` : ''}`;
    const prev = $('#page-prev', container);
    const next = $('#page-next', container);
    if (prev) prev.onclick = () => { page.offset = Math.max(0, page.offset - page.limit); draw(); };
    if (next) next.onclick = () => { page.offset += page.limit; draw(); };

    if (timer) {
      let seconds = timer.elapsed_seconds;
      const clock = $('#timer-clock', container);
      const tick = () => {
        const h = String(Math.floor(seconds / 3600)).padStart(2, '0');
        const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
        clock.textContent = `${h}:${m}:${String(seconds % 60).padStart(2, '0')}`;
      };
      tick();
      const iv = setInterval(() => {
        if (!clock.isConnected) return clearInterval(iv); // the view was left or redrawn
        seconds += 1;
        tick();
      }, 1000);
      $('#timer-stop', container).onclick = async () => {
        clearInterval(iv);
        await api.post('/time/timer/stop', {});
        toast(at('time.toast.recorded'), 'success');
        draw();
      };
      $('#timer-discard', container).onclick = async () => {
        if (!(await confirmDialog(at('time.timer.confirm_discard')))) return;
        clearInterval(iv);
        await api.del('/time/timer');
        draw();
      };
    } else {
      $('#timer-start', container).onclick = async () => {
        try {
          await api.post('/time/timer/start', {
            project_id: $('#timer-project', container).value || null,
            description: $('#timer-desc', container).value,
          });
          draw();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    }

    const updateSel = () => {
      $('#sel-count', container).textContent = selected.size;
      $('#invoice-selected', container).disabled = selected.size === 0;
    };
    $$('[data-pick]', container).forEach((cb) => {
      cb.checked = selected.has(Number(cb.dataset.pick));
      cb.onchange = () => {
        const id = Number(cb.dataset.pick);
        cb.checked ? selected.add(id) : selected.delete(id);
        updateSel();
      };
    });
    updateSel();

    $('#new-time', container).onclick = () =>
      openModal({
        title: at('time.form.title'),
        bodyHtml: html`
          <form>
            <div class="form-row">
              <div class="field"><label>${at('common.field.date')}</label><input type="date" name="entry_date" value="${todayIso()}"></div>
              <div class="field"><label>${at('time.form.minutes')}</label><input type="number" name="minutes" value="60" required></div>
            </div>
            <div class="field"><label>${at('time.form.project')}</label><select name="project_id"><option value="">${at('time.form.none')}</option>${projects
              .map((p) => html`<option value="${p.id}" data-rate="${p.hourly_rate}">${p.name}</option>`)}</select></div>
            <div class="field"><label>${at('common.field.description')}</label><input name="description"></div>
            <div class="form-row">
              <div class="field"><label>${at('time.form.hourly_rate')}</label><input ${numeric(0)} name="hourly_rate"></div>
              <div class="field"><label class="inline"><input type="checkbox" name="billable" style="width:auto" checked> ${at('time.form.billable')}</label></div>
            </div>
          </form>`,
        footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('common.action.save')}</button>`,
        onMount({ el, body, close }) {
          const proj = body.querySelector('[name=project_id]');
          proj.onchange = () => {
            const opt = proj.selectedOptions[0];
            if (opt && opt.dataset.rate) setNumber(body.querySelector('[name=hourly_rate]'), opt.dataset.rate);
          };
          el.querySelector('[data-cancel]').onclick = close;
          el.querySelector('[data-save]').onclick = async () => {
            if (!checkNumbers(body)) return;
            const data = formToObject(body.querySelector('form'));
            data.billable = body.querySelector('[name=billable]').checked;
            await api.post('/time', data);
            toast(at('time.toast.recorded'), 'success');
            close();
            draw();
          };
        },
      });

    $('#invoice-selected', container).onclick = () =>
      openModal({
        title: at('time.invoice.title'),
        bodyHtml: html`
          <form>
            <div class="field"><label>${at('common.field.client')}</label><select name="client_id"><option value="">${at('time.invoice.auto')}</option>${clients
              .map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select></div>
            <div class="form-row">
              <div class="field"><label>${at('time.invoice.tax_rate')}</label><input ${numeric(19, { decimals: 3 })} name="tax_rate"></div>
              <div class="field"><label>${at('time.invoice.date')}</label><input type="date" name="invoice_date" value="${todayIso()}"></div>
            </div>
            ${isSmallBusiness(window.__belegbaum.company) ? html`<p class="muted">${at('common.small_business.rate_hint')}</p>` : ''}
          </form>`,
        footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('time.invoice.create')}</button>`,
        onMount({ el, body, close }) {
          el.querySelector('[data-cancel]').onclick = close;
          el.querySelector('[data-save]').onclick = async () => {
            if (!checkNumbers(body)) return;
            const data = formToObject(body.querySelector('form'));
            try {
              const res = await api.post('/time/invoice', { ...data, entry_ids: [...selected] });
              toast(at('time.invoice.toast_created', { number: res.data.number }), 'success');
              close();
              location.hash = `#/invoices/${res.data.id}`;
            } catch (e) {
              toast(e.message, 'error');
            }
          };
        },
      });

    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        if (await confirmDialog(at('time.confirm.delete'))) {
          await api.del(`/time/${b.dataset.del}`);
          draw();
        }
      };
    });
  };
  await draw();
}
