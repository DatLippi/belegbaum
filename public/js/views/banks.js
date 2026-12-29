import { api } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, emptyState, html, icon, debounce } from '../ui.js';
import { at } from '../i18n/admin.js';
import { offerText } from '../cashDiscount.js';
import { columnAssignment, importResultHtml, readCsvFile } from '../csvColumns.js';
import '../i18n/locales/banks.js';

const MATCHES_PER_REQUEST = 200; // the server takes up to 500

/** CAMT files are XML; anything else is read as CSV. */
const isXml = (text) => /^\s*</.test(text);

/** Reasons of a suggestion as one line; every suggestion has at least one. */
const reasonText = (s, t, cur) => s.reasons
  .map((r) => (r === 'partial'
    ? at('banks.reason.partial', { amount: money(s.open_amount - t.amount, cur) })
    : r === 'discount' ? at('banks.reason.discount', { amount: money(s.cash_discount, cur) }) : at(`banks.reason.${r}`)))
  .join(' · ');

const noteTexts = (t) => t.notes.map((n) => at(`banks.note.${n}`, { number: t.other_number || '' }));

/** Label of the transaction status (`open`/`matched`/`ignored` are API values); unknown values stay unchanged. */
function bankStatus(status) {
  if (status === 'open') return at('banks.status.open');
  if (status === 'matched') return at('banks.status.matched');
  if (status === 'ignored') return at('banks.status.ignored');
  return status;
}

