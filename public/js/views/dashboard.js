import { api } from '../api.js';
import { money, date, statusBadge, legacyBadge, monthLabel, html, emptyState, icon } from '../ui.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/dashboard.js';
import '../i18n/locales/tutorial.js';
import { tutorialSummary } from './tutorial.js';

export async function renderDashboard(container, ctx) {
  container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
  let d;
  try {
    d = (await api.get('/dashboard')).data;
  } catch (e) {
    container.innerHTML = html`<div class="card card-pad">${at('common.error.prefix', { message: e.message })}</div>`;
    return;
  }
  const cur = d.currency;
  const k = d.kpis;
  // The server returns key figures without a read right as null (see d.hidden)
  const km = (v) => (v == null ? '–' : money(v, cur));
  const maxBar = Math.max(1, ...d.revenueByMonth.map((m) => Math.max(m.revenue, m.expenses)));

  const bars = d.revenueByMonth
    .map(
      (m) => html`
      <div class="bar-col" title="${at('dashboard.chart.bar_title', { month: monthLabel(m.month), revenue: money(m.revenue, cur), expenses: money(m.expenses, cur) })}">
        <div class="bar-pair">
          <div class="bar" style="height:${Math.round((m.revenue / maxBar) * 100)}%"></div>
          <div class="bar exp" style="height:${Math.round((m.expenses / maxBar) * 100)}%"></div>
        </div>
        <div class="lbl">${monthLabel(m.month).split(' ')[0]}</div>
      </div>`
    );

  const maxClient = Math.max(1, ...d.topClients.map((c) => c.total));
  const topClients = d.topClients.length
    ? d.topClients
        .map(
          (c) => html`
      <div class="hbar">
        <div class="name"><a href="#/clients/${c.id}">${c.name}</a></div>
        <div class="track"><div class="fill" style="width:${Math.round((c.total / maxClient) * 100)}%"></div></div>
        <div class="val">${money(c.total, cur)}</div>
      </div>`
        )
    : html`<p class="muted">${at('dashboard.top_clients.empty')}</p>`;

  const statusRows = d.statusCounts.length
    ? d.statusCounts
        .map(
          (s) => html`<tr><td>${statusBadge(s.status)}</td><td class="num">${s.count}</td><td class="num">${money(s.total, cur)}</td></tr>`
        )
    : html`<tr><td colspan="3" class="muted">${at('dashboard.status.empty')}</td></tr>`;

  const recent = d.recentInvoices.length
    ? d.recentInvoices
        .map(
          (i) => html`<tr class="row-link" data-href="#/invoices/${i.id}">
        <td class="nowrap"><strong>${i.number}</strong>${legacyBadge(i)}</td>
        <td>${i.client_name}</td>
        <td>${date(i.invoice_date)}</td>
        <td>${statusBadge(i.effective_status || i.status)}</td>
        <td class="num">${money(i.total, i.currency || cur)}</td>
      </tr>`
        )
    : html`<tr><td colspan="5" class="muted">${at('dashboard.recent.empty')}</td></tr>`;

  const payments = d.recentPayments.length
    ? d.recentPayments
        .map(
          (p) => html`<tr><td class="nowrap"><strong>${p.number}</strong></td><td>${p.client_name}</td><td>${date(p.payment_date)}</td><td class="num">${money(p.amount, cur)}</td></tr>`
        )
    : html`<tr><td colspan="4" class="muted">${at('dashboard.payments.empty')}</td></tr>`;

  const can = (mod, level = 'read') => (typeof ctx.can === 'function' ? ctx.can(mod, level) : true);
  const tutorial = await tutorialSummary(can).catch(() => null);
  // New company without a single invoice: first the way to the first invoice instead of empty key figures
  const noInvoicesYet = !d.hidden.includes('invoices') && !d.statusCounts.length && !d.recentInvoices.length && can('invoices', 'write');
  const start = noInvoicesYet
    ? html`<div class="card" style="margin-bottom:16px">${emptyState(at('dashboard.start.title'), {
        illustration: 'invoice',
        valueProp: at('dashboard.start.value'),
        actionHtml: tutorial?.mission
          ? html`<a href="#/tutorial" class="btn primary">${icon('map')} ${at('dashboard.start.tutorial')}</a><a href="#/invoices/new" class="btn">${at('dashboard.start.action')}</a>`
          : html`<a href="#/invoices/new" class="btn primary">${at('dashboard.start.action')}</a>`,
      })}</div>`
    : '';

  // "Als Nächstes": concrete tasks from the numbers (overdue, drafts, open) and the next tutorial step
  const count = (st) => d.statusCounts.find((x) => x.status === st)?.count || 0;
  const todo = [
    k.overdue > 0 && can('invoices', 'write') ? { tone: 'danger', href: '#/dunning', title: at('dashboard.next.overdue'), value: money(k.overdue, cur) } : null,
    count('draft') > 0 && can('invoices', 'write') ? { tone: 'neutral', href: '#/invoices', title: at('dashboard.next.drafts'), value: String(count('draft')) } : null,
    count('sent') + count('partial') > 0 ? { tone: 'info', href: '#/invoices', title: at('dashboard.next.open'), value: String(count('sent') + count('partial')) } : null,
    tutorial && tutorial.next ? { tone: 'tutorial', href: tutorial.mission ? '#/tutorial' : `#/tutorial?ch=${tutorial.next.chapter}`, title: at('dashboard.next.tutorial', { step: at(`tutorial.step.${tutorial.next.step}.title`) }), value: `${tutorial.percent} %` } : null,
  ].filter(Boolean);
  const nextCard = html`<div class="card card-pad next-card">
    <div class="section-title"><h2>${at('dashboard.next.title')}</h2></div>
    ${todo.length
      ? html`<ul class="next-list">${todo.map((t) => html`<li><a class="next-item tone-${t.tone}" href="${t.href}"><span class="next-mark" aria-hidden="true"></span><span class="next-text">${t.title}</span><span class="next-value">${t.value}</span>${icon('arrow')}</a></li>`)}</ul>`
      : html`<p class="muted">${at('dashboard.next.none')}</p>`}
  </div>`;

  // Completely new company (no payments or expenses either): only the start path, no empty key figures and tables
  if (start && !d.recentPayments.length && !d.revenueByMonth.some((m) => m.expenses > 0)) {
    container.innerHTML = start;
    return;
  }

  container.innerHTML = html`
    ${start}
    <div class="grid cols-4">
      <div class="card kpi accent"><div class="label">${at('dashboard.kpi.revenue_total')}</div><div class="value">${km(k.totalRevenue)}</div><div class="sub">${at('dashboard.kpi.revenue_month', { amount: km(k.revenueMonth) })}</div></div>
      <div class="card kpi warning"><div class="label">${at('dashboard.kpi.open')}</div><div class="value">${km(k.openBalance)}</div><div class="sub">${at('dashboard.kpi.clients', { n: k.clientCount == null ? '–' : k.clientCount })}</div></div>
      <div class="card kpi danger"><div class="label">${at('dashboard.kpi.overdue')}</div><div class="value">${km(k.overdue)}</div><div class="sub">${at('dashboard.kpi.overdue_sub')}</div></div>
      <div class="card kpi success"><div class="label">${at('dashboard.kpi.expenses_year')}</div><div class="value">${km(k.expensesYear)}</div><div class="sub">${at('dashboard.kpi.expenses_month', { amount: km(k.expensesMonth) })}</div></div>
    </div>

    <div class="dash-grid mt-16">
      <div class="dash-col dash-main">
        <div class="card card-pad">
          <div class="section-title"><h2>${at('dashboard.chart.title')}</h2></div>
          <div class="bars">${bars}</div>
          <div class="bar-legend">
            <span><span class="dot"></span>${at('dashboard.chart.revenue')}</span>
            <span><span class="dot exp"></span>${at('dashboard.chart.expenses')}</span>
          </div>
          <p class="muted mt-16 mb-0" style="max-width:75ch">${at('dashboard.chart.hint')}</p>
        </div>
        <div class="card card-pad">
          <div class="section-title"><h2>${at('dashboard.recent.title')}</h2>${can('invoices', 'write') ? html`<a href="#/invoices/new" class="btn primary sm">${icon('plus')} ${at('dashboard.recent.new')}</a>` : ''}</div>
          <div class="table-wrap"><table class="stack"><thead><tr><th>${at('dashboard.th_number')}</th><th>${at('common.field.client')}</th><th>${at('common.field.date')}</th><th>${at('common.field.status')}</th><th class="num">${at('dashboard.th_total')}</th></tr></thead>
          <tbody>${recent}</tbody></table></div>
        </div>
        <div class="card card-pad">
          <div class="section-title"><h2>${at('dashboard.payments.title')}</h2><a href="#/payments" class="btn sm">${at('dashboard.view_all')}</a></div>
          <div class="table-wrap"><table class="stack"><thead><tr><th>${at('dashboard.th_number')}</th><th>${at('common.field.client')}</th><th>${at('common.field.date')}</th><th class="num">${at('common.field.amount')}</th></tr></thead>
          <tbody>${payments}</tbody></table></div>
        </div>
      </div>
      <div class="dash-col dash-side">
        ${nextCard}
        <div class="card card-pad">
          <div class="section-title"><h2>${at('dashboard.status.title')}</h2><a href="#/invoices" class="btn sm">${at('dashboard.view_all')}</a></div>
          <div class="table-wrap"><table><thead><tr><th>${at('common.field.status')}</th><th class="num">${at('dashboard.status.th_count')}</th><th class="num">${at('dashboard.th_total')}</th></tr></thead>
          <tbody>${statusRows}</tbody></table></div>
        </div>
        <div class="card card-pad">
          <div class="section-title"><h2>${at('dashboard.top_clients.title')}</h2></div>
          ${topClients}
        </div>
      </div>
    </div>`;
}
