import { api, downloadPdf } from '../api.js';
import { $, $$, date, toast, openModal, html, STATUS_LABEL } from '../ui.js';
import { at, getAdminLocale } from '../i18n/admin.js';
import '../i18n/locales/archive.js';

const short = (h) => (h ? String(h).slice(0, 16) + '…' : '–');
const ENTITY_LABEL = { invoice: 'archive.entity.invoice', quote: 'archive.entity.quote', expense: 'archive.entity.expense', order_confirmation: 'archive.entity.order_confirmation', delivery_note: 'archive.entity.delivery_note' };
const entityLabel = (entity) => (ENTITY_LABEL[entity] ? at(ENTITY_LABEL[entity]) : entity);
// Incoming invoices are stored in the original (XML or PDF), invoices/quotes as a generated PDF
const fileLabel = (entity) => (entity === 'expense' ? at('archive.file.original') : 'PDF');
/** Label of the document status at the time of archiving (unknown values stay unchanged). */
const statusLabel = (s) => STATUS_LABEL[s] || s;
/** Time stamp in the notation of the interface language. */
const dateTime = (v) => new Date(v).toLocaleString(getAdminLocale() === 'en' ? 'en-GB' : 'de-DE');
const downloadArchived = (key) =>
  downloadPdf(`/audit/archive/${key}/pdf`, (blob) => `${at('archive.file.download_name', { key: key.replace(/\//g, '-') })}.${/xml|jpeg|png|webp/.exec(blob.type)?.[0] || 'pdf'}`).catch((e) => toast(e.message, 'error'));

