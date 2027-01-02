import { api, downloadPdf } from '../api.js';
import { html, raw, money, unitPrice, number, date, dateRange, statusBadge, toast, quoteAcceptable, icon } from '../ui.js';
import { t, setLocale } from '../i18n.js';

/** Address lines, empty lines are dropped (`html` escapes the values). */
const lines = (parts) => parts.filter(Boolean).map((line, i) => html`${i ? raw('<br>') : ''}${line}`);

/** Small business (§ 19 UStG): no VAT on the document. */
export const withoutVat = (d) => d.tax_mode === 'small_business';

/** How the total of a document comes about, for the public link and the customer portal. */
export const totalRows = (d, cur) => html`
          <div class="row"><span>${t('subtotal')}</span><span>${money(d.subtotal, cur)}</span></div>
          ${d.discount_total > 0 ? html`<div class="row"><span>${t('discount')}</span><span>- ${money(d.discount_total, cur)}</span></div>` : ''}
          ${withoutVat(d) ? '' : html`<div class="row"><span>${t('tax')}</span><span>${money(d.tax_total, cur)}</span></div>`}
          <div class="row total"><span>${t('total')}</span><span>${money(d.total, cur)}</span></div>`;

export async function renderPublicDocument(container, kind, token) {
  container.innerHTML = `<div class="boot"><span class="spinner"></span></div>`;
  let payload;
  try {
    payload = (await api.get(`/public/${kind}/${token}`)).data;
  } catch (e) {
    container.innerHTML = html`<div class="auth-wrap"><div class="auth-card"><h2>${t('not_found')}</h2><p class="muted">${e.message}</p></div></div>`;
    return;
  }
  const { company, client, items } = payload;
  setLocale(company.locale);
  const d = kind === 'invoice' ? payload.invoice : payload.quote;
  const cur = d.currency || company.currency;
  const isQuote = kind === 'quote';
  // Small business (§ 19 UStG): one sum and the note, like the PDF
  const noVat = withoutVat(d);
  const docType = isQuote ? t('quote') : t('invoice');

  // Public view that can be reached anonymously: all values go through `html` (escaped automatically)
  const itemRows = items.map(
    (it, i) => html`<tr>
      <td>${i + 1}</td><td>${it.description}</td>
      <td class="num">${number(it.quantity, 2)}</td>
      <td class="num">${unitPrice(it.unit_price, cur)}</td>
      ${noVat ? '' : html`<td class="num">${it.tax_rate}%</td>`}
      <td class="num">${money(it.line_total, cur)}</td></tr>`
  );

  container.innerHTML = html`
    <div style="max-width:820px;margin:0 auto;padding:24px 16px">
      <div class="card card-pad">
        <div class="flex-between" style="align-items:flex-start;flex-wrap:wrap;gap:16px">
          <div>
            <h1 style="margin:0;font-size:20px">${company.name}</h1>
            <div class="muted">${lines([company.address1, [company.postal_code, company.city].filter(Boolean).join(' '), company.country])}</div>
            <div class="muted">${company.email}${company.vat_number ? html`<br>${t('vat_id')}: ${company.vat_number}` : ''}</div>
          </div>
          <div class="right">
            <h2 style="margin:0;color:var(--primary)">${docType} ${d.number}</h2>
            <div class="muted">${t('date')}: ${date(d[isQuote ? 'quote_date' : 'invoice_date'])}</div>
            ${!isQuote && d.service_from ? html`<div class="muted">${t(d.service_to !== d.service_from ? 'service_period' : 'service_date')}: ${dateRange(d.service_from, d.service_to)}</div>` : ''}
            ${isQuote ? html`<div class="muted">${t('valid_until')}: ${date(d.valid_until)}</div>` : html`<div class="muted">${t('due_date')}: ${date(d.due_date)}</div>`}
            <div style="margin-top:6px">${raw(statusBadge(d.status))}</div>
          </div>
        </div>

        <div class="grid cols-2 mt-24">
          <div>
            <div class="muted" style="font-size:11px;text-transform:uppercase;letter-spacing:.05em">${t('recipient')}</div>
            <strong>${client.name}</strong><br>
            <span class="muted">${lines([client.contact_name, client.address1, [client.postal_code, client.city].filter(Boolean).join(' '), client.country])}</span>
          </div>
        </div>

        <div class="table-wrap mt-24"><table>
          <thead><tr><th>#</th><th>${t('description')}</th><th class="num">${t('qty')}</th><th class="num">${t('price')}</th>${noVat ? '' : html`<th class="num">${t('vat')}</th>`}<th class="num">${t('amount')}</th></tr></thead>
          <tbody>${itemRows}</tbody>
        </table></div>

        <div class="totals-box">
          ${totalRows(d, cur)}
          ${!isQuote && d.amount_paid > 0 ? html`<div class="row"><span>${t('amount_paid')}</span><span>- ${money(d.amount_paid, cur)}</span></div>${d.cash_discount_taken > 0 ? html`<div class="row"><span>${t('cash_discount')}</span><span>- ${money(d.cash_discount_taken, cur)}</span></div>` : ''}<div class="row total"><span>${t('balance')}</span><span>${money(d.balance, cur)}</span></div>` : ''}
        </div>

        ${noVat ? html`<p class="mt-24 mb-0">${t('tax_small_business')}</p>` : ''}
        ${d.notes ? html`<div class="mt-24"><div class="muted" style="font-size:11px;text-transform:uppercase">${t('notes')}</div>${d.notes}</div>` : ''}
        ${d.terms ? html`<div class="mt-16"><div class="muted" style="font-size:11px;text-transform:uppercase">${t('terms')}</div>${d.terms}</div>` : ''}
        ${!isQuote && d.cash_discount ? html`<div class="mt-16"><div class="muted" style="font-size:11px;text-transform:uppercase">${t('cash_discount')}</div>${t('cash_discount_terms', { percent: d.cash_discount.percent, date: date(d.cash_discount.until), payable: money(d.cash_discount.payable, cur), total: money(d.total, cur) })}</div>` : ''}

        <div class="btn-group mt-24">
          ${d.is_legacy ? '' : html`<button class="btn primary" id="pub-pdf">${icon('download')} ${t('download_pdf')}</button>`}
          ${isQuote && quoteAcceptable(d) ? html`<button class="btn ok" id="pub-approve">${icon('check')} ${t('accept_quote')}</button>` : ''}
        </div>
        ${d.is_legacy ? html`<p class="muted mt-16">${t('legacy_original')}</p>` : ''}
        ${isQuote && d.status !== 'approved' && !quoteAcceptable(d) ? html`<p class="muted mt-16">${t('quote_not_acceptable')}</p>` : ''}
      </div>
      <p class="muted right" style="font-size:11px">${t('provided_by')} · ${company.website || ''}</p>
    </div>`;

  document.title = `${docType} ${d.number} · ${company.name}`;
  /** @type {HTMLElement} */ (document.querySelector('#app')).style.background = 'var(--bg)';

  const pdf = document.getElementById('pub-pdf');
  if (pdf) pdf.onclick = () =>
    downloadPdf(`/public/${kind}/${token}/pdf`, `${d.number}.pdf`).catch((e) => toast(e.message, 'error'));

  const approve = document.getElementById('pub-approve');
  if (approve) {
    approve.onclick = async () => {
      try {
        await api.post(`/public/quote/${token}/approve`);
        toast(t('accepted_thanks'), 'success');
        renderPublicDocument(container, kind, token);
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  }
}
