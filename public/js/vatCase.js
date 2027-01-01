// Fields for expenses whose VAT is not simply on the invoice (src/vatCase.js): shared by the forms for expenses and recurring
// expenses. Texts are in locales/expenses.js.
import { html } from './ui.js';
import { setNumber } from './numberInput.js';
import { at } from './i18n/admin.js';
import './i18n/locales/expenses.js';

const SELF_ASSESSED = ['eu_service', 'reverse_charge', 'eu_goods'];
const CASES = ['', ...SELF_ASSESSED, 'import_vat'];

/** Shown when the company uses the figures for the advance VAT return, or when the expense already has a case. */
export const showsVatCase = (company, expense = {}) => !!(company.vat_return_report || expense.vat_case);

export function vatCaseFields(expense = {}) {
  const kind = expense.vat_case || '';
  return html`<div class="form-row" data-vat-case>
    <div class="field"><label for="vat-case">${at('expenses.vat_case.label')}</label>
      <select id="vat-case" name="vat_case" aria-describedby="vat-case-hint">${CASES.map((c) => html`<option value="${c}" ${c === kind ? 'selected' : ''}>${at(`expenses.vat_case.${c || 'none'}`)}</option>`)}</select>
      <small class="muted" id="vat-case-hint"></small></div>
    <div class="field"><label for="vat-case-rate">${at('expenses.vat_case.rate')}</label>
      <select id="vat-case-rate" name="vat_case_rate">${[19, 7].map((r) => html`<option value="${r}" ${r === Number(expense.vat_case_rate || 19) ? 'selected' : ''}>${r} %</option>`)}</select></div>
  </div>`;
}

/** Keeps rate, tax and hint in step with the chosen case. */
export function bindVatCase(form) {
  const kind = form.querySelector('#vat-case');
  if (!kind) return;
  const rate = form.querySelector('#vat-case-rate');
  const tax = form.querySelector('[name=tax_amount]');
  // Trying out a case must not lose the tax that was there
  let entered = tax.value;
  const update = () => {
    const owed = SELF_ASSESSED.includes(kind.value);
    rate.closest('.field').hidden = !owed;
    rate.disabled = !owed;
    if (owed && !tax.readOnly) { entered = tax.value; setNumber(tax, 0); }
    else if (!owed && tax.readOnly) tax.value = entered;
    tax.readOnly = owed;
    form.querySelector('#vat-case-hint').textContent = owed ? at('expenses.vat_case.owed_hint') : kind.value ? at('expenses.vat_case.import_hint') : '';
  };
  kind.addEventListener('change', update);
  update();
}
