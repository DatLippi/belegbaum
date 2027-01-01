import { api, downloadFile } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, html, todayIso, icon } from '../ui.js';
import { checkForm, numberOf, numeric } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/cashBook.js';

/** Kinds that are entered by hand; payments and expenses arrive by themselves. */
const MANUAL = ['private_in', 'private_out', 'bank_in', 'bank_out'];
const SOURCES = [
  ['§ 146 AO', 'https://www.gesetze-im-internet.de/ao_1977/__146.html'],
  ['§ 146a AO', 'https://www.gesetze-im-internet.de/ao_1977/__146a.html'],
  ['AEAO', 'https://ao.bundesfinanzministerium.de/ao/2026/Abgabenordnung/Vierter-Teil/Zweiter-Abschnitt/Erster-Unterabschnitt/Paragraf-146a/inhalt.html'],
];
const sources = () => html`<p class="muted mb-0">${at('cashBook.sources')} ${SOURCES.map(([label, url], i) => html`${i ? ', ' : ''}<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)}</p>`;
const isoOf = (value) => String(value).slice(0, 10);

/** Months from the current one back to the start, grouped by year; the year itself can be chosen too. */
function periodOptions(start, selected) {
  const [y0, m0] = start.split('-').map(Number);
  const [y1, m1] = todayIso().split('-').map(Number);
  const option = (value, text) => html`<option value="${value}" ${value === selected ? 'selected' : ''}>${text}</option>`;
  return Array.from({ length: y1 - y0 + 1 }, (_, i) => y1 - i).map((y) => {
    const first = y === y0 ? m0 : 1;
    const last = y === y1 ? m1 : 12;
    return html`<optgroup label="${y}">${option(String(y), at('cashBook.period.year', { year: y }))}${Array.from({ length: last - first + 1 }, (_, i) => last - i)
      .map((m) => option(`${y}-${String(m).padStart(2, '0')}`, `${at(`common.month.short.${m}`)} ${y}`))}</optgroup>`;
  });
}

export async function renderCashBook(container, ctx) {
  if (!ctx.company.cash_book) {
    container.innerHTML = html`<div class="card card-pad"><div class="section-title"><h2>${at('app.nav.cash_book')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('cashBook.off')}</p>
      ${ctx.can('admin', 'write') ? html`<a class="btn primary" href="#/settings?tab=company">${at('cashBook.to_settings')}</a>` : ''}</div>`;
    return;
  }
  let period = todayIso().slice(0, 7);

  const draw = async () => {
    const d = (await api.get(`/cash-book?period=${period}`)).data;
    if (!d.start) return renderStart(container, ctx, draw);
    const cur = d.currency;
    const write = ctx.can('payments', 'write');

    const what = (e) => {
      const kind = at(`cashBook.kind.${e.kind}`);
      const target = e.payment_id ? '#/payments' : e.expense_id ? '#/expenses' : '';
      const hints = [
        e.reverses_seq && at('cashBook.reverses', { seq: e.reverses_seq }),
        e.reversed_by_seq && at('cashBook.reversed_by', { seq: e.reversed_by_seq }),
        e.counted !== null && at('cashBook.counted', { amount: money(e.counted, cur) }),
        isoOf(e.recorded_on) !== isoOf(e.entry_date) && at('cashBook.recorded_on', { date: date(e.recorded_on) }),
      ].filter(Boolean);
      return html`<strong>${target && !e.reverses_id ? html`<a href="${target}">${kind}</a>` : kind}</strong>${e.reference || e.note ? html` <span>${[e.reference, e.note].filter(Boolean).join(' · ')}</span>` : ''}
        ${hints.length ? html`<div class="muted">${hints.join(' · ')}</div>` : ''}`;
    };
    const correctable = (e) => write && (MANUAL.includes(e.kind) || e.kind === 'opening') && !e.reverses_id && !e.reversed_by_seq;
    const row = (e) => html`<tr>
      <td class="num">${e.seq}</td>
      <td>${date(e.entry_date)}</td>
      <td class="stack-title"><div>${what(e)}</div></td>
      <td class="num">${e.amount > 0 ? money(e.amount, cur) : ''}</td>
      <td class="num">${e.amount < 0 ? money(-e.amount, cur) : ''}</td>
      <td class="num">${money(e.balance, cur)}</td>
      <td class="right">${correctable(e) ? html`<button class="btn ghost sm" data-correct="${e.id}">${icon('edit', at('cashBook.correct.title', { seq: e.seq }))}</button>` : ''}</td>
    </tr>`;

    container.innerHTML = html`
      <div class="toolbar">
        <select id="cb-period" style="width:auto" aria-label="${at('cashBook.period.label')}">${periodOptions(d.start, period)}</select>
        <span class="chip">${at('cashBook.balance_now')} <strong id="cb-balance">${money(d.current_balance, cur)}</strong></span>
        <div style="flex:1"></div>
        <button class="btn" id="cb-csv">${icon('download')} CSV</button>
        ${write ? html`<button class="btn" id="cb-count">${at('cashBook.count.title')}</button>
        <button class="btn primary" id="cb-new">${icon('plus')} ${at('cashBook.entry.title')}</button>` : ''}
      </div>
      ${d.misbooked.length ? html`<div class="card card-pad" id="cb-misbooked" style="margin-bottom:16px">
        <div class="section-title"><h2>${at('cashBook.misbooked.title')}</h2></div>
        <p style="max-width:75ch">${at('cashBook.misbooked.text')}</p>
        <ul>${d.misbooked.map((e) => html`<li>${at('cashBook.misbooked.item', { seq: e.seq, date: date(e.entry_date), what: [e.reference, e.note].filter(Boolean).join(' · '), amount: money(e.amount, cur) })}</li>`)}</ul>
        ${write ? html`<button class="btn" id="cb-repair">${at('cashBook.misbooked.submit')}</button>` : ''}
      </div>` : ''}
      <div class="card"><div class="table-wrap"><table class="stack stack-sparse" id="cb-table">
        <thead><tr><th class="num">${at('cashBook.col.seq')}</th><th>${at('common.field.date')}</th><th>${at('cashBook.col.what')}</th><th class="num">${at('cashBook.col.in')}</th><th class="num">${at('cashBook.col.out')}</th><th class="num">${at('cashBook.col.balance')}</th><th></th></tr></thead>
        <tbody>
          ${d.from > d.start ? html`<tr><td></td><td>${date(d.from)}</td><td class="stack-title muted">${at('cashBook.carried')}</td><td></td><td></td><td class="num">${money(d.opening, cur)}</td><td></td></tr>` : ''}
          ${d.entries.length ? d.entries.map(row) : html`<tr><td colspan="7" class="muted">${at('cashBook.empty')}</td></tr>`}
        </tbody>
        <tfoot><tr class="total-row"><td></td><td></td><td class="stack-title">${at('cashBook.closing')}</td><td class="num">${money(d.received, cur)}</td><td class="num">${money(d.paid_out, cur)}</td><td class="num">${money(d.closing, cur)}</td><td></td></tr></tfoot>
      </table></div></div>
      <div class="mt-16" style="max-width:75ch">
        <p class="muted">${at('cashBook.how')}</p>
        <p class="muted">${at('cashBook.preview')} ${at('cashBook.no_till')}</p>
        ${sources()}
      </div>`;

    /** @type {HTMLSelectElement} */ ($('#cb-period', container)).onchange = (e) => {
      period = /** @type {HTMLSelectElement} */ (e.target).value;
      draw().catch((err) => toast(err.message, 'error'));
    };
    $('#cb-csv', container).onclick = () => downloadFile(`/cash-book?period=${period}&format=csv`, at('cashBook.csv_name', { period })).catch((err) => toast(err.message, 'error'));
    if (!write) return;
    $('#cb-new', container).onclick = () => openEntry(draw);
    const repair = /** @type {HTMLButtonElement|null} */ ($('#cb-repair', container));
    if (repair) {
      repair.onclick = async () => {
        repair.disabled = true;
        let failed = 0;
        for (const e of d.misbooked) {
          try {
            await api.post(`/cash-book/entries/${e.id}/correct`, { reason: at('cashBook.misbooked.reason') });
          } catch (err) {
            failed++;
            toast(at('cashBook.misbooked.failed', { seq: e.seq, error: err.message }), 'error');
          }
        }
        if (!failed) toast(at('cashBook.correct.toast'), 'success');
        // Somebody may have opened another page in the meantime, it uses the same container
        if (repair.isConnected) await draw().catch((err) => toast(err.message, 'error'));
      };
    }
    // Somebody may have recorded a payment since the page was drawn
    $('#cb-count', container).onclick = async () => {
      try {
        openCount((await api.get(`/cash-book?period=${period}`)).data.current_balance, cur, draw);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    $$('[data-correct]', container).forEach((b) => {
      b.onclick = () => openCorrection(d.entries.find((e) => e.id === Number(b.dataset.correct)), draw);
    });
  };
  await draw();
}

/** First step: from which day and with how much money in the box. */
function renderStart(container, ctx, onStarted) {
  const allowed = ctx.can('admin', 'write') && ctx.can('payments', 'write');
  container.innerHTML = html`<div class="card card-pad" style="max-width:760px">
    <div class="section-title"><h2>${at('cashBook.start.title')}</h2></div>
    <p style="max-width:65ch">${at('cashBook.start.intro')}</p>
    ${allowed ? html`<form id="cb-start">
      <div class="form-row">
        <div class="field"><label for="cb-start-date">${at('cashBook.start.date')}</label><input type="date" id="cb-start-date" name="date" value="${todayIso()}" min="2000-01-01" max="${todayIso()}" required></div>
        <div class="field"><label for="cb-start-amount">${at('cashBook.start.amount')}</label><input ${numeric('', { min: 0 })} id="cb-start-amount" name="amount" required></div>
      </div>
      <p class="muted" style="max-width:65ch">${at('cashBook.start.hint')}</p>
      <button class="btn primary" type="submit">${at('cashBook.start.submit')}</button>
    </form>` : html`<p class="muted">${at('cashBook.start.not_allowed')}</p>`}
    <p class="muted mt-24" style="max-width:65ch">${at('cashBook.preview')} ${at('cashBook.no_till')}</p>
    ${sources()}
  </div>`;
  const form = $('#cb-start', container);
  if (!form) return;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = formToObject(form);
    if (!(await confirmDialog(at('cashBook.start.confirm', { date: date(data.date), amount: money(Number(data.amount), ctx.company.currency) }), { danger: false, title: at('cashBook.start.title'), okLabel: at('cashBook.start.submit') }))) return;
    try {
      const r = (await api.post('/cash-book/start', { date: data.date, amount: Number(data.amount) })).data;
      ctx.company.cash_book_start = r.start;
      toast(r.taken_over ? at('cashBook.start.toast_taken', { count: r.taken_over }) : at('cashBook.start.toast'), 'success');
      if (r.skipped.length) {
        openModal({
          title: at('cashBook.start.skipped'),
          bodyHtml: html`<p>${at('cashBook.start.skipped_text')}</p><ul>${r.skipped.map((s) => html`<li>${at(`cashBook.kind.${s.type}`)} ${s.reference}: ${at(`cashBook.start.reason_${s.reason}`)}</li>`)}</ul>`,
        });
      }
      await onStarted();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

/** Dialog with a form: sends it with `send` and stays open with the message if the server refuses. */
function openForm({ title, bodyHtml, okLabel, send, done, onForm = null }) {
  openModal({
    title,
    bodyHtml: html`<form>${bodyHtml}</form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${okLabel}</button>`,
    onMount({ el, close, body }) {
      const form = body.querySelector('form');
      const save = /** @type {HTMLButtonElement} */ (el.querySelector('[data-save]'));
      onForm?.(form);
      el.querySelector('[data-cancel]').onclick = close;
      const submit = async () => {
        if (save.disabled || !checkForm(form)) return;
        save.disabled = true;
        try {
          const message = await send(formToObject(form));
          toast(message, 'success');
          close();
          await done();
        } catch (err) {
          toast(err.message, 'error');
          save.disabled = false;
        }
      };
      save.onclick = submit;
      form.onsubmit = (e) => {
        e.preventDefault();
        submit();
      };
    },
  });
}

function openEntry(done) {
  openForm({
    title: at('cashBook.entry.title'),
    okLabel: at('cashBook.entry.submit'),
    bodyHtml: html`
      <div class="field"><label for="cb-kind">${at('common.field.type')}</label><select id="cb-kind" name="kind" aria-describedby="cb-kind-hint">${MANUAL.map((k) => html`<option value="${k}">${at(`cashBook.entry.${k}`)}</option>`)}</select>
        <small class="muted" id="cb-kind-hint">${at('cashBook.entry.hint')}</small></div>
      <div class="form-row">
        <div class="field"><label for="cb-date">${at('common.field.date')}</label><input type="date" id="cb-date" name="date" value="${todayIso()}" max="${todayIso()}" required></div>
        <div class="field"><label for="cb-amount">${at('common.field.amount')}</label><input ${numeric('', { min: 0.01 })} id="cb-amount" name="amount" required></div>
      </div>
      <div class="field"><label for="cb-note">${at('cashBook.note')}</label><input id="cb-note" name="note" maxlength="500"></div>`,
    send: async (data) => {
      await api.post('/cash-book/entries', { ...data, amount: Number(data.amount) });
      return at('cashBook.entry.toast');
    },
    done,
  });
}

function openCount(expected, cur, done) {
  openForm({
    title: at('cashBook.count.title'),
    okLabel: at('cashBook.count.submit'),
    bodyHtml: html`
      <p>${at('cashBook.count.intro', { amount: money(expected, cur) })}</p>
      <div class="field"><label for="cb-counted">${at('cashBook.count.counted')}</label><input ${numeric('', { min: 0 })} id="cb-counted" name="counted" aria-describedby="cb-diff" required>
        <small class="muted" id="cb-diff" aria-live="polite">${at('cashBook.count.hint')}</small></div>
      <div class="field"><label for="cb-note">${at('cashBook.note')}</label><input id="cb-note" name="note" maxlength="500"></div>`,
    onForm: (form) => {
      const input = form.querySelector('[name=counted]');
      input.oninput = () => {
        const counted = numberOf(input);
        const diff = Math.round((counted - expected) * 100) / 100;
        form.querySelector('#cb-diff').textContent = !Number.isFinite(counted) ? at('cashBook.count.hint')
          : diff === 0 ? at('cashBook.count.match')
            : at(diff < 0 ? 'cashBook.count.short' : 'cashBook.count.over', { amount: money(Math.abs(diff), cur) });
      };
    },
    send: async (data) => {
      await api.post('/cash-book/count', { counted: Number(data.counted), expected, note: data.note });
      return at('cashBook.count.toast');
    },
    done,
  });
}

function openCorrection(entry, done) {
  const opening = entry.kind === 'opening';
  openForm({
    title: at('cashBook.correct.title', { seq: entry.seq }),
    okLabel: at('cashBook.correct.submit'),
    bodyHtml: html`
      <p>${at('cashBook.correct.intro')}</p>
      <div class="field"><label for="cb-right">${at('cashBook.correct.amount')}</label><input ${numeric(Math.abs(entry.amount), { min: 0 })} id="cb-right" name="amount" aria-describedby="cb-right-hint" required>
        ${opening ? '' : html`<small class="muted" id="cb-right-hint">${at('cashBook.correct.amount_hint')}</small>`}</div>
      <div class="field"><label for="cb-reason">${at('cashBook.correct.reason')}</label><input id="cb-reason" name="reason" maxlength="500" required></div>`,
    send: async (data) => {
      await api.post(`/cash-book/entries/${entry.id}/correct`, { amount: Number(data.amount), reason: data.reason });
      return at('cashBook.correct.toast');
    },
    done,
  });
}
