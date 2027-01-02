import { api, downloadFile } from '../api.js';
import { $, $$, money, unitPrice, number, date, toast, monthLabel, statusBadge, legacyBadge, html, openModal, confirmDialog, todayIso, icon } from '../ui.js';
import { checkNumbers, numeric } from '../numberInput.js';
import { readField } from '../numberText.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/reports.js';
import { categoryLabel } from './expenses.js';
import { skippedNote, skippedText } from '../currency.js';
import { fillReviewLink } from './updateReview.js';

const TABS = [
  ['profit-loss', 'reports.tabs.profit_loss'],
  ['cash-basis', 'reports.tabs.cash'],
  ['vat-return', 'reports.tabs.vat_return'],
  ['aged-receivables', 'reports.tabs.aged'],
  ['tax-summary', 'reports.tabs.tax'],
  ['sales-by-client', 'reports.tabs.sales'],
  ['expenses-by-category', 'reports.tabs.expenses'],
  ['activity', 'reports.tabs.activity'],
  ['builder', 'reports.tabs.builder'],
];

/** Official sources of the cash basis report besides the form of the year (src/cashBasis.js). */
const ESTG = [['§ 4', '4'], ['§ 6', '6'], ['§ 7', '7'], ['§ 9b', '9b'], ['§ 11', '11']];

/** The current year and the five before it as options. */
function yearOptions(selected) {
  const thisYear = Number(todayIso().slice(0, 4));
  return Array.from({ length: 6 }, (_, i) => thisYear - i).map((y) => html`<option value="${y}" ${y === selected ? 'selected' : ''}>${y}</option>`);
}

