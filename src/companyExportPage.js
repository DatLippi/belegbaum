'use strict';

/**
 * Overview page of the company export: one HTML file that lists every document with links to its files. It is opened from the disk, where no
 * server protects the reader, and shows text by clients and strangers. So: every value goes through `esc()`, no scripts, and a policy in the
 * page that forbids them and every connection to the outside.
 */

const { TEXTS } = require('./locales/companyExport');
const { businessToday } = require('./utils');
const { version: appVersion } = require('../package.json');

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? ''));

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #f1f4f9; color: #0f1728; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-variant-numeric: tabular-nums; }
header { background: #0f1728; color: #fff; padding: 28px; }
header h1 { margin: 0; font-size: 26px; line-height: 1.2; letter-spacing: -.02em; overflow-wrap: anywhere; }
header p { margin: 6px 0 0; color: #cdd5e5; }
main { max-width: 1200px; margin: 0 auto; padding: 24px 28px 48px; }
p { max-width: 75ch; margin: 0 0 8px; overflow-wrap: anywhere; }
a { color: #24407f; }
:focus-visible { outline: 2px solid #24407f; outline-offset: 2px; }
nav ul { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0 0; padding: 0; list-style: none; }
nav a { display: block; padding: 7px 14px; background: #fff; border: 1px solid #d5dbe6; border-radius: 9px; font-weight: 600; text-decoration: none; }
nav a:hover { background: #f6f8fb; }
nav span { color: #56627a; font-weight: 400; }
section { margin-top: 32px; }
h2 { margin: 0 0 12px; font-size: 18px; letter-spacing: -.01em; }
.scroll { overflow-x: auto; background: #fff; border: 1px solid #d5dbe6; border-radius: 12px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { padding: 9px 14px; text-align: left; vertical-align: top; border-bottom: 1px solid #e4e8f0; }
thead th { color: #56627a; font-size: 12px; border-bottom-color: #0f1728; white-space: nowrap; }
tbody tr:last-child > * { border-bottom: 0; }
.year th { background: #f6f8fb; font-size: 14px; }
.num { text-align: right; white-space: nowrap; }
.day { white-space: nowrap; }
.name { min-width: 150px; overflow-wrap: anywhere; }
.files { min-width: 240px; overflow-wrap: anywhere; }
.files div + div { margin-top: 4px; }
.muted { color: #56627a; }
.bad { color: #b3261e; }
code { font: 12px/1.5 ui-monospace, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
dl { margin: 0; padding: 16px 20px; background: #fff; border: 1px solid #d5dbe6; border-radius: 12px; }
dt { font-weight: 600; overflow-wrap: anywhere; }
dd { max-width: 75ch; margin: 2px 0 14px; overflow-wrap: anywhere; }
dl dd:last-child { margin-bottom: 0; }
@media (max-width: 700px) {
  header, main { padding-inline: 16px; }
  thead { display: none; }
  tbody tr { display: block; padding: 10px 0; border-bottom: 1px solid #e4e8f0; }
  tbody tr:last-child { border-bottom: 0; }
  tbody tr.year { padding: 0; }
  th, td { display: block; padding: 2px 14px; border-bottom: 0; }
  .year th { padding-block: 9px; }
  .num { text-align: left; }
}
@media print { header { background: none; color: #0f1728; padding-inline: 0; } header p { color: #56627a; } nav { display: none; } .scroll { overflow: visible; } }
`;

/** @typedef {{ file: string, link: boolean, missing: boolean, version?: number, upload?: boolean, removed?: boolean }} ExportFile */

/**
 * The page in pieces.
 * @param {{ company: any, docs: any, files: Map<string, ExportFile[]>, einvoices: Map<number, string>, embedded: Map<number, number>, versions: any[],
 *   drafts: any[], uploads: any[], chain: any, missing: number, locale: string, now: Date }} data
 */
function* overviewPage({ company, docs, files, einvoices, embedded, versions, drafts, uploads, chain, missing, locale, now }) {
  const lang = locale === 'en' ? 'en' : 'de';
  const tx = TEXTS[lang];
  const date = (v) => {
    // Only digits: the result goes into the page as it is
    const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')) || [];
    if (!d) return '';
    return lang === 'en' ? `${d}/${m}/${y}` : `${d}.${m}.${y}`;
  };
  const number = new Intl.NumberFormat(lang === 'en' ? 'en-GB' : 'de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = (row) => `${number.format(Number(row.total) || 0)} ${row.currency || company.currency || ''}`;
  const status = (s) => tx.statuses[s] || s || '';
  const href = (file) => file.split('/').map(encodeURIComponent).join('/');

  /** @param {ExportFile} f @param {string} [label] */
  const fileHtml = (f, label) => {
    if (f.missing) return `<span class="bad">${esc(f.file)} (${esc(tx.missing)})</span>`;
    return f.link ? `<a href="${esc(href(f.file))}">${esc(label || f.file.split('/').pop())}</a>` : `<code>${esc(f.file)}</code>`;
  };
  /** Newest version by its name, earlier ones behind it, then e-invoice and uploads. */
  const filesHtml = (key, extra = '') => {
    const all = files.get(key) || [];
    const archived = all.filter((f) => !f.upload);
    const lines = [];
    if (key.startsWith('expense:')) {
      // Taken off the expense, but the archive keeps it: must not look like a valid receipt
      lines.push(...archived.filter((f) => !f.removed).map((f) => fileHtml(f)));
      lines.push(...archived.filter((f) => f.removed).map((f) => `<span class="muted">${esc(tx.removed)}</span> ${fileHtml(f)}`));
    }
    else if (archived.length) {
      const [newest, ...older] = archived;
      lines.push(fileHtml(newest));
      if (older.length) lines.push(`<span class="muted">${esc(tx.older)}</span> ${older.map((f) => fileHtml(f, fill(tx.version, { n: f.version }))).join(', ')}`);
    }
    if (extra) lines.push(extra);
    lines.push(...all.filter((f) => f.upload).map((f) => `<span class="muted">${esc(tx.attachment)}</span> ${fileHtml(f)}`));
    return lines.length ? lines.map((l) => `<div>${l}</div>`).join('') : `<span class="muted">${esc(tx.no_file)}</span>`;
  };
  const einvoiceHtml = (id) => {
    if (embedded.has(id)) return `<span class="muted">${esc(tx.embedded)}</span>`;
    const file = einvoices.get(id);
    // Made by Belegbaum with every value escaped, but still XML: shown as a path like the others
    return file ? `<span class="muted">${esc(tx.xrechnung)}</span> <code>${esc(file)}</code>` : '';
  };

  const invoiceKind = (i) => (i.invoice_type && i.invoice_type !== 'invoice' ? `${tx.kinds[i.invoice_type] || i.invoice_type}, ` : '');
  const current = new Set([
    ...docs.invoices.map((d) => `invoice:${d.id}`), ...docs.expenses.map((d) => `expense:${d.id}`),
    ...docs.quotes.map((d) => `quote:${d.id}`), ...docs.orders.map((d) => `${d.kind}:${d.id}`),
  ]);
  /** Last archived version of every document that is no longer among the records. */
  const gone = new Map();
  for (const v of versions) if (!current.has(`${v.entity}:${v.entity_id}`)) gone.set(`${v.entity}:${v.entity_id}`, v);

  const td = (html, cls = '') => `<td${cls ? ` class="${cls}"` : ''}>${html}</td>`;
  /** @type {{ id: string, title: string, head: [string, string?][], rows: any[], byYear?: boolean, row: (r: any) => string }[]} */
  const sections = [
    {
      id: 'invoices', title: tx.invoices, rows: docs.invoices, byYear: true,
      head: [[tx.number], [tx.date], [tx.client], [tx.status], [tx.total, 'num'], [tx.files]],
      row: (i) => td(`<strong>${esc(i.number)}</strong>`) + td(date(i.date), 'day') + td(esc(i.name), 'name')
        + td(esc(invoiceKind(i) + status(i.status)) + (i.is_legacy ? `<br><span class="muted">${esc(tx.legacy)}</span>` : '')) + td(esc(money(i)), 'num')
        + td(filesHtml(`invoice:${i.id}`, einvoiceHtml(i.id)), 'files'),
    },
    {
      id: 'expenses', title: tx.expenses, rows: docs.expenses, byYear: true,
      head: [[tx.date], [tx.vendor], [tx.number], [tx.category], [tx.total, 'num'], [tx.files]],
      row: (e) => td(date(e.date), 'day') + td(esc(e.name), 'name') + td(esc(e.number)) + td(esc(e.category)) + td(esc(money(e)), 'num') + td(filesHtml(`expense:${e.id}`), 'files'),
    },
    {
      id: 'drafts', title: tx.drafts, rows: drafts,
      head: [[tx.date], [tx.sender], [tx.subject], [tx.file]],
      row: (d) => td(date(d.received_at), 'day') + td(esc([d.sender_name, d.sender_address].filter(Boolean).join(', ')), 'name') + td(esc(d.subject), 'name') + td(fileHtml(d), 'files'),
    },
    {
      id: 'quotes', title: tx.quotes, rows: docs.quotes, byYear: true,
      head: [[tx.number], [tx.date], [tx.client], [tx.status], [tx.total, 'num'], [tx.files]],
      row: (q) => td(`<strong>${esc(q.number)}</strong>`) + td(date(q.date), 'day') + td(esc(q.name), 'name') + td(esc(status(q.status))) + td(esc(money(q)), 'num') + td(filesHtml(`quote:${q.id}`), 'files'),
    },
    {
      id: 'orders', title: tx.orders, rows: docs.orders, byYear: true,
      head: [[tx.number], [tx.date], [tx.client], [tx.type], [tx.files]],
      row: (o) => td(`<strong>${esc(o.number)}</strong>`) + td(date(o.date), 'day') + td(esc(o.name), 'name') + td(esc(`${tx.kinds[o.kind] || o.kind}, ${status(o.status)}`)) + td(filesHtml(`${o.kind}:${o.id}`), 'files'),
    },
    {
      id: 'deleted', title: tx.deleted, rows: [...gone.values()].reverse(),
      head: [[tx.number], [tx.date], [tx.type], [tx.files]],
      row: (v) => td(`<strong>${esc(v.number || `#${v.entity_id}`)}</strong>`) + td(date(v.document_date), 'day') + td(esc(tx.kinds[v.entity] || v.entity)) + td(filesHtml(`${v.entity}:${v.entity_id}`), 'files'),
    },
    {
      id: 'uploads', title: tx.uploads, rows: uploads.filter((a) => !current.has(a.key) && !gone.has(a.key)),
      head: [[tx.date], [tx.file]],
      row: (a) => td(date(a.created_at), 'day') + td(fileHtml(a), 'files'),
    },
  ];
  // Invoices and expenses always have their place; the rest only when there is something
  const shown = sections.filter((s) => s.rows.length || ['invoices', 'expenses'].includes(s.id));

  yield `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(company.name)} – ${esc(tx.title)}</title>
<style>${CSS}</style>
</head>
<body>
<header><h1>${esc(company.name)}</h1><p>${esc(tx.title)}. ${esc(fill(tx.made, { date: date(businessToday(now)), version: appVersion }))}</p></header>
<main>
<p>${esc(tx.intro)}</p>
<p>${esc(tx.search)}</p>
<p>${esc(tx.plain_note)}</p>
${missing ? `<p class="bad">${esc(fill(tx.missing_note, { n: missing }))}</p>` : ''}
<nav><ul>${shown.map((s) => `<li><a href="#${s.id}">${esc(s.title)} <span>${s.rows.length}</span></a></li>`).join('')}<li><a href="#contents">${esc(tx.contents)}</a></li></ul></nav>
`;
  for (const s of shown) {
    yield `<section id="${s.id}"><h2>${esc(s.title)}</h2>`;
    if (!s.rows.length) {
      yield `<p class="muted">${esc(tx.none)}</p></section>\n`;
      continue;
    }
    yield `<div class="scroll"><table><thead><tr>${s.head.map(([label, cls]) => `<th scope="col"${cls ? ` class="${cls}"` : ''}>${esc(label)}</th>`).join('')}</tr></thead><tbody>\n`;
    let year = null;
    let part = '';
    for (const r of s.rows) {
      const y = String(r.date || '').slice(0, 4) || tx.no_date;
      if (s.byYear && y !== year) {
        year = y;
        part += `<tr class="year"><th colspan="${s.head.length}" scope="colgroup">${esc(y)}</th></tr>\n`;
      }
      part += `<tr>${s.row(r)}</tr>\n`;
      if (part.length < 65536) continue;
      yield part;
      part = '';
    }
    yield `${part}</tbody></table></div></section>\n`;
  }
  yield `<section id="contents"><h2>${esc(tx.contents)}</h2><dl>${Object.entries(tx.folder).map(([name, text]) => `<dt><code>${esc(name)}</code></dt><dd>${esc(text)}</dd>`).join('')}</dl>
<p style="margin-top:16px">${esc(tx.left_out)}</p>
${chain ? `<p>${esc(fill(tx.chain, { seq: chain.seq, date: date(chain.occurred_at) }))} <code>${esc(chain.hash)}</code></p>` : ''}
</section>
</main>
</body>
</html>
`;
}

module.exports = { overviewPage, esc };