export async function renderBanks(container, ctx) {
  const cur = ctx.company.currency;
  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [txns, invoices, suggested] = await Promise.all([
      api.get('/banks').then((r) => r.data),
      api.get(`/invoices?status=unpaid`).then((r) => r.data),
      api.get('/banks/suggestions').then((r) => r.data),
    ]);
    const open = txns.filter((t) => t.status === 'open');
    container.innerHTML = html`
      <div class="toolbar">
        <span class="chip">${at('banks.list.open')} <strong>${open.length}</strong></span>
        <div style="flex:1"></div>
        <button class="btn" id="auto-match">${suggested.length ? at('banks.list.review_n', { n: suggested.length }) : at('banks.list.review')}</button>
        <button class="btn primary" id="import-bank">${icon('plus')} ${at('banks.import.button')}</button>
      </div>
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('common.field.date')}</th><th>${at('banks.col.counterparty')}</th><th>${at('banks.col.reference')}</th><th class="num">${at('common.field.amount')}</th><th>${at('common.field.status')}</th><th></th></tr></thead>
        <tbody>${txns.length ? txns.map((t) => html`<tr data-txn="${t.id}">
          <td>${date(t.booking_date)}</td>
          <td><strong>${t.counterparty || '–'}</strong></td>
          <td class="muted">${(t.reference || '').slice(0, 50)}</td>
          <td class="num" style="color:${t.amount < 0 ? 'var(--danger)' : 'var(--success)'}">${money(t.amount, cur)}</td>
          <td><span class="badge ${t.status === 'matched' ? 'paid' : t.status === 'ignored' ? 'draft' : 'neutral'}">${bankStatus(t.status)}</span></td>
          <td class="right">
            ${t.status === 'open' && t.amount > 0 ? html`<button class="btn sm" data-match="${t.id}">${at('banks.action.match')}</button>` : ''}
            ${t.status === 'open' ? html`<button class="btn ghost sm" data-ignore="${t.id}">${at('banks.action.ignore')}</button>` : ''}
            <button class="btn ghost sm" data-del="${t.id}">${icon('trash', at('common.action.delete'))}</button>
          </td>
        </tr>`) : html`<tr><td colspan="6">${emptyState(at('banks.list.empty'))}</td></tr>`}</tbody>
      </table></div></div>
      <p class="muted mt-16">${at('banks.list.import_hint')}</p>`;

    $('#import-bank', container).onclick = () =>
      openModal({
        title: at('banks.import.title'),
        wide: true,
        bodyHtml: html`<div class="field"><label for="bank-file">${at('banks.import.file')}</label><input type="file" id="bank-file" accept=".csv,.txt,.xml"></div>
          <div class="field"><label for="bank-csv">${at('banks.import.csv_label')}</label><textarea id="bank-csv" rows="4" placeholder="${at('banks.import.csv_ph')}"></textarea></div>
          <div id="bank-columns"></div>
          <div id="bank-result" role="status"></div>`,
        footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn" data-run data-dry="1">${at('banks.import.dry_run')}</button><button class="btn primary" data-run>${at('common.action.import')}</button>`,
        onMount({ el, close }) {
          const content = el.querySelector('#bank-csv');
          const result = el.querySelector('#bank-result');
          const buttons = $$('[data-run]', el);
          const columns = columnAssignment({ host: el.querySelector('#bank-columns'), kind: 'bank', url: '/banks/import/columns' });
          let checked = ''; // CAMT content whose check is shown
          let listed = ''; // content whose known transactions the user has seen
          const load = async () => {
            result.replaceChildren();
            checked = '';
            // CAMT has fixed fields: no columns to assign, so show right away what is in the file
            await columns.load(isXml(content.value) ? '' : content.value);
            if (isXml(content.value)) await run(true);
          };
          el.querySelector('[data-cancel]').onclick = close;
          el.querySelector('#bank-file').onchange = async (e) => {
            const f = e.target.files[0];
            if (!f) return;
            if (/\.zip$/i.test(f.name) || (await f.slice(0, 2).text()) === 'PK') return toast(at('banks.toast.zip'), 'error');
            content.value = await readCsvFile(f);
            await load();
          };
          content.oninput = debounce(() => { if (!columns.shows(content.value) && content.value !== checked) load(); });
          const run = async (dry) => {
            if (!content.value.trim()) return toast(at('banks.toast.no_content'), 'error');
            buttons.forEach((b) => (b.disabled = true));
            try {
              const text = content.value;
              const camt = isXml(text);
              const input = camt ? { xml: text } : await columns.input(text);
              if (!input) return;
              const include = text === listed ? [...result.querySelectorAll('[data-duplicate]:checked')].map((box) => Number(box.dataset.duplicate)) : [];
              const res = (await api.post(`/banks/import${dry ? '?dry_run=1' : ''}`, { ...input, include_duplicates: include })).data;
              if (camt) checked = text;
              if (!dry && res.imported) {
                if (!camt) columns.remember();
                toast(at('banks.toast.imported', { n: res.imported }), 'success');
                draw();
                if (!res.errors.length && (!res.duplicates.length || text === listed)) return close();
                // Some rows were not imported: show them. Importing again only makes sense for known ones the user picks
                buttons.forEach((b) => (b.hidden = !!b.dataset.dry || !res.duplicates.length));
                el.querySelector('[data-cancel]').textContent = at('common.action.close');
                delete el.dataset.dirty;
              }
              const totals = at('csv.result.totals', { in: money(res.total_in, cur), out: money(res.total_out, cur) });
              result.innerHTML = String(html`${res.accounts.length ? html`<p class="mb-0">${at('banks.import.account', { account: res.accounts.join(', ') })}</p>` : ''}
                ${importResultHtml(res, at('banks.import.label'), totals, at(camt ? 'banks.import.entry' : 'csv.result.row_label'))}
                ${duplicatesHtml(res, cur)}`);
              listed = text;
              result.scrollIntoView({ block: 'nearest' });
            } catch (e) {
              if (isXml(content.value)) result.innerHTML = String(html`<p class="csv-missing" role="alert">${e.message}</p>`);
              else toast(e.message, 'error');
            } finally {
              buttons.forEach((b) => (b.disabled = false));
            }
          };
          buttons.forEach((b) => (b.onclick = () => run(!!b.dataset.dry)));
        },
      });

    $('#auto-match', container).onclick = () => {
      if (!suggested.length) return toast(at(open.some((t) => t.amount > 0) ? 'banks.toast.no_suggestion' : 'banks.toast.nothing_open'));
      openSuggestions(suggested, cur, draw);
    };

    $$('[data-match]', container).forEach((b) => {
      b.onclick = () => {
        const t = txns.find((x) => x.id === Number(b.dataset.match));
        const found = suggested.find((x) => x.transaction_id === t.id);
        const best = found ? found.suggestions : [];
        const option = (i) => html`<option value="${i.id}">${at('banks.match.option', { number: i.number, client: i.client_name, amount: money(i.balance, i.currency || cur) })}</option>`;
        const top = best.map((s) => invoices.find((i) => i.id === s.invoice_id)).filter(Boolean);
        const others = invoices.filter((i) => !top.includes(i));
        openModal({
          title: at('banks.match.title'),
          bodyHtml: html`<p>${at('banks.match.amount')} <strong>${money(t.amount, cur)}</strong> · ${t.counterparty}</p>
            <div class="field"><label for="match-inv">${at('banks.match.invoice')}</label><select id="match-inv" aria-describedby="match-reason">${top.length
              ? html`<optgroup label="${at('banks.match.suggested')}">${top.map(option)}</optgroup>${others.length ? html`<optgroup label="${at('banks.match.others')}">${others.map(option)}</optgroup>` : ''}`
              : others.map(option)}</select>
              <p class="muted mt-8 mb-0" id="match-reason"></p></div>
            ${found && found.notes.length ? html`<p class="bank-note">${noteTexts(found).join(' ')}</p>` : ''}
            <div class="field" id="match-discount" hidden><label class="inline"><input type="checkbox" id="match-cd" style="width:auto"> <span id="match-cd-label"></span></label>
              <p class="muted mt-8 mb-0" id="match-cd-hint"></p></div>`,
          footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at('banks.action.match')}</button>`,
          onMount({ el, close }) {
            el.querySelector('[data-cancel]').onclick = close;
            const select = el.querySelector('#match-inv');
            const useDiscount = el.querySelector('#match-cd');
            let rest = 0;
            // Less money than open on an invoice with a cash discount: offer to settle the rest with it
            const showDiscount = () => {
              const reason = best.find((s) => String(s.invoice_id) === select.value);
              el.querySelector('#match-reason').textContent = reason ? at('banks.reason.line', { reasons: reasonText(reason, t, cur) }) : '';
              const inv = invoices.find((i) => String(i.id) === select.value);
              const offer = inv && inv.cash_discount;
              rest = inv ? Math.round((inv.balance - t.amount) * 100) / 100 : 0;
              const usable = !!ctx.company.cash_discount_enabled && !!offer && offer.available && rest > 0;
              el.querySelector('#match-discount').hidden = !usable;
              useDiscount.checked = usable && Math.abs(rest - offer.amount) < 0.005 && t.booking_date <= offer.until;
              if (!usable) return;
              el.querySelector('#match-cd-label').textContent = at('discount.match_rest', { amount: money(rest, inv.currency || cur) });
              el.querySelector('#match-cd-hint').textContent = `${offerText(offer, inv.total, inv.currency || cur)}${t.booking_date > offer.until ? ` ${at('discount.late')}` : ''}`;
            };
            select.onchange = showDiscount;
            showDiscount();
            el.querySelector('[data-save]').onclick = async () => {
              const invoice_id = Number(select.value);
              await api.post(`/banks/${t.id}/match`, { invoice_id, ...(useDiscount.checked ? { cash_discount: rest } : {}) });
              toast(at('banks.toast.matched'), 'success');
              close();
              draw();
            };
          },
        });
      };
    });
    $$('[data-ignore]', container).forEach((b) => (b.onclick = async () => { await api.post(`/banks/${b.dataset.ignore}/ignore`); draw(); }));
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        if (await confirmDialog(at('banks.confirm.delete'))) {
          await api.del(`/banks/${b.dataset.del}`);
          draw();
        }
      };
    });
  };
  await draw();
  void formToObject;
}

/** Transactions of the file that are already stored: left out, unless the user picks one that only looks the same. */
function duplicatesHtml(res, cur) {
  if (!res.duplicates.length) return '';
  return html`<div class="bank-duplicates">
    <details><summary>${at('banks.duplicates.found', { n: res.duplicates.length })}</summary>
      <p class="muted">${at('banks.duplicates.include')}</p>
      <ul>${res.duplicates.map((d) => html`<li><label><input type="checkbox" data-duplicate="${d.index}"> <span>${date(d.booking_date)} · ${money(d.amount, cur)} · ${[d.counterparty, d.reference].filter(Boolean).join(' · ') || '–'}</span></label></li>`)}</ul></details>
  </div>`;
}

/** Suggestions with their reasons; only what stays ticked is booked. */
function openSuggestions(all, cur, redraw) {
  // What is ticked comes first, so that nothing is booked unseen further down
  const ticked = (t) => t.sure && !t.locked;
  const suggested = [...all.filter(ticked), ...all.filter((t) => !ticked(t))];
  const label = (s) => at('banks.match.option', { number: s.number, client: s.client_name, amount: money(s.open_amount, cur) });
  openModal({
    title: at('banks.suggest.title'),
    wide: true,
    bodyHtml: html`<p class="muted mt-0 mb-0">${at('banks.suggest.intro')}</p>
      <ul class="bank-suggestions">${suggested.map((t) => {
        const id = `suggest-${t.transaction_id}`;
        return html`<li data-suggestion="${t.transaction_id}">
          <input type="checkbox" id="${id}" ${ticked(t) ? 'checked' : ''} ${t.locked ? 'disabled' : ''}>
          <div class="bank-suggestion">
            <label for="${id}"><strong>${t.counterparty || at('banks.suggest.no_name')}</strong><strong class="num">${money(t.amount, cur)}</strong></label>
            <p class="muted">${date(t.booking_date)}${t.reference ? ` · ${t.reference}` : ''}</p>
            ${t.suggestions.length > 1
              ? html`<select aria-label="${at('banks.match.invoice')}" aria-describedby="${id}-why">${t.suggestions.map((s) => html`<option value="${s.invoice_id}">${label(s)}</option>`)}</select>`
              : html`<p>${label(t.suggestions[0])}</p>`}
            <p id="${id}-why" data-why></p>
            ${t.notes.length ? html`<p class="bank-note">${noteTexts(t).join(' ')}</p>` : ''}
          </div></li>`;
      })}</ul>
      <div data-failed role="alert"></div>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-book></button>`,
    onMount({ el, close }) {
      const book = /** @type {HTMLButtonElement} */ (el.querySelector('[data-book]'));
      const items = suggested.map((t) => {
        const row = el.querySelector(`[data-suggestion="${t.transaction_id}"]`);
        const select = /** @type {HTMLSelectElement | null} */ (row.querySelector('select'));
        return {
          t,
          row,
          select,
          box: /** @type {HTMLInputElement} */ (row.querySelector('input')),
          chosen: () => t.suggestions.find((s) => !select || String(s.invoice_id) === select.value),
        };
      });
      const update = () => {
        for (const i of items) i.row.querySelector('[data-why]').textContent = at('banks.reason.line', { reasons: reasonText(i.chosen(), i.t, cur) });
        const n = items.filter((i) => i.box.checked).length;
        book.textContent = at('banks.suggest.book', { n });
        book.disabled = !n;
      };
      for (const i of items) {
        i.box.onchange = update;
        // Whoever picks an invoice wants to book it
        if (i.select) i.select.onchange = () => { i.box.checked = !i.t.locked; update(); };
      }
      update();
      el.querySelector('[data-cancel]').onclick = close;
      book.onclick = async () => {
        const chosen = items.filter((i) => i.box.checked);
        book.disabled = true;
        try {
          const matches = chosen.map((i) => ({ transaction_id: i.t.transaction_id, invoice_id: i.chosen().invoice_id, cash_discount: i.chosen().cash_discount }));
          const res = { matched_count: 0, skipped: [] };
          for (let i = 0; i < matches.length; i += MATCHES_PER_REQUEST) {
            const part = (await api.post('/banks/match', { matches: matches.slice(i, i + MATCHES_PER_REQUEST) })).data;
            res.matched_count += part.matched_count;
            res.skipped.push(...part.skipped);
          }
          if (res.matched_count) toast(at('banks.toast.booked', { n: res.matched_count }), 'success');
          redraw();
          if (!res.skipped.length) return close();
          // Say which ones stay open and why
          const name = (s) => chosen.find((i) => i.t.transaction_id === s.transaction_id)?.t.counterparty || at('banks.suggest.no_name');
          el.querySelector('.bank-suggestions').remove();
          el.querySelector('.modal-body > p').remove();
          el.querySelector('[data-failed]').innerHTML = String(html`<p><strong>${at('banks.suggest.failed', { n: res.skipped.length })}</strong></p>
            <ul>${res.skipped.map((s) => html`<li>${[name(s), s.invoice].filter(Boolean).join(' · ')}: ${s.error}</li>`)}</ul>`);
          book.hidden = true;
          el.querySelector('[data-cancel]').textContent = at('common.action.close');
          delete el.dataset.dirty;
        } catch (e) {
          // Some may already be booked: start again from what is open now
          toast(e.message, 'error');
          close();
          redraw();
        }
      };
    },
  });
}