/** Cash basis report (EÜR): receipts and expenses of a year in the lines of the official form. */
async function renderCashBasis(body, cur, year, { chooseYear, isCurrent }) {
  const d = (await api.get(`/reports/cash-basis?year=${year}`)).data;
  // Another tab or year was chosen while this one was loading
  if (!isCurrent()) return;
  const n = d.notices;
  const lineNo = (r) => r.line || '–';
  const row = (r) => html`<tr><td class="num">${lineNo(r)}</td><td>${at(`reports.cash.line.${r.code}`)}
      ${r.non_deductible ? html`<br><small class="muted">${at('reports.cash.non_deductible', { amount: money(r.non_deductible, cur) })}</small>` : ''}
      ${r.not_taxable ? html`<br><small class="muted">${at('reports.cash.not_taxable', { amount: money(r.not_taxable.amount, cur), line: lineNo(r.not_taxable) })}</small>` : ''}</td>
    <td class="num">${money(r.amount, cur)}</td></tr>`;
  const table = (title, rows, empty, sumLabel, sum) => html`
    <div class="mt-24"><h3>${title}</h3></div>
    <div class="table-wrap"><table class="cash-basis">
      <thead><tr><th class="num" style="width:1%">${at('reports.cash.col.line')}</th><th>${at('reports.cash.col.name')}</th><th class="num">${at('common.field.amount')}</th></tr></thead>
      <tbody>${rows.length ? rows.map(row) : html`<tr><td colspan="3" class="muted">${empty}</td></tr>`}</tbody>
      <tfoot><tr class="total-row"><td></td><td>${sumLabel}</td><td class="num">${money(sum, cur)}</td></tr></tfoot>
    </table></div>`;
  const notes = [
    skippedText(d.skipped),
    n.payment_assumed.count && at('reports.cash.note.assumed', { count: n.payment_assumed.count, total: money(n.payment_assumed.total, cur) }),
    n.payment_open.count && at('reports.cash.note.open', { count: n.payment_open.count, total: money(n.payment_open.total, cur) }),
    n.legacy.count && at('reports.cash.note.legacy', { count: n.legacy.count, total: money(n.legacy.total, cur) }),
    n.vat_payments_missing && at('reports.cash.note.vat_missing'),
    n.vat_shifted.length && at('reports.cash.note.vat_shifted', { total: money(n.vat_shifted.reduce((s, v) => s + v.amount, 0), cur), year: d.year + 1 }),
    n.without_category && at('reports.cash.note.no_category', { count: n.without_category }),
    n.possible_assets && html`${at('reports.cash.note.assets', { count: n.possible_assets })} ${d.asset_register ? html`<a href="#/assets">${at('reports.cash.note.assets_enter')}</a>` : at('reports.cash.note.assets_off')}`,
    n.sold_without_invoice.length && at('reports.cash.note.sold', { list: n.sold_without_invoice.join(', ') }),
    n.withdrawn.length && at('reports.cash.note.withdrawn', { list: n.withdrawn.join(', ') }),
    d.income.some((r) => r.code === 'unassigned') && at('reports.cash.note.unassigned', { currency: cur }),
    d.expenses.some((r) => r.code === '221') && at('reports.cash.note.travel'),
    !d.form && at(d.form_pending ? 'reports.cash.note.form_pending' : 'reports.cash.note.no_form', { year: d.year }),
  ].filter(Boolean);
  const link = (href, text) => html`<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  body.innerHTML = html`
    <div class="card card-pad">
      <div class="section-title"><h2>${at('reports.cash.title', { year: d.year })}</h2>
        <div class="btn-group">
          <select id="cash-year" style="width:auto" aria-label="${at('reports.cash.year')}">${yearOptions(d.year)}</select>
          <button class="btn" id="cash-csv">${at('reports.cash.csv')}</button>
        </div>
      </div>
      <p class="muted" style="max-width:75ch">${at('reports.cash.preview')}</p>
      <p><span class="chip">${at('reports.cash.profit')} <strong>${money(d.totals.profit, cur)}</strong></span></p>
      ${notes.length ? html`<div class="export-note"><p><strong>${at('reports.cash.note.title')}</strong></p><ul>${notes.map((t) => html`<li>${t}</li>`)}</ul></div>` : ''}
      ${table(at('reports.cash.income'), d.income, at('reports.cash.no_income'), at('reports.cash.sum_income'), d.totals.income)}
      ${table(at('reports.cash.expenses'), d.expenses, at('reports.cash.no_expenses'), at('reports.cash.sum_expenses'), d.totals.expenses)}
      <p class="muted mt-16" style="max-width:75ch">${at(d.asset_register ? 'reports.cash.missing_assets_on' : 'reports.cash.missing')}</p>
      <p class="muted mb-0">${at('reports.cash.sources')} ${d.form ? html`${link(d.form.source, at('reports.cash.source_form', { year: d.form.year }))}, ` : ''}${ESTG.map(([label, file], i) => html`${i ? ', ' : ''}${link(`https://www.gesetze-im-internet.de/estg/__${file}.html`, `${label} EStG`)}`)}</p>
    </div>`;
  /** @type {HTMLSelectElement} */ ($('#cash-year', body)).onchange = (e) => chooseYear(Number(/** @type {HTMLSelectElement} */ (e.target).value));
  $('#cash-csv', body).onclick = () => downloadFile(`/reports/cash-basis?year=${d.year}&format=csv`, at('reports.cash.csv_name', { year: d.year })).catch((err) => toast(err.message, 'error'));
}

/** Years with a stored form for the advance VAT return, and the sources besides the form (src/vatReturn.js). */
const VAT_RETURN_YEARS = [2026, 2027];
const USTG = [['§ 13', '13'], ['§ 13b', '13b'], ['§ 15', '15'], ['§ 17', '17'], ['§ 18b', '18b'], ['§ 20', '20']];
const VAT_SECTIONS = ['taxable', 'exempt', 'acquisitions', 'recipient', 'other', 'input'];
/** Chosen period, kept while the app is open: whoever files quarterly does not want to choose the quarter again every time. */
let vatPeriod = '';

/** Months and quarters with a form up to the current one, newest first. */
function vatPeriods() {
  const [year, month] = todayIso().split('-').map(Number);
  const months = [];
  const quarters = [];
  for (const y of VAT_RETURN_YEARS.filter((x) => x <= year).reverse()) {
    for (let m = y === year ? month : 12; m >= 1; m--) {
      months.push(`${y}-${String(m).padStart(2, '0')}`);
      if (m % 3 === 1) quarters.push(`${y}-Q${(m + 2) / 3}`);
    }
  }
  return { months, quarters };
}

/** Figures for the advance VAT return by field code of the official form, for copying by hand. */
async function renderVatReturn(body) {
  const { months, quarters } = vatPeriods();
  const label = (p) => (p.includes('Q') ? at('reports.vat.quarter', { n: p.slice(6), year: p.slice(0, 4) }) : monthLabel(p));
  // The return is due after the end of the period, so the last complete month comes first
  if (!vatPeriod) vatPeriod = months.find((m) => m < todayIso().slice(0, 7)) || months[0];
  const wanted = vatPeriod;
  const d = (await api.get(`/reports/vat-return?period=${wanted}`)).data;
  // Another period or tab was chosen while this one was loading
  if (wanted !== vatPeriod || !$('#report-tabs [data-tab="vat-return"].active')) return;
  const n = d.notices;
  const list = (numbers) => numbers.slice(0, 10).join(', ') + (numbers.length > 10 ? ' …' : '');
  const code = (c) => html`<strong>${c}</strong>`;
  const row = (r) => html`<tr><td class="num">${r.line}</td><td class="stack-title">${at(`reports.vat.code.${r.code}`)}</td>
    <td class="num">${r.base === null ? '' : code(r.code)}</td><td class="num">${r.base === null ? '' : number(r.base, 0)}</td>
    <td class="num">${r.base === null ? code(r.code) : r.tax_code ? code(r.tax_code) : ''}</td><td class="num">${r.tax === null ? '' : money(r.tax, d.currency)}</td></tr>`;
  const sum = (line, text, field, amount) => html`<tr class="total-row"><td class="num">${line}</td><td class="stack-title">${text}</td><td></td><td></td><td class="num">${field}</td><td class="num">${money(amount, d.currency)}</td></tr>`;
  const t = d.totals;
  const REASON = { vat_id: 'reports.vat.skip.vat_id', country: 'reports.vat.skip.country' };
  const notes = [
    n.small_business && at('reports.vat.note.small'),
    d.method === 'changed' && at('reports.vat.note.changed'),
    n.unclear_zero.numbers.length && at('reports.vat.note.unclear', { total: money(n.unclear_zero.net, d.currency), list: list(n.unclear_zero.numbers) }),
    skippedText(d.skipped),
    ...Object.keys(REASON).map((reason) => {
      const numbers = d.skipped.filter((s) => s.reason === reason).map((s) => s.number);
      return numbers.length && at(REASON[reason], { list: list(numbers) });
    }),
    n.legacy.count && at('reports.vat.note.legacy', { count: n.legacy.count, list: n.legacy.numbers.join(', ') + (n.legacy.count > n.legacy.numbers.length ? ' …' : '') }),
    n.foreign_input_tax.length && at('reports.vat.note.foreign_input', { list: list(n.foreign_input_tax) }),
    n.reverse_charge_unmarked && at('reports.vat.note.unmarked', { count: n.reverse_charge_unmarked }),
    n.open_payments.count && at('reports.vat.note.payments', { count: n.open_payments.count, total: money(n.open_payments.total, d.currency) }),
    n.credits_not_paid_out.length && at('reports.vat.note.credits', { list: list(n.credits_not_paid_out) }),
    n.earlier_periods.length && at('reports.vat.note.earlier', { list: list(n.earlier_periods.map((x) => `${x.number} (${monthLabel(x.month)}${x.locked ? `, ${at('reports.vat.locked')}` : ''})`)) }),
    n.invoiced_later.length && `${at('reports.vat.note.later', { list: list(n.invoiced_later.map((x) => x.number)) })}${d.locked ? ` ${at('reports.vat.note.locked')}` : ''}`,
  ].filter(Boolean);
  const link = (href, text) => html`<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  const options = (values) => values.map((p) => html`<option value="${p}" ${p === d.period ? 'selected' : ''}>${label(p)}</option>`);
  body.innerHTML = html`
    <div class="card card-pad">
      <div class="section-title"><h2>${at('reports.vat.title', { period: label(d.period) })}</h2>
        <div class="btn-group">
          <select id="vat-period" style="width:auto" aria-label="${at('reports.vat.period')}"><optgroup label="${at('reports.vat.months')}">${options(months)}</optgroup><optgroup label="${at('reports.vat.quarters')}">${options(quarters)}</optgroup></select>
          <button class="btn" id="vat-csv">${at('reports.vat.csv')}</button>
        </div>
      </div>
      <p class="muted" style="max-width:75ch">${at('reports.vat.preview')} ${at(d.method === 'supplies' ? 'reports.vat.by_supplies' : 'reports.vat.by_receipts')}</p>
      <p><span class="chip">${at(t.payable < 0 ? 'reports.vat.refund' : 'reports.vat.payable')} <strong>${money(Math.abs(t.payable), d.currency)}</strong></span></p>
      ${notes.length ? html`<div class="export-note"><p><strong>${at('reports.cash.note.title')}</strong></p><ul>${notes.map((x) => html`<li>${x}</li>`)}</ul></div>` : ''}
      <div class="table-wrap mt-24"><table class="vat-return stack stack-full stack-sparse">
        <thead><tr><th class="num">${at('reports.cash.col.line')}</th><th>${at('reports.cash.col.name')}</th><th class="num">${at('reports.vat.col.code')}</th><th class="num">${at('reports.vat.col.base')}</th><th class="num">${at('reports.vat.col.code')}</th><th class="num">${at('reports.tax.col.tax')}</th></tr></thead>
        ${VAT_SECTIONS.map((s) => [s, d.rows.filter((r) => r.section === s)]).filter(([, rows]) => rows.length).map(([s, rows]) => html`<tbody>
          <tr class="group-row"><th colspan="6" scope="rowgroup">${at(`reports.vat.section.${s}`)}</th></tr>${rows.map(row)}</tbody>`)}
        <tfoot>
          ${sum(t.output_tax_line, at('reports.vat.sum_output'), '', t.output_tax)}
          ${sum(t.payable_line, at('reports.vat.sum_payable'), t.payable_code, t.payable)}
        </tfoot>
      </table></div>
      <p class="muted mt-16" style="max-width:75ch">${at('reports.vat.rounding')} ${at('reports.vat.missing')}</p>
      <p class="muted mb-0">${at('reports.cash.sources')} ${link(d.form.source, at('reports.vat.source_form', { year: d.form.year }))}, ${USTG.map(([name, file], i) => html`${i ? ', ' : ''}${link(`https://www.gesetze-im-internet.de/ustg_1980/__${file}.html`, `${name} UStG`)}`)}</p>
    </div>`;
  /** @type {HTMLSelectElement} */ ($('#vat-period', body)).onchange = (e) => {
    vatPeriod = /** @type {HTMLSelectElement} */ (e.target).value;
    renderVatReturn(body).catch((err) => toast(err.message, 'error'));
  };
  $('#vat-csv', body).onclick = () => downloadFile(`/reports/vat-return?period=${d.period}&format=csv`, at('reports.vat.csv_name', { period: d.period })).catch((err) => toast(err.message, 'error'));
}

export async function renderReports(container, ctx) {
  let tab = 'profit-loss';
  /** Year of the reports below; it stays when the user changes the tab. */
  let year = Number(todayIso().slice(0, 4));
  const cur = ctx.company.currency;
  const yearSelect = () => html`<select id="report-year" style="width:auto" aria-label="${at('reports.cash.year')}">${yearOptions(year)}</select>`;

  container.innerHTML = html`
    <div class="pill-tabs mb-0" id="report-tabs">
      ${TABS.filter(([v]) => (v !== 'activity' || ctx.can('audit')) && (v !== 'cash-basis' || ctx.company.cash_basis_report) && (v !== 'vat-return' || ctx.company.vat_return_report)).map(([v, k]) => html`<button data-tab="${v}" class="${v === tab ? 'active' : ''}">${at(k)}</button>`)}
    </div>
    <div id="report-body" class="mt-16"></div>
    <div id="review-link"></div>`;
  fillReviewLink($('#review-link', container));

  const body = $('#report-body', container);

  const chooseYear = (value) => {
    year = value;
    load();
  };

  const load = async () => {
    // Whole year, the current one until today
    const from = `${year}-01-01`;
    const today = todayIso(); // read again: the page may stay open over the turn of the year
    const to = year === Number(today.slice(0, 4)) ? today : `${year}-12-31`;
    const wanted = `${tab} ${year}`;
    /** false if another tab or year was chosen while this one was loading */
    const isCurrent = () => wanted === `${tab} ${year}`;
    body.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    try {
      if (tab === 'builder') {
        await renderBuilder(body, ctx);
      } else if (tab === 'cash-basis') {
        await renderCashBasis(body, cur, year, { chooseYear, isCurrent });
      } else if (tab === 'vat-return') {
        await renderVatReturn(body);
      } else if (tab === 'profit-loss') {
        const d = (await api.get(`/reports/profit-loss?year=${year}`)).data;
        if (!isCurrent()) return;
        body.innerHTML = html`
          <div class="card card-pad">
            <div class="section-title"><h2>${at('reports.pl.title', { year: d.year })}</h2>
              <div class="btn-group">${yearSelect()}<span class="chip">${at('reports.pl.result')} <strong style="color:${d.totals.profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${money(d.totals.profit, cur)}</strong></span></div>
            </div>
            ${skippedNote(d.skipped)}
            <div class="table-wrap"><table>
              <thead><tr><th>${at('reports.pl.col.month')}</th><th class="num">${at('reports.col.revenue')}</th><th class="num">${at('reports.pl.col.expenses')}</th><th class="num">${at('reports.pl.col.profit')}</th></tr></thead>
              <tbody>${d.months.map((m) => html`<tr><td>${monthLabel(m.month)}</td><td class="num">${money(m.revenue, cur)}</td><td class="num">${money(m.expenses, cur)}</td><td class="num" style="color:${m.profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${money(m.profit, cur)}</td></tr>`)}</tbody>
              <tfoot><tr class="total-row"><td>${at('common.word.total')}</td><td class="num">${money(d.totals.revenue, cur)}</td><td class="num">${money(d.totals.expenses, cur)}</td><td class="num">${money(d.totals.profit, cur)}</td></tr></tfoot>
            </table></div>
            <p class="muted mt-16 mb-0" style="max-width:75ch">${at('reports.pl.hint')} ${at(ctx.company.cash_basis_report ? 'reports.pl.hint_on' : 'reports.pl.hint_off')}</p>
          </div>`;
      } else if (tab === 'aged-receivables') {
        const d = (await api.get('/reports/aged-receivables')).data;
        const b = d.buckets;
        body.innerHTML = html`
          <div class="grid cols-4">
            ${[['reports.aged.current', b.current], ['reports.aged.d1_30', b.d1_30], ['reports.aged.d31_60', b.d31_60], ['reports.aged.over90', b.over90]].map(([k, v]) => html`<div class="card kpi ${k === 'reports.aged.over90' ? 'danger' : 'warning'}"><div class="label">${at(k)}</div><div class="value">${money(v, cur)}</div></div>`)}
          </div>
          <div class="card card-pad mt-16">
            <div class="section-title"><h2>${at('reports.aged.title')}</h2><span class="chip">${at('reports.total_label')} <strong>${money(d.total, cur)}</strong></span></div>
            ${skippedNote(d.skipped)}
            ${d.truncated ? html`<p class="muted">${at('reports.aged.truncated', { shown: d.rows.length, count: d.count })}</p>` : ''}
            <div class="table-wrap"><table class="stack stack-full">
              <thead><tr><th>${at('reports.col.invoice')}</th><th>${at('common.field.client')}</th><th>${at('common.field.due_date')}</th><th class="num">${at('reports.col.days_overdue')}</th><th class="num">${at('reports.col.open')}</th></tr></thead>
              <tbody>${d.rows.length ? d.rows.map((r) => html`<tr class="row-link" data-href="#/invoices/${r.id}"><td><strong>${r.number}</strong>${legacyBadge(r)}</td><td>${r.client_name}</td><td>${date(r.due_date)}</td><td class="num">${r.days_overdue || '–'}</td><td class="num">${money(r.balance, r.currency || cur)}</td></tr>`) : html`<tr><td colspan="5" class="muted">${at('reports.aged.empty')}</td></tr>`}</tbody>
            </table></div>
          </div>`;
      } else if (tab === 'tax-summary') {
        const d = (await api.get(`/reports/tax-summary?from=${from}&to=${to}`)).data;
        if (!isCurrent()) return;
        const numbers = (x) => x.numbers.join(', ') + (x.count > x.numbers.length ? ' …' : '');
        const other = ['issued', 'supplied', 'credited', 'refunded'].filter((k) => d.other_period[k].count)
          .map((k) => at(`reports.tax.other.${k}`, { count: d.other_period[k].count, list: numbers(d.other_period[k]) }));
        if (d.legacy.count) other.push(at('reports.tax.legacy', { count: d.legacy.count, list: numbers(d.legacy) }));
        body.innerHTML = html`
          <div class="card card-pad">
            <div class="section-title"><h2>${at('reports.tax.title', { from: date(d.from), to: date(d.to) })}</h2>${yearSelect()}</div>
            ${skippedNote(d.skipped)}
            <div class="table-wrap"><table>
              <thead><tr><th>${at('common.field.tax_rate')}</th><th class="num">${at('reports.tax.col.net')}</th><th class="num">${at('reports.tax.col.tax')}</th></tr></thead>
              <tbody>${d.rows.length ? d.rows.map((r) => html`<tr><td>${r.tax_rate}%</td><td class="num">${money(r.net, cur)}</td><td class="num">${money(r.tax, cur)}</td></tr>`) : html`<tr><td colspan="3" class="muted">${at('common.state.no_data')}</td></tr>`}</tbody>
              <tfoot>
                <tr class="total-row"><td>${at('common.word.total')}</td><td class="num">${money(d.totals.net, cur)}</td><td class="num">${money(d.totals.tax, cur)}</td></tr>
                ${d.cash_discount.net || d.cash_discount.tax ? html`<tr class="muted"><td>${at('reports.tax.cash_discount')}</td><td class="num">${money(-d.cash_discount.net, cur)}</td><td class="num">${money(-d.cash_discount.tax, cur)}</td></tr>` : ''}
                <tr><td colspan="2">${at('reports.tax.input_vat')}</td><td class="num">${money(d.expenseTax, cur)}</td></tr>
                <tr style="font-weight:700"><td colspan="2">${at('reports.tax.payable')}</td><td class="num">${money(d.totals.tax - d.expenseTax, cur)}</td></tr>
              </tfoot>
            </table></div>
            <div class="export-note"><p>${at(d.method === 'receipts' ? 'reports.tax.by_receipts' : 'reports.tax.by_invoice')}${d.method === 'changed' ? ` ${at('reports.vat.note.changed')}` : ''}</p>
              ${other.length ? html`<ul>${other.map((x) => html`<li>${x}</li>`)}</ul>` : ''}</div>
            <p class="muted mt-16 mb-0" style="max-width:75ch">${at('reports.tax.hint')} ${at(ctx.company.vat_return_report ? 'reports.tax.hint_on' : 'reports.tax.hint_off')}</p>
          </div>`;
      } else if (tab === 'sales-by-client') {
        const d = (await api.get(`/reports/sales-by-client?from=${from}&to=${to}`)).data;
        if (!isCurrent()) return;
        body.innerHTML = html`
          <div class="card card-pad">
            <div class="section-title"><h2>${at('reports.sales.title', { from: date(d.from), to: date(d.to) })}</h2>${yearSelect()}</div>
            ${skippedNote(d.skipped)}
            <div class="table-wrap"><table class="stack stack-full">
              <thead><tr><th>${at('common.field.client')}</th><th class="num">${at('reports.sales.col.invoices')}</th><th class="num">${at('reports.col.revenue')}</th><th class="num">${at('common.status.paid')}</th><th class="num">${at('reports.col.open')}</th></tr></thead>
              <tbody>${d.rows.length ? d.rows.map((r) => html`<tr><td class="stack-title">${r.name}</td><td class="num">${r.invoice_count}</td><td class="num">${money(r.total, cur)}</td><td class="num">${money(r.paid, cur)}</td><td class="num">${money(r.balance, cur)}</td></tr>`) : html`<tr><td colspan="5" class="muted">${at('reports.sales.empty')}</td></tr>`}</tbody>
            </table></div>
          </div>`;
      } else if (tab === 'expenses-by-category') {
        const d = (await api.get(`/reports/expenses-by-category?from=${from}&to=${to}`)).data;
        if (!isCurrent()) return;
        const max = Math.max(1, ...d.rows.map((r) => r.total));
        body.innerHTML = html`
          <div class="card card-pad">
            <div class="section-title"><h2>${at('reports.expcat.title', { from: date(d.from), to: date(d.to) })}</h2><div class="btn-group">${yearSelect()}<span class="chip">${at('reports.total_label')} <strong>${money(d.total, cur)}</strong></span></div></div>
            ${skippedNote(d.skipped)}
            ${d.rows.length ? d.rows.map((r) => html`<div class="hbar"><div class="name">${categoryLabel(r.category)}</div><div class="track"><div class="fill" style="width:${Math.round((r.total / max) * 100)}%"></div></div><div class="val">${money(r.total, cur)}</div></div>`) : html`<p class="muted">${at('reports.expcat.empty')}</p>`}
          </div>`;
      } else if (tab === 'activity') {
        const d = (await api.get('/reports/activity')).data;
        const icons = { created: 'plus', updated: 'edit', deleted: 'trash', status: 'arrow', emailed: 'mail', converted: 'arrow', approved: 'check' };
        body.innerHTML = html`
          <div class="card card-pad">
            <div class="section-title"><h2>${at('reports.activity.title')}</h2></div>
            <div class="table-wrap"><table class="stack stack-full">
              <thead><tr><th>${at('reports.activity.col.time')}</th><th>${at('reports.activity.col.action')}</th><th>${at('common.field.description')}</th></tr></thead>
              <tbody>${d.length ? d.map((a) => html`<tr><td class="muted">${date(a.created_at)} ${String(a.created_at).slice(11, 16)}</td><td>${icons[a.action] ? icon(icons[a.action]) : ''} ${a.action}</td><td class="stack-title">${a.message}</td></tr>`) : html`<tr><td colspan="3" class="muted">${at('reports.activity.empty')}</td></tr>`}</tbody>
            </table></div>
          </div>`;
      }
      const select = /** @type {HTMLSelectElement | null} */ (body.querySelector('#report-year'));
      if (select) {
        select.onchange = () => chooseYear(Number(select.value));
      }
    } catch (e) {
      if (!isCurrent()) return;
      body.innerHTML = html`<div class="card card-pad">${at('common.error.prefix', { message: e.message })}</div>`;
      toast(e.message, 'error');
    }
  };

  $$('#report-tabs button', container).forEach((b) => {
    b.onclick = () => {
      tab = b.dataset.tab;
      $$('#report-tabs button', container).forEach((x) => x.classList.toggle('active', x === b));
      load();
    };
  });

  await load();
  void statusBadge;
}

/* ------------------------------------------------------------------
 * Tab "Eigene Auswertung" (report builder)
 * ---------------------------------------------------------------- */

const opt = (value, label, sel) => html`<option value="${value}" ${sel ? 'selected' : ''}>${label}</option>`;

function formatCell(col, v, cur) {
  if (v === null || v === undefined || v === '') return '–';
  if (col.type === 'number') {
    if (col.key === 'unit_price') return unitPrice(v, cur);
    if (col.unit === 'money') return money(v, cur);
    if (col.unit === 'hours') return `${number(v, 2)} h`;
    return number(v, col.unit === 'count' || col.unit === 'minutes' ? 0 : 2);
  }
  if (col.type === 'date') return date(v);
  if (col.type === 'bool') return v === true || v === 'true' ? at('common.word.yes') : at('common.word.no');
  return String(v);
}

async function renderBuilder(body, ctx) {
  const cur = ctx.company.currency;
  const canWrite = typeof ctx.can === 'function' ? ctx.can('reports', 'write') : true;
  const meta = (await api.get('/reports/builder/meta')).data;
  let savedList = (await api.get('/reports/saved')).data;
  let loaded = null; // { id, name } of the saved report that is loaded
  const year = new Date().getFullYear();
  const newDef = (entity = 'invoices') => ({
    entity,
    filters: [],
    group_by: [],
    metrics: [{ fn: 'sum', field: meta.entities[entity].default_metric }],
    date_field: meta.entities[entity].default_date_field,
    from: `${year}-01-01`,
    to: '',
    exclude_drafts: true,
    limit: 1000,
  });
  let def = newDef();
  let last = null; // last result

  const ent = () => meta.entities[def.entity];
  const field = (k) => ent().fields.find((f) => f.key === k);
  const fieldOpts = (list, cur_) => list.map((f) => opt(f.key, f.label, f.key === cur_));
  const numCls = (c) => (c.type === 'number' ? 'num' : '');
  /** Body and total cells: on phones a first column with text is the title of the card; a number or date there keeps its label. */
  const cellCls = (c, i) => [numCls(c), i === 0 && c.type === 'text' ? 'stack-title' : ''].filter(Boolean).join(' ');

  /** Definition for the API (leave out empty values). */
  const payload = () => ({
    entity: def.entity,
    filters: def.filters.map((f) => ({ field: f.field, op: f.op, value: f.value })),
    group_by: def.group_by.map((g) => (g.period ? { field: g.field, period: g.period } : { field: g.field })),
    metrics: def.metrics.map((m) => (m.field ? { fn: m.fn, field: m.field } : { fn: 'count' })),
    date_field: def.date_field,
    from: def.from || null,
    to: def.to || null,
    exclude_drafts: def.exclude_drafts,
    limit: Number(def.limit) || 1000,
  });

  /** Take a definition from the server (normalised) into the form state. */
  const fromServer = (d) => ({
    entity: d.entity,
    filters: (d.filters || []).map((f) => ({ ...f })),
    group_by: (d.group_by || []).map((g) => ({ field: g.field, period: g.period || '' })),
    metrics: (d.metrics || []).map((m) => ({ fn: m.fn, field: m.field || '' })),
    date_field: d.date_field,
    from: d.from || '',
    to: d.to || '',
    exclude_drafts: d.exclude_drafts !== false,
    limit: d.limit || 1000,
  });

  const defaultValue = (f, op) => (op === 'is_null' ? true : op === 'between' ? ['', ''] : op === 'in' ? [] : f.type === 'bool' ? true : '');

  function filterRow(f, i) {
    const fd = field(f.field);
    const ops = fd.ops.map((o) => opt(o, meta.operators.find((x) => x.id === o).label, o === f.op));
    let val;
    const t = fd.type === 'date' ? 'date' : 'text';
    const attrs = (/** @type {any} */ v) => (fd.type === 'number' ? numeric(v?.unclear ? '' : v, { decimals: 6, text: v?.unclear }) : html`type="${t}" value="${v}"`);
    if (f.op === 'is_null' || (f.op !== 'between' && f.op !== 'in' && fd.type === 'bool')) {
      val = html`<select data-fv>${opt('true', at('common.word.yes'), f.value !== false)}${opt('false', at('common.word.no'), f.value === false)}</select>`;
    } else if (f.op === 'between') {
      val = html`<input ${attrs(f.value[0])} data-fv="0"> <input ${attrs(f.value[1])} data-fv="1">`;
    } else if (f.op === 'in') {
      val = html`<input type="text" data-fv value="${(f.value || []).join(', ')}" placeholder="${at('reports.builder.value_sep')}">`;
    } else if (fd.values) {
      val = html`<input type="text" data-fv list="dl-${i}" value="${f.value}"><datalist id="dl-${i}">${fd.values.map((v) => html`<option value="${v}">`)}</datalist>`;
    } else {
      val = html`<input ${attrs(f.value)} data-fv>`;
    }
    return html`<div class="btn-group mb-0" data-frow="${i}" style="align-items:center;margin-bottom:6px">
      <select data-ff>${fieldOpts(ent().fields, f.field)}</select>
      <select data-fo>${ops}</select>
      <span class="btn-group" style="align-items:center">${val}</span>
      <button type="button" class="btn sm ghost" data-frm="${i}" aria-label="${at('common.action.remove')}">&times;</button>
    </div>`;
  }

  function groupRow(g, i) {
    const fd = field(g.field);
    const periods = fd && fd.type === 'date' ? html`<select data-gp>${opt('', at('reports.builder.none'), !g.period)}${meta.periods.map((p) => opt(p.id, p.label, p.id === g.period))}</select>` : '';
    return html`<div class="btn-group" data-grow="${i}" style="align-items:center;margin-bottom:6px">
      <select data-gf>${fieldOpts(ent().fields.filter((f) => f.groupable), g.field)}</select>${periods}
      <button type="button" class="btn sm ghost" data-grm="${i}" aria-label="${at('common.action.remove')}">&times;</button>
    </div>`;
  }

  function metricRow(m, i) {
    const nums = ent().fields.filter((f) => f.type === 'number');
    const fields = m.fn === 'count' ? [{ key: '', label: at('reports.builder.all_rows') }, ...ent().fields] : nums;
    return html`<div class="btn-group" data-mrow="${i}" style="align-items:center;margin-bottom:6px">
      <select data-mfn>${meta.functions.map((f) => opt(f.id, f.label, f.id === m.fn))}</select>
      <select data-mf>${fields.map((f) => opt(f.key, f.label, f.key === m.field))}</select>
      <button type="button" class="btn sm ghost" data-mrm="${i}" aria-label="${at('common.action.remove')}">&times;</button>
    </div>`;
  }

  function draw() {
    const dateFields = ent().fields.filter((f) => f.type === 'date');
    const hints = [['invoices', 'invoice_items'].includes(def.entity) ? at('reports.builder.credit_hint') : '', !def.group_by.length && !def.metrics.length ? at('reports.builder.detail_hint') : ''].filter(Boolean).join(' ');
    body.innerHTML = html`
      <div class="card card-pad">
        <div class="section-title"><h2>${at('reports.builder.title')}</h2></div>
        <div class="form-row-3">
          <div class="field"><label>${at('reports.builder.source')}</label>
            <select id="rb-entity">${Object.entries(meta.entities).map(([k, e]) => opt(k, e.label, k === def.entity))}</select></div>
          <div class="field"><label>${at('reports.builder.saved')}</label>
            <div class="btn-group" style="align-items:center">
              <select id="rb-saved">${opt('', at('reports.builder.choose_saved'), !loaded)}${savedList.map((r) => opt(r.id, r.name, loaded && loaded.id === r.id))}</select>
              <button type="button" class="btn sm" id="rb-load">${at('reports.builder.load')}</button>
              ${canWrite ? html`<button type="button" class="btn sm danger" id="rb-del">${at('common.action.delete')}</button>` : ''}
            </div></div>
          <div class="field"><label>&nbsp;</label><span class="muted">${ent().notes}</span></div>
        </div>
        <div class="form-row-3">
          <div class="field"><label>${at('reports.builder.date_field')}</label><select id="rb-datefield">${fieldOpts(dateFields, def.date_field)}</select></div>
          <div class="field"><label>${at('reports.builder.period_from')}</label><input type="date" id="rb-from" value="${def.from}"></div>
          <div class="field"><label>${at('reports.builder.period_to')}</label><input type="date" id="rb-to" value="${def.to}"></div>
        </div>
        <div class="field"><label>${at('reports.builder.filters')}</label>
          <div id="rb-filters">${def.filters.map(filterRow)}</div>
          <button type="button" class="btn sm" id="rb-addf">${icon('plus')} ${at('reports.builder.add_filter')}</button></div>
        <div class="form-row">
          <div class="field"><label>${at('reports.builder.group_by')}</label>
            <div id="rb-groups">${def.group_by.map(groupRow)}</div>
            ${def.group_by.length < meta.limits.max_groups ? html`<button type="button" class="btn sm" id="rb-addg">${icon('plus')} ${at('reports.builder.add_group')}</button>` : ''}</div>
          <div class="field"><label>${at('reports.builder.metrics')}</label>
            <div id="rb-metrics">${def.metrics.map(metricRow)}</div>
            ${def.metrics.length < meta.limits.max_metrics ? html`<button type="button" class="btn sm" id="rb-addm">${icon('plus')} ${at('reports.builder.add_metric')}</button>` : ''}</div>
        </div>
        <div class="form-row">
          <div class="field"><label><input type="checkbox" id="rb-drafts" ${def.exclude_drafts ? 'checked' : ''}> ${at('reports.builder.exclude_drafts')}</label>
            <span class="muted">${hints}</span></div>
          <div class="field"><label>${at('reports.builder.limit')}</label><input type="number" id="rb-limit" min="1" max="${meta.limits.max_rows}" value="${def.limit}"></div>
        </div>
        <div class="btn-group">
          <button type="button" class="btn primary" id="rb-run">${at('reports.builder.run')}</button>
          <button type="button" class="btn" id="rb-csv">${at('reports.builder.csv')}</button>
          ${canWrite ? html`<button type="button" class="btn" id="rb-save">${loaded ? at('common.action.save') : at('reports.builder.save_as')}</button>${loaded ? html`<button type="button" class="btn" id="rb-saveas">${at('reports.builder.save_as')}</button>` : ''}` : ''}
        </div>
      </div>
      <div id="rb-result" class="mt-16"></div>`;
    wire();
    drawResult();
  }

  function drawResult() {
    const box = $('#rb-result', body);
    if (!last) {
      box.innerHTML = '';
      return;
    }
    const cols = last.columns;
    const rows = last.data;
    box.innerHTML = html`
      <div class="card card-pad">
        <div class="section-title"><h2>${at('reports.builder.rows', { n: last.total })}</h2>${last.truncated ? html`<span class="chip">${at('reports.builder.truncated')}</span>` : ''}</div>
        ${skippedNote(last.skipped)}
        <div class="table-wrap"><table class="${cols.length > 2 ? 'stack stack-full' : ''}">
          <thead><tr>${cols.map((c) => html`<th class="${numCls(c)}">${c.label}</th>`)}</tr></thead>
          <tbody>${rows.length ? rows.map((r) => html`<tr>${cols.map((c, i) => html`<td class="${cellCls(c, i)}">${formatCell(c, r[c.key], cur)}</td>`)}</tr>`) : html`<tr><td colspan="${cols.length}" class="muted">${at('reports.builder.empty')}</td></tr>`}</tbody>
          ${last.totals ? html`<tfoot><tr class="total-row">${cols.map((c, i) => html`<td class="${cellCls(c, i)}">${c.role === 'metric' ? formatCell(c, last.totals[c.key], cur) : i === 0 ? at('common.word.total') : ''}</td>`)}</tr></tfoot>` : ''}
        </table></div>
      </div>`;
  }

  async function run() {
    if (!checkNumbers(body)) return;
    const box = $('#rb-result', body);
    box.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    try {
      const res = await api.post(`/reports/builder/run?limit=${meta.limits.max_rows}`, { definition: payload() });
      last = res;
      def = fromServer(res.definition);
      drawResult();
    } catch (e) {
      box.innerHTML = html`<div class="card card-pad">${at('common.error.prefix', { message: e.message })}</div>`;
      toast(e.message, 'error');
    }
  }

  async function exportCsv() {
    if (!checkNumbers(body)) return;
    try {
      const res = await fetch('/api/reports/builder/run?format=csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ definition: payload() }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error((j && j.error) || at('common.error.http', { status: res.status }));
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = at('reports.builder.csv_name', { entity: def.entity });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function refreshSaved() {
    savedList = (await api.get('/reports/saved')).data;
  }

  async function saveNew() {
    if (!checkNumbers(body)) return;
    openModal({
      title: at('reports.builder.save_as'),
      bodyHtml: html`<div class="field"><label>${at('reports.builder.name')}</label><input id="rb-name" maxlength="100" value="${loaded ? loaded.name : ''}"></div>`,
      footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-ok>${at('common.action.save')}</button>`,
      onMount({ el, close }) {
        el.querySelector('[data-cancel]').onclick = close;
        el.querySelector('[data-ok]').onclick = async () => {
          try {
            const r = await api.post('/reports/saved', { name: el.querySelector('#rb-name').value, definition: payload() });
            loaded = { id: r.data.id, name: r.data.name };
            await refreshSaved();
            close();
            toast(at('reports.builder.saved_ok'), 'success');
            draw();
          } catch (e) {
            toast(e.message, 'error');
          }
        };
      },
    });
  }

  function wire() {
    const on = (sel, ev, fn) => {
      const el = $(sel, body);
      if (el) el.addEventListener(ev, fn);
    };
    on('#rb-entity', 'change', (e) => {
      def = newDef(e.target.value);
      loaded = null;
      last = null;
      draw();
    });
    on('#rb-datefield', 'change', (e) => (def.date_field = e.target.value));
    on('#rb-from', 'input', (e) => (def.from = e.target.value));
    on('#rb-to', 'input', (e) => (def.to = e.target.value));
    on('#rb-drafts', 'change', (e) => (def.exclude_drafts = e.target.checked));
    on('#rb-limit', 'input', (e) => (def.limit = e.target.value));
    on('#rb-addf', 'click', () => {
      const f = ent().fields[0];
      def.filters.push({ field: f.key, op: f.ops[0], value: defaultValue(f, f.ops[0]) });
      draw();
    });
    on('#rb-addg', 'click', () => {
      const f = ent().fields.find((x) => x.groupable && !def.group_by.some((g) => g.field === x.key && !g.period)) || ent().fields.find((x) => x.groupable);
      def.group_by.push({ field: f.key, period: f.type === 'date' ? 'month' : '' });
      draw();
    });
    on('#rb-addm', 'click', () => {
      def.metrics.push({ fn: 'count', field: '' });
      draw();
    });
    $$('[data-frow]', body).forEach((row) => {
      const i = Number(row.dataset.frow);
      const f = def.filters[i];
      row.querySelector('[data-ff]').onchange = (e) => {
        const fd = field(e.target.value);
        def.filters[i] = { field: fd.key, op: fd.ops[0], value: defaultValue(fd, fd.ops[0]) };
        draw();
      };
      row.querySelector('[data-fo]').onchange = (e) => {
        f.op = e.target.value;
        f.value = defaultValue(field(f.field), f.op);
        draw();
      };
      $$('[data-fv]', row).forEach((inp) => {
        inp.addEventListener('input', () => {
          const value = inp.dataset.number ? readField(inp).value ?? { unclear: inp.value } : inp.value;
          if (f.op === 'is_null' || field(f.field).type === 'bool') f.value = inp.value === 'true';
          else if (f.op === 'between') f.value[Number(inp.dataset.fv)] = value;
          else if (f.op === 'in') f.value = inp.value.split(',').map((x) => x.trim()).filter(Boolean);
          else f.value = value;
        });
      });
      row.querySelector('[data-frm]').onclick = () => {
        def.filters.splice(i, 1);
        draw();
      };
    });
    $$('[data-grow]', body).forEach((row) => {
      const i = Number(row.dataset.grow);
      row.querySelector('[data-gf]').onchange = (e) => {
        const fd = field(e.target.value);
        def.group_by[i] = { field: fd.key, period: fd.type === 'date' ? 'month' : '' };
        draw();
      };
      const gp = row.querySelector('[data-gp]');
      if (gp) gp.onchange = (e) => (def.group_by[i].period = e.target.value);
      row.querySelector('[data-grm]').onclick = () => {
        def.group_by.splice(i, 1);
        draw();
      };
    });
    $$('[data-mrow]', body).forEach((row) => {
      const i = Number(row.dataset.mrow);
      row.querySelector('[data-mfn]').onchange = (e) => {
        const m = def.metrics[i];
        m.fn = e.target.value;
        if (m.fn !== 'count') {
          const nums = ent().fields.filter((f) => f.type === 'number');
          if (!nums.some((f) => f.key === m.field)) m.field = nums.length ? nums[0].key : '';
        }
        draw();
      };
      row.querySelector('[data-mf]').onchange = (e) => (def.metrics[i].field = e.target.value);
      row.querySelector('[data-mrm]').onclick = () => {
        def.metrics.splice(i, 1);
        draw();
      };
    });
    on('#rb-run', 'click', run);
    on('#rb-csv', 'click', exportCsv);
    on('#rb-load', 'click', async () => {
      const id = Number($('#rb-saved', body).value);
      const r = savedList.find((x) => x.id === id);
      if (!r) return;
      loaded = { id: r.id, name: r.name };
      def = fromServer(r.definition);
      last = null;
      draw();
      await run();
    });
    on('#rb-del', 'click', async () => {
      const id = Number($('#rb-saved', body).value);
      const r = savedList.find((x) => x.id === id);
      if (!r || !(await confirmDialog(at('reports.builder.confirm_delete', { name: r.name })))) return;
      try {
        await api.del(`/reports/saved/${r.id}`);
        if (loaded && loaded.id === r.id) loaded = null;
        await refreshSaved();
        toast(at('reports.builder.deleted_ok'), 'success');
        draw();
      } catch (e) {
        toast(e.message, 'error');
      }
    });
    on('#rb-save', 'click', async () => {
      if (!loaded) return saveNew();
      if (!checkNumbers(body)) return;
      try {
        await api.put(`/reports/saved/${loaded.id}`, { definition: payload() });
        await refreshSaved();
        toast(at('reports.builder.saved_ok'), 'success');
      } catch (e) {
        toast(e.message, 'error');
      }
    });
    on('#rb-saveas', 'click', saveNew);
  }

  draw();
}
