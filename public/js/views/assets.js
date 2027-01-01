import { api, downloadFile } from '../api.js';
import { $, $$, money, date, number, toast, openModal, confirmDialog, formToObject, emptyState, debounce, html, todayIso, icon } from '../ui.js';
import { checkForm, numberOf, numeric, setNumber } from '../numberInput.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/assets.js';

/** Same values as in src/assets.js and src/depreciation.js. */
const KINDS = ['vehicle', 'office', 'other', 'intangible'];
const METHODS = ['linear', 'immediate', 'digital', 'pool', 'declining', 'electric'];
const WITH_LIFE = ['linear', 'declining'];
const WITH_OPENING = [...WITH_LIFE, 'pool', 'electric'];
const DISPOSALS = ['sold', 'scrapped', 'withdrawn'];
const IMMEDIATE_LIMIT = 800;

const ESTG = 'https://www.gesetze-im-internet.de/estg/__';
const SOURCES = [
  ['§ 4 EStG', `${ESTG}4.html`], ['§ 6 EStG', `${ESTG}6.html`], ['§ 7 EStG', `${ESTG}7.html`], ['§ 7a EStG', `${ESTG}7a.html`], ['§ 7g EStG', `${ESTG}7g.html`],
];
const LIFE_TABLE = 'https://www.bundesfinanzministerium.de/Content/DE/Standardartikel/Themen/Steuern/Weitere_Steuerthemen/Betriebspruefung/AfA-Tabellen/Ergaenzende-AfA-Tabellen/AfA-Tabelle_AV.html';
const link = (href, text) => html`<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const yearOf = (iso) => Number(String(iso).slice(0, 4));

/** Depreciation of a year; the special part is named below it. */
const withSpecial = (r, cur) => html`${money(r.depreciation + r.special, cur)}${r.special ? html`<div class="muted asset-special">${at('assets.of_which_special', { amount: money(r.special, cur) })}</div>` : ''}`;

export async function renderAssets(container, ctx, query = {}) {
  if (!ctx.company.asset_register) {
    container.innerHTML = html`<div class="card card-pad"><div class="section-title"><h2>${at('app.nav.assets')}</h2></div>
      <p class="muted" style="max-width:75ch">${at('assets.off')}</p>
      ${ctx.can('admin', 'write') ? html`<a class="btn primary" href="#/settings?tab=company">${at('assets.to_settings')}</a>` : ''}</div>`;
    return;
  }
  const thisYear = yearOf(todayIso());
  const write = ctx.can('expenses', 'write');
  let year = thisYear;

  const draw = async () => {
    const d = (await api.get(`/assets?year=${year}`)).data;
    const cur = d.currency;
    const sum = (field) => d.assets.reduce((s, r) => s + r[field], 0);
    const about = (r) => [at(`assets.kind.${r.kind}`), at(`assets.method_short.${r.method}`), r.useful_life && at('assets.years', { count: r.useful_life })].filter(Boolean).join(' · ');
    const hints = (r) => [
      r.expense_id && at('assets.from_expense', { name: [r.expense_vendor, r.expense_number].filter(Boolean).join(' ') || `#${r.expense_id}` }),
      r.disposed_on && yearOf(r.disposed_on) === year && at(`assets.left.${r.disposal_kind}`, { date: date(r.disposed_on) }),
    ].filter(Boolean).join(' · ');
    const row = (r) => html`<tr>
      <td class="stack-title asset-name"><div><strong>${r.name}</strong><div class="muted">${about(r)}</div>${hints(r) ? html`<div class="muted">${hints(r)}</div>` : ''}</div></td>
      <td>${date(r.acquired_on)}</td>
      <td class="num">${money(r.acquisition_cost, cur)}</td>
      <td class="num">${money(r.book_start, cur)}</td>
      <td class="num">${withSpecial(r, cur)}</td>
      <td class="num">${r.disposal ? money(r.disposal, cur) : ''}</td>
      <td class="num">${money(r.book_end, cur)}</td>
      <td class="right">${write ? html`<button class="btn ghost sm" data-edit="${r.id}">${icon('edit', at('assets.edit', { name: r.name }))}</button><button class="btn ghost sm" data-del="${r.id}">${icon('trash', at('assets.delete', { name: r.name }))}</button>` : ''}</td>
    </tr>`;
    const groupName = (key) => (key.startsWith('pool_') ? at('assets.form.pool', { year: key.slice(5) }) : at(`assets.form.${key}`));
    const forms = d.groups.filter((g) => g.key !== 'immediate').map((g) => ({ ...g, amounts: g.amounts.filter((x) => x.code && x.amount) })).filter((g) => g.amounts.length);

    container.innerHTML = html`
      <div class="toolbar">
        <select id="as-year" style="width:auto" aria-label="${at('assets.year')}">${Array.from({ length: Math.max(8, thisYear + 2 - d.first_year) }, (_, i) => thisYear + 1 - i).map((y) => html`<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`)}</select>
        ${d.assets.length ? html`<span class="chip">${at('assets.sum', { year })} <strong id="as-sum">${money(sum('depreciation') + sum('special'), cur)}</strong></span>` : ''}
        <div style="flex:1"></div>
        <button class="btn" id="as-csv">${icon('download')} CSV</button>
        ${write ? html`<button class="btn primary" id="as-new">${icon('plus')} ${at('assets.new')}</button>` : ''}
      </div>
      <div class="card"><div class="table-wrap"><table class="stack stack-sparse" id="as-table">
        <thead><tr><th>${at('assets.col.name')}</th><th>${at('assets.col.acquired')}</th><th class="num">${at('assets.col.cost')}</th><th class="num">${at('assets.col.start', { year })}</th><th class="num">${at('assets.col.depreciation')}</th><th class="num">${at('assets.col.disposal')}</th><th class="num">${at('assets.col.end', { year })}</th><th></th></tr></thead>
        <tbody>${d.assets.length ? d.assets.map(row) : html`<tr><td colspan="8">${emptyState(at('assets.empty', { year }), { valueProp: at('assets.empty_value') })}</td></tr>`}</tbody>
        ${d.assets.length ? html`<tfoot><tr class="total-row"><td class="stack-title">${at('assets.total')}</td><td></td><td class="num">${money(sum('acquisition_cost'), cur)}</td><td class="num">${money(sum('book_start'), cur)}</td><td class="num">${money(sum('depreciation') + sum('special'), cur)}</td><td class="num">${money(sum('disposal'), cur)}</td><td class="num">${money(sum('book_end'), cur)}</td><td></td></tr></tfoot>` : ''}
      </table></div></div>
      ${forms.length ? html`<div class="card card-pad mt-16">
        <div class="section-title"><h2>${at('assets.form.title', { year })}</h2></div>
        <p class="muted" style="max-width:75ch">${at(d.form ? 'assets.form.hint' : d.form_pending ? 'assets.form.pending' : 'assets.form.no_lines', { year })}</p>
        <div class="table-wrap"><table class="cash-basis">
          <thead><tr><th class="num" style="width:1%">${at('assets.form.line')}</th><th>${at('assets.form.name')}</th><th class="num">${at('common.field.amount')}</th></tr></thead>
          ${forms.map((g) => html`<tbody><tr class="group-row"><th colspan="3" scope="rowgroup">${groupName(g.key)}</th></tr>
            ${g.amounts.map((x) => html`<tr><td class="num">${x.line || '–'}</td><td>${at(`assets.form.${x.field}`)}</td><td class="num">${money(x.amount, cur)}</td></tr>`)}</tbody>`)}
        </table></div>
      </div>` : ''}
      <div class="mt-16" style="max-width:75ch">
        <p class="muted">${at('assets.how')}</p>
        <p class="muted">${at('assets.preview_note')}</p>
        <p class="muted mb-0">${at('assets.sources')} ${SOURCES.map(([label, url], i) => html`${i ? ', ' : ''}${link(url, label)}`)}, ${link(LIFE_TABLE, at('assets.life_table'))}</p>
      </div>`;

    /** @type {HTMLSelectElement} */ ($('#as-year', container)).onchange = (e) => {
      year = Number(/** @type {HTMLSelectElement} */ (e.target).value);
      draw().catch((err) => toast(err.message, 'error'));
    };
    $('#as-csv', container).onclick = () => downloadFile(`/assets?year=${year}&format=csv`, at('assets.csv_name', { year })).catch((err) => toast(err.message, 'error'));
    if (!write) return;
    $('#as-new', container).onclick = () => openAsset(null, ctx, draw).catch((err) => toast(err.message, 'error'));
    $$('[data-edit]', container).forEach((b) => {
      b.onclick = () => openAsset(Number(b.dataset.edit), ctx, draw).catch((err) => toast(err.message, 'error'));
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        const asset = d.assets.find((r) => r.id === Number(b.dataset.del));
        if (!(await confirmDialog(at('assets.confirm_delete', { name: asset.name })))) return;
        try {
          await api.del(`/assets/${asset.id}`);
          toast(at('assets.toast.deleted'), 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
        await draw();
      };
    });
  };
  await draw();
  if (write && query.expense) await openAsset(null, ctx, draw, Number(query.expense)).catch((err) => toast(err.message, 'error'));
}

