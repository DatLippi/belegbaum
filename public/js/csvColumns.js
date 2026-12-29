// Assigning the columns of a CSV file before the import (settings → import, bank matching): the server suggests a column per
// field, the user checks it with sample values. The assignment is remembered per company, kind and header row.
import { api } from './api.js';
import { html } from './ui.js';
import { at } from './i18n/admin.js';
import './i18n/locales/csv.js';

/** Fields whose name differs in one kind of import: kind → field → key of the label. */
const LABELS = { quotes: { due_date: 'valid_until' }, bank: { reference: 'purpose' } };
const fieldLabel = (kind, key) => at(`csv.field.${LABELS[kind]?.[key] || key}`);

/** @typedef {Record<string, number | null>} Mapping field → index of the column */

/**
 * Text of a CSV file. Many bank and office programs still write Windows-1252; read as UTF-8, umlauts would be lost.
 * @param {ArrayBuffer} buffer
 */
export function decodeCsv(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** @param {File} file */
export const readCsvFile = async (file) => decodeCsv(await file.arrayBuffer());

/**
 * Required fields that still have no column; one of several is enough, so they are listed together.
 * @param {{ key: string, required_any: string[] | null }[]} fields
 * @param {Mapping} mapping
 * @returns {string[][]}
 */
export function missingFields(fields, mapping) {
  const assigned = (key) => Number.isInteger(mapping[key]);
  const groups = new Map(fields.filter((f) => f.required_any).map((f) => [f.required_any.join(), f.required_any]));
  return [...groups.values()].filter((any) => !any.some(assigned));
}

const REMEMBERED = 12; // header rows per kind
const storageKey = (kind) => `bb-csv-columns:v1:${window.__belegbaum?.company?.id ?? 0}:${kind}`;

/**
 * Names and places of all columns. The line from the server is shortened, so it only helps to find the header row; the
 * assignment itself may only be reused if every column is where it was.
 */
export const layoutOf = (table) => JSON.stringify(table.columns.filter((c) => c.name).map((c) => [c.index, c.name]));

/** @typedef {{ line: string, layout: string, mapping: Mapping }} Remembered */

/** Remembered assignments of a kind, newest first. @returns {Remembered[]} */
function remembered(kind) {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey(kind)) || '[]');
    return Array.isArray(list) ? list.filter((e) => e && typeof e.line === 'string' && typeof e.layout === 'string' && e.mapping && typeof e.mapping === 'object') : [];
  } catch (_) {
    return [];
  }
}

function remember(kind, table, mapping) {
  const entry = { line: table.lines[table.header_row], layout: layoutOf(table), mapping };
  try {
    localStorage.setItem(storageKey(kind), JSON.stringify([entry, ...remembered(kind).filter((e) => e.layout !== entry.layout)].slice(0, REMEMBERED)));
  } catch (_) {
    // blocked or full: the suggestion works without it
  }
}

/** A remembered assignment only as far as the fields and columns still exist. */
export function usableMapping(mapping, table) {
  const columns = new Set(table.columns.map((c) => c.index));
  return Object.fromEntries(table.fields.filter((f) => columns.has(mapping[f.key])).map((f) => [f.key, mapping[f.key]]));
}

/**
 * Assignment below a text field with CSV content.
 * @param {{ host: HTMLElement, kind: string, url: string }} o `url`: endpoint that describes the columns
 */
