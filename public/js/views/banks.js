import { api } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, emptyState, html, icon, debounce } from '../ui.js';
import { at } from '../i18n/admin.js';
import { offerText } from '../cashDiscount.js';
import { columnAssignment, importResultHtml, readCsvFile } from '../csvColumns.js';
import '../i18n/locales/banks.js';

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
    const [txns, invoices] = await Promise.all([
      api.get('/banks').then((r) => r.data),
      api.get(`/invoices?status=unpaid`).then((r) => r.data),
    ]);
    const open = txns.filter((t) => t.status === 'open');
    container.innerHTML = html`
      <div class="toolbar">
        <span class="chip">${at('banks.list.open')} <strong>${open.length}</strong></span>
        <div style="flex:1"></div>
        <button class="btn" id="auto-match">${at('banks.list.auto_match')}</button>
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
        bodyHtml: html`<div class="field"><label for="bank-file">${at('banks.import.file')}</label><input type="file" id="bank-file" accept=".csv,.txt"></div>
          <div class="field"><label for="bank-csv">${at('banks.import.csv_label')}</label><textarea id="bank-csv" rows="4" placeholder="${at('banks.import.csv_ph')}"></textarea></div>
          <div id="bank-columns"></div>
          <div id="bank-result" role="status"></div>`,
        footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn" data-run data-dry="1">${at('banks.import.dry_run')}</button><button class="btn primary" data-run>${at('common.action.import')}</button>`,
        onMount({ el, close }) {
          const content = el.querySelector('#bank-csv');
          const result = el.querySelector('#bank-result');
          const buttons = $$('[data-run]', el);
          const columns = columnAssignment({ host: el.querySelector('#bank-columns'), kind: 'bank', url: '/banks/import/columns' });
          const load = () => {
            result.replaceChildren();
            return columns.load(content.value);
          };
          el.querySelector('[data-cancel]').onclick = close;
          el.querySelector('#bank-file').onchange = async (e) => {
            const f = e.target.files[0];
            if (!f) return;
            content.value = await readCsvFile(f);
            await load();
          };
          content.oninput = debounce(() => { if (!columns.shows(content.value)) load(); });
          const run = async (dry) => {
            if (!content.value.trim()) return toast(at('banks.toast.no_content'), 'error');
            buttons.forEach((b) => (b.disabled = true));
            try {
              const input = await columns.input(content.value);
              if (!input) return;
              const res = (await api.post(`/banks/import${dry ? '?dry_run=1' : ''}`, input)).data;
              if (!dry && res.imported) {
                columns.remember();
                toast(at('banks.toast.imported', { n: res.imported }), 'success');
                draw();
                if (!res.errors.length) return close();
                // Some rows were not imported: show them, but do not offer the same file again
                buttons.forEach((b) => (b.hidden = true));
                el.querySelector('[data-cancel]').textContent = at('common.action.close');
                delete el.dataset.dirty;
              }
              const totals = at('csv.result.totals', { in: money(res.total_in, cur), out: money(res.total_out, cur) });
              result.innerHTML = importResultHtml(res, at('banks.import.label'), totals);
              result.scrollIntoView({ block: 'nearest' });
            } catch (e) {
              toast(e.message, 'error');
            } finally {
              buttons.forEach((b) => (b.disabled = false));
            }
          };
          buttons.forEach((b) => (b.onclick = () => run(!!b.dataset.dry)));
        },
      });

    $('#auto-match', container).onclick = async () => {
      const res = await api.post('/banks/auto-match');
      toast(at('banks.toast.auto_matched', { n: res.data.matched_count }), 'success');
      draw();
    };

    $$('[data-match]', container).forEach((b) => {
      b.onclick = () => {
        const t = txns.find((x) => x.id === Number(b.dataset.match));
        openModal({
          title: at('banks.match.title'),
          bodyHtml: html`<p>${at('banks.match.amount')} <strong>${money(t.amount, cur)}</strong> · ${t.counterparty}</p>
            <div class="field"><label>${at('banks.match.invoice')}</label><select id="match-inv">${invoices
              .map((i) => html`<option value="${i.id}">${at('banks.match.option', { number: i.number, client: i.client_name, amount: money(i.balance, cur) })}</option>`)}</select></div>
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