function assetForm(a, { candidates, invoices, small, cur }) {
  const option = (value, text, selected) => html`<option value="${value}" ${selected ? 'selected' : ''}>${text}</option>`;
  const iso = (value) => (value ? String(value).slice(0, 10) : '');
  const today = todayIso();
  return html`<form id="asset-form">
    <div class="field"><label for="as-expense">${at('assets.field.expense')}</label><select id="as-expense" name="expense_id" aria-describedby="as-expense-hint">
        ${option('', at('assets.field.expense_none'), !a.expense_id)}
        ${candidates.map((c) => option(c.id, `${date(c.expense_date)} · ${[c.vendor, c.document_number].filter(Boolean).join(' ') || `#${c.id}`} · ${money(c.available, cur)}`, c.id === a.expense_id))}
      </select><small class="muted" id="as-expense-hint">${at('assets.field.expense_hint')}</small></div>
    <div class="form-row">
      <div class="field"><label for="as-name">${at('assets.field.name')}</label><input id="as-name" name="name" maxlength="200" value="${a.name || ''}" placeholder="${at('assets.field.name_ph')}" required></div>
      <div class="field"><label for="as-kind">${at('common.field.type')}</label><select id="as-kind" name="kind">${KINDS.map((k) => option(k, at(`assets.kind.${k}`), k === (a.kind || 'office')))}</select></div>
    </div>
    <div class="form-row">
      <div class="field"><label for="as-acquired">${at('assets.field.acquired')}</label><input type="date" id="as-acquired" name="acquired_on" value="${iso(a.acquired_on) || today}" min="1990-01-01" max="${today}" aria-describedby="as-acquired-hint" required>
        <small class="muted" id="as-acquired-hint">${at('assets.field.acquired_hint')}</small></div>
      <div class="field"><label for="as-cost">${at('assets.field.cost')}</label><input ${numeric(a.cost ?? '', { min: 0.01 })} id="as-cost" name="cost" aria-describedby="as-cost-hint" required>
        <small class="muted" id="as-cost-hint">${at(small ? 'assets.field.cost_hint_small' : 'assets.field.cost_hint')}</small></div>
    </div>
    <div class="field" ${small || a.vat_included ? '' : 'hidden'}><label for="as-vat">${at('assets.field.vat')}</label><input ${numeric(a.vat_included || '', { min: 0 })} id="as-vat" name="vat_included" aria-describedby="as-vat-hint">
      <small class="muted" id="as-vat-hint">${at('assets.field.vat_hint')}</small></div>
    <div class="form-row">
      <div class="field"><label for="as-method">${at('assets.field.method')}</label><select id="as-method" name="method" aria-describedby="as-method-hint">${METHODS.map((m) => option(m, at(`assets.method.${m}`), m === (a.method || 'linear')))}</select>
        <small class="muted" id="as-method-hint"></small></div>
      <div class="field" data-life><label for="as-life">${at('assets.field.life')}</label><input type="number" step="1" min="1" max="50" id="as-life" name="useful_life" value="${a.useful_life || ''}" aria-describedby="as-life-hint" required>
        <small class="muted" id="as-life-hint">${at('assets.field.life_hint')} ${link(LIFE_TABLE, at('assets.life_table'))}</small></div>
    </div>
    <details class="field" data-special ${Object.keys(a.special || {}).length ? 'open' : ''}><summary>${at('assets.special.title')}</summary>
      <p class="muted">${at('assets.special.hint')}</p><div class="form-row-3" id="as-special"></div></details>
    <details class="field" data-opening ${a.opening_year ? 'open' : ''}><summary>${at('assets.opening.title')}</summary>
      <p class="muted">${at('assets.opening.hint')}</p>
      <div class="form-row">
        <div class="field"><label for="as-opening-year">${at('assets.opening.year')}</label><input type="number" step="1" min="1991" max="${yearOf(today)}" id="as-opening-year" name="opening_year" value="${a.opening_year || ''}"></div>
        <div class="field" data-life><label for="as-opening-value">${at('assets.opening.value')}</label><input ${numeric(a.opening_value ?? '', { min: 0 })} id="as-opening-value" name="opening_value"></div>
      </div></details>
    <details class="field" ${a.disposed_on ? 'open' : ''}><summary>${at('assets.disposal.title')}</summary>
      <p class="muted">${at('assets.disposal.hint')}</p>
      <div class="form-row">
        <div class="field"><label for="as-disposed">${at('assets.disposal.date')}</label><input type="date" id="as-disposed" name="disposed_on" value="${iso(a.disposed_on)}" max="${today}"></div>
        <div class="field"><label for="as-disposal-kind">${at('assets.disposal.kind')}</label><select id="as-disposal-kind" name="disposal_kind">${DISPOSALS.map((k) => option(k, at(`assets.disposal.${k}`), k === a.disposal_kind))}</select></div>
      </div>
      <div class="field" data-disposal="sold"><label for="as-invoice">${at('assets.disposal.invoice')}</label><select id="as-invoice" name="disposal_invoice_id" aria-describedby="as-invoice-hint">
        ${option('', at('assets.disposal.invoice_none'), !a.disposal_invoice_id)}
        ${a.disposal_invoice_id && !invoices.some((i) => i.id === a.disposal_invoice_id) ? option(a.disposal_invoice_id, a.disposal_invoice_number || `#${a.disposal_invoice_id}`, true) : ''}
        ${invoices.map((i) => option(i.id, `${i.number} · ${i.client_name || ''} · ${money(i.total, i.currency)}`, i.id === a.disposal_invoice_id))}
      </select><small class="muted" id="as-invoice-hint">${at('assets.disposal.invoice_hint')}</small></div>
      <div class="field" data-disposal="withdrawn"><label for="as-value">${at('assets.disposal.value')}</label><input ${numeric(a.disposal_value ?? '', { min: 0 })} id="as-value" name="disposal_value" aria-describedby="as-value-hint">
        <small class="muted" id="as-value-hint">${at('assets.disposal.value_hint')}</small></div></details>
    <div class="field"><label for="as-notes">${at('assets.field.notes')}</label><textarea id="as-notes" name="notes" rows="2" maxlength="1000">${a.notes || ''}</textarea></div>
    <div id="as-plan" aria-live="polite"></div>
  </form>`;
}

/** What the server expects from the form; empty fields clear a value. */
function readForm(form) {
  const data = formToObject(form);
  const amount = (value) => (value === '' || value === undefined ? null : Number(value));
  const withLife = WITH_LIFE.includes(data.method);
  const special = {};
  for (const input of form.querySelectorAll('[data-special-year]')) if (numberOf(input)) special[input.dataset.specialYear] = numberOf(input);
  const left = !!data.disposed_on;
  return {
    name: data.name, kind: data.kind, method: data.method, acquired_on: data.acquired_on, notes: data.notes,
    expense_id: amount(data.expense_id), cost: amount(data.cost), vat_included: amount(data.vat_included),
    useful_life: withLife ? amount(data.useful_life) : null,
    special: withLife && data.kind !== 'intangible' ? special : {},
    opening_year: WITH_OPENING.includes(data.method) ? amount(data.opening_year) : null,
    opening_value: withLife && data.opening_year ? amount(data.opening_value) : null,
    disposed_on: data.disposed_on || null,
    disposal_kind: left ? data.disposal_kind : null,
    disposal_value: left && data.disposal_kind === 'withdrawn' ? amount(data.disposal_value) : null,
    disposal_invoice_id: left && data.disposal_kind === 'sold' ? amount(data.disposal_invoice_id) : null,
  };
}

function planTable(plan, cur) {
  const rate = Math.round(plan.rate * 10000) / 100;
  const disposal = plan.rows.some((r) => r.disposal);
  return html`<h4>${at('assets.plan.title')}</h4>
    ${plan.rate ? html`<p class="muted">${at(plan.switched ? 'assets.plan.rate_switched' : 'assets.plan.rate', { rate: number(rate, Number.isInteger(rate) ? 0 : 2), year: plan.switched })}</p>` : ''}
    <div class="table-wrap"><table class="cash-basis" id="as-plan-table">
      <thead><tr><th>${at('assets.year')}</th><th class="num">${at('assets.col.depreciation')}</th>${disposal ? html`<th class="num">${at('assets.col.disposal')}</th>` : ''}<th class="num">${at('assets.plan.end')}</th></tr></thead>
      <tbody>${plan.rows.map((r) => html`<tr><td>${r.year}</td><td class="num">${withSpecial(r, cur)}</td>${disposal ? html`<td class="num">${r.disposal ? money(r.disposal, cur) : ''}</td>` : ''}<td class="num">${money(r.book_end, cur)}</td></tr>`)}</tbody>
    </table></div>`;
}

async function openAsset(id, ctx, done, expenseId = null) {
  const asset = id ? (await api.get(`/assets/${id}`)).data : {};
  const linked = asset.expense_id || expenseId;
  const [candidates, invoices] = await Promise.all([
    api.get(`/assets/candidates${linked ? `?include=${linked}` : ''}`).then((r) => r.data),
    ctx.can('invoices', 'read') ? api.get('/invoices?limit=200').then((r) => r.data.filter((i) => i.invoice_type === 'invoice' && i.status !== 'draft')) : [],
  ]);
  const cur = ctx.company.currency || 'EUR';
  openModal({
    title: id ? asset.name : at('assets.new'),
    wide: true,
    bodyHtml: assetForm(asset, { candidates, invoices, small: ctx.company.small_business, cur }),
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at(id ? 'common.action.save' : 'assets.create')}</button>`,
    onMount({ el, close, body }) {
      const form = body.querySelector('form');
      const field = (name) => form.elements.namedItem(name);
      const save = /** @type {HTMLButtonElement} */ (el.querySelector('[data-save]'));
      const plan = body.querySelector('#as-plan');
      const special = body.querySelector('#as-special');
      let methodChosen = !!id;
      let latest = 0;

      const entered = { ...asset.special };
      /** One field per year in which special depreciation is possible; what was entered stays. */
      const drawSpecial = () => {
        const first = yearOf(field('acquired_on').value);
        // A year that is still being typed (0002, 0202) must not replace the fields
        if (first < 1990 || special.dataset.first === String(first)) return;
        // Redrawing would lose a number that is not clear (yet)
        if ([...special.querySelectorAll('[data-special-year]')].some((x) => Number.isNaN(numberOf(x)))) return;
        for (const x of special.querySelectorAll('[data-special-year]')) entered[x.dataset.specialYear] = numberOf(x) || '';
        special.dataset.first = String(first);
        special.innerHTML = String(html`${Array.from({ length: 5 }, (_, i) => first + i).map((y) => html`<div class="field"><label for="as-special-${y}">${y}</label><input ${numeric(entered[y] || '', { min: 0 })} id="as-special-${y}" data-special-year="${y}"></div>`)}`);
      };
      const refresh = () => {
        const method = field('method').value;
        const withLife = WITH_LIFE.includes(method);
        body.querySelectorAll('[data-life]').forEach((x) => { x.hidden = !withLife; });
        body.querySelector('[data-opening]').hidden = !WITH_OPENING.includes(method);
        body.querySelector('[data-special]').hidden = !withLife || field('kind').value === 'intangible';
        field('useful_life').disabled = !withLife;
        body.querySelector('#as-method-hint').textContent = at(`assets.method_hint.${method}`);
        body.querySelectorAll('[data-disposal]').forEach((x) => { x.hidden = !field('disposed_on').value || x.dataset.disposal !== field('disposal_kind').value; });
        drawSpecial();
      };
      const calculate = async () => {
        const mine = ++latest;
        // While a number is not clear (yet) there is nothing to calculate
        const unclear = [...form.querySelectorAll('input[data-number]')].some((x) => Number.isNaN(numberOf(x)));
        const data = unclear ? {} : readForm(form);
        if (!data.cost || !data.acquired_on || (WITH_LIFE.includes(data.method) && !data.useful_life)) {
          plan.innerHTML = '';
          return;
        }
        try {
          const result = (await api.post('/assets/preview', { ...data, name: data.name || '-' })).data;
          if (mine === latest) plan.innerHTML = String(planTable(result, cur));
        } catch (err) {
          if (mine === latest) plan.innerHTML = String(html`<p class="muted">${err.message}</p>`);
        }
      };
      const later = debounce(calculate, 300);
      /** Up to 800 euros net the immediate deduction is the usual choice; only a suggestion until somebody chooses. */
      const suggest = () => {
        const net = numberOf(field('cost')) - numberOf(field('vat_included'));
        if (!methodChosen && net > 0) field('method').value = net <= IMMEDIATE_LIMIT && field('kind').value !== 'intangible' ? 'immediate' : 'linear';
      };
      const takeExpense = () => {
        const c = candidates.find((x) => x.id === Number(field('expense_id').value));
        if (!c || id) return;
        field('acquired_on').value = c.expense_date;
        setNumber(field('cost'), c.available);
        setNumber(field('vat_included'), c.vat_included || '');
        if (c.vat_included) field('vat_included').closest('.field').hidden = false;
      };
      form.addEventListener('input', (e) => {
        if (e.target === field('method')) methodChosen = true;
        if (e.target === field('expense_id')) takeExpense();
        suggest();
        refresh();
        later();
      });
      if (expenseId) {
        field('expense_id').value = String(expenseId);
        takeExpense();
        suggest();
      }
      refresh();
      calculate();
      el.querySelector('[data-cancel]').onclick = close;
      const submit = async () => {
        if (save.disabled) return;
        // A field in a closed section cannot show its message
        for (const invalid of form.querySelectorAll('details:not([open]) :invalid')) invalid.closest('details').open = true;
        if (!checkForm(form)) return;
        save.disabled = true;
        try {
          if (id) await api.put(`/assets/${id}`, { ...readForm(form), expected_updated_at: asset.updated_at });
          else await api.post('/assets', readForm(form));
          toast(at(id ? 'assets.toast.updated' : 'assets.toast.created'), 'success');
          close();
          await done();
        } catch (err) {
          toast(err.message, 'error');
          save.disabled = false;
        }
      };
      save.onclick = submit;
      form.onsubmit = (e) => {
        e.preventDefault();
        submit();
      };
    },
  });
}