export function columnAssignment({ host, kind, url }) {
  /** @type {any} */
  let table = null;
  /** @type {Mapping} */
  let mapping = {};
  let loadedCsv = '';
  let recalled = false;
  /** Running request; the same one is not started twice, and the import waits for it. @type {any} */
  let pending = null;

  const columnName = (c) => c.name || at('csv.unnamed', { n: c.index + 1 });
  const sampleText = (index) => {
    const column = table.columns.find((c) => c.index === index);
    if (!column) return '';
    return column.samples.length ? at('csv.sample', { value: column.samples.join(' · ') }) : at('csv.no_sample');
  };

  /** Notes, sample values and marks that change with every choice; the lists themselves stay, so the focus does too. */
  function update() {
    const missing = missingFields(table.fields, mapping);
    const note = host.querySelector('[data-missing]');
    note.textContent = missing.length
      ? at('csv.missing', { fields: missing.map((any) => any.map((key) => fieldLabel(kind, key)).join(` ${at('csv.or')} `)).join(', ') })
      : '';
    for (const select of /** @type {NodeListOf<HTMLSelectElement>} */ (host.querySelectorAll('[data-field]'))) {
      const key = select.dataset.field;
      const invalid = missing.some((any) => any.includes(key));
      if (invalid) select.setAttribute('aria-invalid', 'true');
      else select.removeAttribute('aria-invalid');
      host.querySelector(`[data-sample="${key}"]`).textContent = sampleText(mapping[key]);
    }
    const used = new Set(Object.values(mapping));
    const ignored = table.columns.filter((c) => !used.has(c.index)).map(columnName);
    host.querySelector('[data-ignored]').textContent = ignored.length ? at('csv.ignored', { columns: ignored.join(', ') }) : '';
  }

  function draw() {
    const id = `csv-${kind}`;
    host.innerHTML = String(html`
      <section class="csv-columns" aria-labelledby="${id}-title">
        <div class="csv-columns-head">
          <h3 id="${id}-title">${at('csv.title')}</h3>
          <span class="muted">${at('csv.rows', { n: table.row_count })}</span>
        </div>
        <div class="field">
          <label for="${id}-header">${at('csv.header_row')}</label>
          <select id="${id}-header" data-header>${table.lines.map((line, i) => html`<option value="${i}" ${i === table.header_row ? 'selected' : ''}>${line}</option>`)}</select>
        </div>
        ${recalled ? html`<p class="muted">${at('csv.remembered')}</p>` : ''}
        <p class="csv-missing" data-missing role="status"></p>
        <div class="csv-map">${table.fields.map((f) => html`
          <div class="csv-map-row">
            <label for="${id}-${f.key}">${fieldLabel(kind, f.key)}${f.required_any
              ? html` <span class="csv-required">${at(f.required_any.length > 1 ? 'csv.required_any' : 'csv.required')}</span>`
              : ''}</label>
            <select id="${id}-${f.key}" data-field="${f.key}" aria-describedby="${id}-${f.key}-sample">
              <option value="">${at('csv.unassigned')}</option>
              ${table.columns.map((c) => html`<option value="${c.index}" ${mapping[f.key] === c.index ? 'selected' : ''}>${columnName(c)}</option>`)}
            </select>
            <span class="muted csv-sample" id="${id}-${f.key}-sample" data-sample="${f.key}"></span>
          </div>`)}</div>
        <p class="muted" data-ignored></p>
      </section>`);
    /** @type {HTMLSelectElement} */ (host.querySelector('[data-header]')).onchange = async (e) => {
      await load(loadedCsv, Number(/** @type {HTMLSelectElement} */ (e.target).value));
      /** @type {HTMLElement | null} */ (host.querySelector('[data-header]'))?.focus();
    };
    for (const select of /** @type {NodeListOf<HTMLSelectElement>} */ (host.querySelectorAll('[data-field]'))) {
      select.onchange = () => {
        mapping[select.dataset.field] = select.value === '' ? null : Number(select.value);
        update();
      };
    }
    update();
  }

  const describe = async (csv, headerRow) => (await api.post(url, { csv, ...(headerRow === undefined ? {} : { header_row: headerRow }) })).data;

  /**
   * Read the columns of `csv`; empty content removes the assignment.
   * @param {string} csv
   * @param {number} [headerRow] chosen by the user
   * @returns {Promise<void>}
   */
  function load(csv, headerRow) {
    if (pending && pending.csv === csv && pending.headerRow === headerRow) return pending.promise;
    const own = { csv, headerRow, promise: Promise.resolve() };
    pending = own;
    own.promise = read(csv, headerRow, () => pending === own).finally(() => {
      if (pending === own) pending = null;
    });
    return own.promise;
  }

  /** @param {string} csv @param {number | undefined} headerRow @param {() => boolean} current no newer request yet */
  async function read(csv, headerRow, current) {
    if (!csv.trim()) {
      table = null;
      loadedCsv = '';
      host.replaceChildren();
      return;
    }
    let next;
    let known;
    try {
      next = await describe(csv, headerRow);
      const memory = remembered(kind);
      const recall = (t) => memory.find((e) => e.layout === layoutOf(t));
      known = recall(next);
      if (!known && headerRow === undefined) {
        // The user once chose another header row for such a file: take that one again
        const row = next.lines.findIndex((line, i) => i !== next.header_row && memory.some((e) => e.line === line));
        const other = row >= 0 ? await describe(csv, row) : null;
        known = other && recall(other);
        if (known) next = other;
      }
    } catch (e) {
      if (!current()) return;
      table = null;
      loadedCsv = '';
      host.innerHTML = String(html`<p class="csv-missing" role="alert">${e.message}</p>`);
      return;
    }
    if (!current()) return; // the content has changed in the meantime
    table = next;
    loadedCsv = csv;
    recalled = !!known;
    mapping = known ? usableMapping(known.mapping, table) : { ...table.mapping };
    draw();
  }

  return {
    load,
    /** Are the columns of exactly this content shown? */
    shows: (csv) => !!table && csv === loadedCsv,
    /** Input for the import; null while a required column is missing (the note above the list names it). */
    async input(csv) {
      while (pending) await pending.promise;
      if (csv !== loadedCsv) await load(csv);
      if (!table || csv !== loadedCsv) return null;
      if (missingFields(table.fields, mapping).length) {
        /** @type {HTMLElement | null} */ (host.querySelector('[aria-invalid="true"]'))?.focus();
        return null;
      }
      return { csv, mapping, header_row: table.header_row };
    },
    /** After a successful import: suggest the same assignment for the next file with this header row. */
    remember() {
      if (table) remember(kind, table, mapping);
    },
  };
}

