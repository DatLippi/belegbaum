'use strict';

/**
 * Expenses whose VAT is not simply on the invoice (`expenses.vat_case`), needed for the advance VAT return:
 * - `eu_service`: service of a business in another EU country, the recipient owes the VAT (§ 13b (1) UStG)
 * - `reverse_charge`: other supplies for which the recipient owes the VAT (§ 13b (2) UStG)
 * - `eu_goods`: goods from another EU country, intra-Community acquisition (§ 1a UStG)
 * - `import_vat`: `tax_amount` is import VAT paid to customs (§ 15 (1) sentence 1 no. 2 UStG)
 * In the first three the invoice shows no VAT; `vat_case_rate` is the German rate that applies.
 */
const SELF_ASSESSED = ['eu_service', 'reverse_charge', 'eu_goods'];
const VAT_CASES = [...SELF_ASSESSED, 'import_vat'];
const RATES = [19, 7];

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Checked columns from a request; fields that are left out keep the value of `before`.
 * @param {Record<string, any>} b
 * @param {Record<string, any>} [before]  stored row
 * @returns {{ vat_case: string, vat_case_rate: number | null }}
 */
function readVatCase(b, before = {}) {
  const value = (f) => (b[f] === undefined ? before[f] : b[f]);
  const kind = value('vat_case') || '';
  if (kind && !VAT_CASES.includes(kind)) throw badInput('Unknown VAT case.');
  if (!SELF_ASSESSED.includes(kind)) return { vat_case: kind, vat_case_rate: null };
  const rate = Number(value('vat_case_rate') || 19);
  if (!RATES.includes(rate)) throw badInput('The VAT rate for this case must be 19 or 7 %.');
  if (Number(value('tax_amount')) || 0) throw badInput('If you owe the VAT yourself, the invoice shows no VAT. Please set the tax to 0.');
  return { vat_case: kind, vat_case_rate: rate };
}

module.exports = { SELF_ASSESSED, VAT_CASES, readVatCase };