export async function renderArchive(container, ctx) {
  container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;

  let deep = false;

  const draw = async () => {
    const [stats, verify, docs, chain] = await Promise.all([
      api.get('/audit/stats').then((r) => r.data),
      api.get(`/audit/verify${deep ? '?deep=1' : ''}`).then((r) => r.data),
      api.get('/audit/archive').then((r) => r.data),
      api.get('/audit?limit=100').then((r) => r.data),
    ]);

    const ok = verify.ok;
    container.innerHTML = html`
      <div class="card card-pad status-card ${ok ? '' : 'bad'}">
        <div class="flex-between" style="flex-wrap:wrap;gap:12px">
          <div>
            <div class="section-title" style="margin:0"><h2>${at(ok ? 'archive.status.ok' : 'archive.status.tampered')}</h2></div>
            <p class="muted" style="margin:6px 0 0">
              ${at('archive.status.chain')} ${verify.chain.ok ? html`<span class="badge paid">${at('archive.status.badge_ok', { count: verify.chain.count })}</span>` : html`<span class="badge overdue">${at('archive.status.chain_broken', { seq: verify.chain.broken_at, reason: verify.chain.reason })}</span>`}
              &nbsp;·&nbsp; ${at('archive.status.archive')} ${verify.archive.ok ? html`<span class="badge paid">${at('archive.status.badge_ok', { count: verify.archive.count })}</span>` : html`<span class="badge overdue">${at('archive.status.archive_broken', { at: JSON.stringify(verify.archive.broken_at), reason: verify.archive.reason })}</span>`}
              &nbsp;·&nbsp; ${at('archive.status.checked', { time: dateTime(verify.checked_at) })}
            </p>
            ${verify.chain.completeness && verify.chain.completeness.ok === false ? html`<p class="text-warning" style="margin:6px 0 0">${at('archive.status.completeness', { activity: verify.chain.completeness.activity, chained: verify.chain.completeness.chained })}</p>` : ''}
          </div>
          <div class="btn-group">
            <button class="btn" id="go-verify">${at('archive.action.verify')}</button>
            <label class="inline" style="font-size:13px"><input type="checkbox" id="go-deep" ${deep ? 'checked' : ''} style="width:auto"> ${at('archive.action.deep')}</label>
            <button class="btn primary" id="go-export">${at('archive.action.export')}</button>
            <button class="btn" id="go-doc">${at('archive.action.doc')}</button>
          </div>
        </div>
      </div>

      <div class="grid cols-3 mt-16">
        <div class="card kpi"><div class="label">${at('archive.kpi.chain')}</div><div class="value">${stats.chain_count}</div></div>
        <div class="card kpi"><div class="label">${at('archive.kpi.archive')}</div><div class="value">${stats.archive_count}</div></div>
        <div class="card kpi"><div class="label">${at('archive.kpi.activity')}</div><div class="value">${stats.activity_count}</div></div>
      </div>

      <div class="card card-pad mt-16">
        <div class="section-title"><h2>${at('archive.last.title')}</h2></div>
        <code style="word-break:break-all">${(stats.last_chain && stats.last_chain.hash) || '–'}</code>
        <p class="muted" style="margin:8px 0 0">${stats.last_chain ? at('archive.last.detail', { seq: stats.last_chain.seq, time: dateTime(stats.last_chain.occurred_at) }) : at('archive.no_entries')}</p>
      </div>

      <div class="card mt-16">
        <div class="section-title" style="padding:16px 16px 0"><h2>${at('archive.docs.title')}</h2></div>
        <div class="table-wrap"><table class="stack">
          <thead><tr><th>${at('archive.docs.col.type')}</th><th>${at('archive.docs.col.document')}</th><th>${at('archive.docs.col.version')}</th><th>${at('common.field.status')}</th><th>${at('common.field.date')}</th><th>${at('archive.docs.col.hash')}</th><th></th></tr></thead>
          <tbody>${docs.length ? docs.map((d) => html`<tr>
            <td>${entityLabel(d.entity)}</td>
            <td><strong>${d.number}</strong> <span class="muted">#${d.entity_id}</span></td>
            <td>v${d.version}</td>
            <td>${statusLabel(d.status)}</td>
            <td>${d.document_date ? date(d.document_date) : '–'}</td>
            <td><code title="${d.content_hash}">${short(d.content_hash)}</code></td>
            <td class="right">
              <button class="btn ghost sm" data-versions="${d.entity}/${d.entity_id}">${at('archive.docs.versions')}</button>
              ${d.pdf_hash ? html`<button class="btn ghost sm" data-pdf="${d.entity}/${d.entity_id}/${d.version}">${fileLabel(d.entity)}</button>` : ''}
            </td>
          </tr>`) : html`<tr><td colspan="7" class="muted">${at('archive.docs.empty')}</td></tr>`}</tbody>
        </table></div>
      </div>

      <div class="card mt-16">
        <div class="section-title" style="padding:16px 16px 0"><h2>${at('archive.chain.title')}</h2></div>
        <div class="table-wrap"><table class="stack">
          <thead><tr><th>#</th><th>${at('archive.chain.col.time')}</th><th>${at('archive.chain.col.event')}</th><th>${at('archive.chain.col.object')}</th><th>${at('common.field.description')}</th><th>Hash</th></tr></thead>
          <tbody>${chain.length ? chain.map((c) => html`<tr>
            <td>${c.seq}</td>
            <td class="muted">${dateTime(c.occurred_at)}</td>
            <td class="stack-title"><code>${c.event_type}</code></td>
            <td>${c.entity}${c.entity_id ? ' #' + c.entity_id : ''}</td>
            <td>${c.message}</td>
            <td><code title="${c.hash}">${short(c.hash)}</code></td>
          </tr>`) : html`<tr><td colspan="6" class="muted">${at('archive.no_entries')}</td></tr>`}</tbody>
        </table></div>
        <p class="muted" style="margin:8px 16px 16px">${at('archive.chain.hint')}</p>
      </div>`;

    $('#go-verify', container).onclick = () => { deep = $('#go-deep', container).checked; draw(); };
    $('#go-deep', container).onchange = () => { deep = $('#go-deep', container).checked; draw(); };
    $('#go-export', container).onclick = () => { location.href = '/api/audit/export'; };
    $('#go-doc', container).onclick = () => { location.href = '/api/audit/verfahrensdokumentation'; };
    $$('[data-pdf]', container).forEach((b) => {
      b.onclick = () => downloadArchived(b.dataset.pdf);
    });
    $$('[data-versions]', container).forEach((b) => {
      b.onclick = () => showVersions(b.dataset.versions);
    });
  };

  const showVersions = async (key) => {
    const [entity, id] = key.split('/');
    const versions = (await api.get(`/audit/archive/${entity}/${id}`)).data;
    const rows = versions
      .map(
        (v) => html`<tr>
        <td>v${v.version}</td><td>${statusLabel(v.status)}</td><td>${v.document_date ? date(v.document_date) : '–'}</td>
        <td class="muted">${dateTime(v.occurred_at)}</td>
        <td><code title="${v.content_hash}">${short(v.content_hash)}</code></td>
        <td class="right">
          <button class="btn ghost sm" data-view="${entity}/${id}/${v.version}">${at('archive.versions.content')}</button>
          ${v.pdf_hash ? html`<button class="btn ghost sm" data-dl="${entity}/${id}/${v.version}">${fileLabel(entity)}</button>` : ''}
        </td></tr>`
      );
    openModal({
      title: at('archive.versions.title', { number: versions[0].number }),
      wide: true,
      bodyHtml: html`<div class="table-wrap"><table><thead><tr><th>${at('archive.docs.col.version')}</th><th>${at('common.field.status')}</th><th>${at('common.field.date')}</th><th>${at('archive.versions.col.archived')}</th><th>${at('archive.docs.col.hash')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`,
      footerHtml: html`<button class="btn" data-close>${at('common.action.close')}</button>`,
      onMount({ el, close }) {
        el.querySelector('[data-close]').onclick = close;
        el.querySelectorAll('[data-dl]').forEach((btn) => {
          btn.onclick = () => downloadArchived(btn.dataset.dl);
        });
        el.querySelectorAll('[data-view]').forEach((btn) => {
          btn.onclick = async () => {
            const v = (await api.get(`/audit/archive/${btn.dataset.view}`)).data;
            openModal({
              title: at('archive.content.title', { version: v.version, number: v.number }),
              wide: true,
              bodyHtml: html`<p class="muted">${at('archive.content.hint')}</p><pre style="max-height:60vh;overflow:auto">${JSON.stringify(v.content, null, 2)}</pre>`,
              footerHtml: html`<button class="btn" data-close>${at('common.action.close')}</button>`,
              onMount({ el, close }) { el.querySelector('[data-close]').onclick = close; },
            });
          };
        });
      },
    });
  };

  await draw();
}