/**
 * Result of a dry run or import: counts, errors and notes per row.
 * @param {any} res response of the import
 * @param {string} label what was imported
 * @param {string} [totals] sums, e.g. of a bank statement
 * @param {string} [rowLabel] what a number in the list counts: rows of a CSV file, bookings of a CAMT file
 */
export function importResultHtml(res, label, totals = '', rowLabel = at('csv.result.row_label')) {
  const rows = (list) => list.map((e) => html`<tr><td style="width:90px">${rowLabel} ${e.row}</td><td>${e.message}</td></tr>`);
  const line = { created: res.created, label, skipped: res.skipped, errors: res.errors.length };
  return html`
    <div class="${res.errors.length ? 'muted' : ''}" style="margin-top:8px">
      <strong>${res.dry_run ? at('csv.result.dry') : at('csv.result.done')}</strong>
      ${res.dry_run ? at('csv.result.line_dry', line) : at('csv.result.line_done', line)}
      ${totals ? html`<br>${totals}` : ''}
      ${res.dry_run ? html`<br><em>${at('csv.result.nothing_saved')}</em>` : ''}
    </div>
    ${res.errors.length ? html`<table class="table" style="margin-top:6px"><thead><tr><th colspan="2">${at('csv.result.th_errors')}</th></tr></thead><tbody>${rows(res.errors)}</tbody></table>` : ''}
    ${res.warnings && res.warnings.length ? html`<table class="table" style="margin-top:6px"><thead><tr><th colspan="2">${at('csv.result.th_notes')}</th></tr></thead><tbody>${rows(res.warnings)}</tbody></table>` : ''}`;
}
