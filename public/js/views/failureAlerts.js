// Faults of the installation that Belegbaum has found itself (src/failureAlerts.js): card on the dashboard and list under "System & errors",
// both only for instance admins. The card is the second way if the mail about a fault cannot be sent.
import { api } from '../api.js';
import { html } from '../ui.js';
import { at, getAdminLocale } from '../i18n/admin.js';
import '../i18n/locales/failureAlerts.js';

const dateTime = (/** @type {string} */ iso) => new Date(iso).toLocaleString(getAdminLocale() === 'en' ? 'en-GB' : 'de-DE', { dateStyle: 'medium', timeStyle: 'short' });

/** @returns {Promise<any>} state of the checks, or null for everyone else and if the request fails */
export const loadFailureAlerts = (ctx) => (ctx.user?.instance_admin ? api.get('/monitoring/alerts').then((r) => r.data).catch(() => null) : Promise.resolve(null));

const faultsOf = (alerts) => (alerts ? alerts.checks.filter((c) => c.status === 'fault') : []);

function whatOf({ kind, reason, detail }) {
  if (reason === 'unchecked') return at('failureAlerts.unchecked');
  const ids = detail.companies || [];
  return at(`failureAlerts.what.${kind}.${reason}`, { percent: detail.percent, companies: at(ids.length === 1 ? 'failureAlerts.company' : 'failureAlerts.companies', { ids: ids.join(', ') }) });
}

const TARGET = { backup: 'backup', disk: 'backup' };

function entry(c) {
  const tab = TARGET[c.kind];
  return html`<li class="mail-failure" data-alert="${c.kind}">
    <div>
      <p><strong>${at(`failureAlerts.title.${c.kind}`)}</strong></p>
      <p>${whatOf(c)} ${c.reason === 'unchecked' ? '' : at(c.reason === 'recipients' ? 'failureAlerts.advice.recipients' : `failureAlerts.advice.${c.kind}`)}</p>
      <p class="muted">${at('failureAlerts.since', { time: dateTime(c.opened_at) })} · ${c.notified_at ? at('failureAlerts.mailed', { time: dateTime(c.notified_at) }) : at('failureAlerts.not_mailed')}</p>
    </div>
    ${tab ? html`<div class="btn-group"><a class="btn sm" href="#/settings?tab=${tab}">${at('failureAlerts.to_backup')}</a></div>` : ''}
  </li>`;
}

/** Card with the open faults, or nothing. */
export function failureAlertsCard(alerts) {
  const faults = faultsOf(alerts);
  if (!faults.length && !alerts?.stale) return '';
  return html`<section class="card card-pad mail-failures-card" aria-labelledby="failure-alerts-title">
    <div class="section-title"><h2 id="failure-alerts-title"><span class="next-mark" aria-hidden="true"></span>${at('failureAlerts.card')}</h2>
      <a class="btn sm" href="#/settings?tab=system">${at('failureAlerts.to_system')}</a></div>
    ${alerts.stale ? html`<p>${at('failureAlerts.stale')}</p>` : ''}
    ${faults.length ? html`<ul class="mail-failures">${faults.map(entry)}</ul>` : ''}
  </section>`;
}

const BADGE = { ok: 'paid', fault: 'failed', off: 'neutral', pending: 'neutral' };

/** All checks with their state, for "System & errors". */
export function failureAlertsList(alerts) {
  if (!alerts) return '';
  const way = alerts.mail_configured ? 'failureAlerts.way_mail' : 'failureAlerts.way_none';
  return html`<div class="card card-pad mt-16">
    <div class="section-title"><h2>${at('failureAlerts.list')}</h2></div>
    ${alerts.active
      ? html`<p class="muted" style="max-width:75ch">${at(way)}</p>
        ${alerts.stale ? html`<p>${at('failureAlerts.stale')}</p>` : ''}
        <ul class="mail-failures">${alerts.checks.map((c) => html`<li class="mail-failure" data-check="${c.kind}">
          <div><p><strong>${at(`failureAlerts.check.${c.kind}`)}</strong></p>
            <p class="muted">${c.status === 'fault' ? whatOf(c) : c.status === 'off' ? at(`failureAlerts.off.${c.kind}`) : c.status === 'pending' ? at('failureAlerts.pending') : at('failureAlerts.checked', { time: dateTime(c.checked_at) })}</p></div>
          <span class="badge ${BADGE[c.status]}">${at(`failureAlerts.status.${c.status}`)}</span></li>`)}</ul>
        <p class="muted mb-0" style="max-width:75ch">${at('failureAlerts.limits')}</p>`
      : html`<p class="muted mb-0">${at('failureAlerts.inactive')}</p>`}
  </div>`;
}
