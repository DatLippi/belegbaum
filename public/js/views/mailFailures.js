// Mails with invoices and reminders that did not arrive: card on the dashboard (src/mailFailures.js).
import { api } from '../api.js';
import { $$, confirmDialog, date, html, money, toast } from '../ui.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/mailFailures.js';

/** Entries shown before the list has to be opened. */
const SHORT = 3;
/** Causes that are fixed in the mail settings, and those that are fixed at the client. */
const SETTINGS = new Set(['no_server', 'sender_rejected', 'auth', 'tls', 'unreachable', 'unknown_host', 'blocked']);
const CLIENT = new Set(['no_address', 'bad_address', 'recipient_rejected']);

/** @returns {Promise<{ items: any[], total: number }>} nothing open if the user may not read invoices or the request fails */
export const loadMailFailures = (ctx) =>
  ctx.can('invoices')
    ? api.get('/mail-failures').then((r) => ({ items: r.data, total: r.total })).catch(() => ({ items: [], total: 0 }))
    : Promise.resolve({ items: [], total: 0 });

function titleOf(m) {
  if (m.kind !== 'invoice') return at(`mailFailures.kind.${m.kind}`, { number: m.number, level: m.level });
  return at(m.invoice_type === 'credit' ? 'mailFailures.kind.credit' : 'mailFailures.kind.invoice', { number: m.number });
}

function entry(m, ctx) {
  const write = ctx.can('invoices', 'write');
  const draft = m.kind === 'invoice' && m.invoice_status === 'draft';
  // A reminder that reached one address counts as sent, so its level cannot be sent a second time
  const again = write && (m.kind === 'invoice' || (m.status !== 'partial' && m.next));
  return html`<li class="mail-failure" data-failure="${m.id}">
    <div>
      <p><a href="#/invoices/${m.invoice_id}"><strong>${titleOf(m)}</strong></a></p>
      <p class="muted">${[m.client_name, m.to_email, date(m.created_at)].filter(Boolean).join(' · ')}</p>
      <p>${m.status === 'partial' ? html`${at('mailFailures.partial', { addresses: m.rejected })} ` : ''}${m.error}${draft ? html` ${at('mailFailures.still_draft')}` : ''}</p>
    </div>
    <div class="btn-group">
      ${SETTINGS.has(m.cause) && ctx.can('admin', 'write') ? html`<a class="btn sm" href="#/settings?tab=email">${at('mailFailures.to_settings')}</a>` : ''}
      ${CLIENT.has(m.cause) && ctx.can('clients', 'write') ? html`<a class="btn sm" href="#/clients/${m.client_id}">${at('mailFailures.to_client')}</a>` : ''}
      ${again && m.kind === 'invoice' ? html`<a class="btn sm" href="#/invoices/${m.invoice_id}?mail=1">${at('mailFailures.again')}</a>` : ''}
      ${again && m.kind !== 'invoice' ? html`<button class="btn sm" type="button" data-again="${m.id}">${at('mailFailures.again')}</button>` : ''}
      ${write ? html`<button class="btn ghost sm" type="button" data-settle="${m.id}">${at('mailFailures.settle')}</button>` : ''}
    </div>
  </li>`;
}

/** Card with the open notes, or nothing. */
export function mailFailuresCard({ items, total }, ctx) {
  if (!items.length) return '';
  const list = (/** @type {any[]} */ part) => html`<ul class="mail-failures">${part.map((m) => entry(m, ctx))}</ul>`;
  return html`<section class="card card-pad mail-failures-card" aria-labelledby="mail-failures-title">
    <div class="section-title"><h2 id="mail-failures-title"><span class="next-mark" aria-hidden="true"></span>${at(total === 1 ? 'mailFailures.title_one' : 'mailFailures.title', { n: total })}</h2></div>
    ${list(items.slice(0, SHORT))}
    ${items.length > SHORT ? html`<details class="review-more"><summary>${at('mailFailures.more', { n: total - SHORT })}</summary>${list(items.slice(SHORT))}
      ${total > items.length ? html`<p class="muted">${at('mailFailures.newest', { n: items.length })}</p>` : ''}</details>` : ''}
  </section>`;
}

/** Meanwhile another reminder is due than the one that failed: name it with its fee and ask. @param {any} m */
function confirmNext({ level, next }) {
  if (next.level === level) return true;
  const text = at(next.fee > 0 ? 'mailFailures.confirm_next_fee' : 'mailFailures.confirm_next', { level: next.level, fee: money(next.fee, next.currency) });
  return confirmDialog(text, { danger: false, okLabel: at('mailFailures.confirm_ok') });
}

/** @param {any} container @param {any[]} items @param {() => void} redraw */
export function bindMailFailures(container, items, redraw) {
  const act = (/** @type {HTMLButtonElement} */ button, /** @type {() => Promise<void>} */ work) => {
    button.onclick = async () => {
      button.disabled = true;
      try {
        await work();
      } catch (e) {
        toast(e.message, 'error');
      }
      if (container.isConnected && button.isConnected) redraw();
    };
  };
  $$('[data-settle]', container).forEach((b) => act(b, async () => {
    await api.post(`/mail-failures/${b.dataset.settle}/settle`, {});
    toast(at('mailFailures.toast_settled'), 'success');
  }));
  $$('[data-again]', container).forEach((b) => act(b, async () => {
    const m = items.find((x) => x.id === Number(b.dataset.again));
    if (!(await confirmNext(m))) return;
    const { data } = await api.post(`/dunning/invoice/${m.invoice_id}`, { level: m.next.level });
    if (data.status === 'sent' || data.status === 'partial') toast(at('mailFailures.toast_sent'), 'success');
    else toast(data.error || at('mailFailures.toast_failed'), 'error');
  }));
}
