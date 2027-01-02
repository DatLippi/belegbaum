'use strict';

/**
 * Overview for the cash basis accounting of small businesses (EÜR, § 4 (3) EStG), sorted by the
 * lines of the official form "Anlage EÜR". Off by default (companies.cash_basis_report).
 *
 * Preview, not reviewed by a tax adviser. Sources (read 2026-12-28):
 * - § 4 (3) EStG: profit = receipts minus expenses
 *   https://www.gesetze-im-internet.de/estg/__4.html
 * - § 11 EStG: the day of the payment decides, (1) sentence 2 and (2) sentence 2: recurring payments shortly before or after
 *   the turn of the year belong to the year they are for
 *   https://www.gesetze-im-internet.de/estg/__11.html
 * - § 4 (5) sentence 1 no. 2 EStG: 30 % of business entertainment is not deductible
 * - § 9b (1) EStG: deductible input tax is not part of the cost
 *   https://www.gesetze-im-internet.de/estg/__9b.html
 * - § 6 (2) EStG: assets up to 800 euros net can be written off at once
 *   https://www.gesetze-im-internet.de/estg/__6.html
 * - § 4 (3) sentence 3 EStG: assets are not deducted when paid but depreciated (src/depreciation.js), once the asset register is on
 * - Form and instructions 2026: Federal Ministry of Finance, letter of 2026-09-01, IV C 6 - S 2142/00024/010/001; 2025: letter
 *   of 2025-08-29 (FORMS below). Line numbers move from year to year, the field codes stay.
 *   For 2027 there was no form yet on 2026-12-30.
 *
 * What the instructions say and this file does: VAT received is a receipt of its own (line 17), input tax paid an expense
 * of its own (line 58 in 2026), all other amounts are net. A small business (§ 19 UStG) enters gross amounts and line 12.
 * VAT paid to or refunded by the tax office within the first ten days of January belongs to the year before (lines 18, 59).
 *
 * The proceeds of a sold asset have a line of their own (line 19, also for a small business: instructions for line 12), and so has
 * its remaining book value (line 39 in 2026). VAT stays in line 17.
 *
 * An invoice taken over from another program (ADR-0018) counts with the payments that arrive after the take-over. What was paid
 * before belongs to the other program; its day is unknown, so the notice names it for every year in which it can have arrived.
 *
 * Not included: private use, withdrawals, mileage and home office allowances, financial years that are not
 * calendar years.
 */
const db = require('./db');
const { documentGroups, splitPaid } = require('./taxReport');
const { isSmallBusiness, decisiveDate } = require('./taxMode');
const { VAT_PAYMENT, paidOn } = require('./expensePayment');
const { round } = require('./utils');
const assetRegister = require('./assets');
const { inYear, yearOf } = require('./depreciation');
const { INVOICE_NO_RATE, atRate, converted, rateMissing } = require('./companyCurrency');

const BMF = 'https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/';

/** Per year: the official form and its line number for each field code. */
const FORMS = {
  2025: {
    source: `${BMF}2025-08-29-anlage-EUER-2025.pdf?__blob=publicationFile&v=3`,
    lines: {
      111: 12, 119: 13, 112: 15, 103: 16, 140: 17, 141: 18, 102: 19,
      100: 27, 110: 29, 131: 32, 130: 33, 134: 34, 132: 36, 137: 37, 135: 38, 150: 39, 280: 43, 221: 44, 281: 45, 194: 46, 223: 49, 228: 50, 229: 51, 224: 54, 185: 57, 186: 58, 183: 60,
      175: 63, 146: 70,
    },
  },
  2026: {
    source: `${BMF}2026-09-01-anlage-EUER-2026.pdf?__blob=publicationFile&v=4`,
    lines: {
      111: 12, 119: 13, 112: 15, 103: 16, 140: 17, 141: 18, 102: 19,
      100: 29, 110: 30, 131: 33, 130: 34, 134: 35, 132: 37, 137: 38, 135: 39, 150: 40, 280: 44, 221: 45, 281: 46, 194: 47, 223: 50, 228: 51, 229: 52, 224: 55, 185: 58, 186: 59, 183: 61,
      175: 64, 146: 71,
    },
  },
};

/** The form of the year comes out after this version, if at all: the ministry publishes it in late summer of the year. */
const formPending = (year) => year > Math.max(...Object.keys(FORMS).map(Number));

/** Field codes in the order of the form. `unassigned`: a payment without an issued invoice, so nobody knows its VAT. */
const INCOME_CODES = ['111', '112', '103', '140', '141', '102', 'unassigned'];
const EXPENSE_CODES = ['100', '110', '131', '130', '134', '132', '137', '135', '150', '280', '221', '281', '194', '223', '228', '229', '224', '185', '186', '183', '175', '146'];

const CATEGORY_CODE = {
  'Bürobedarf': '229',
  'Reisekosten': '221',
  'Bewirtung': '175',
  'Fahrzeugkosten': '146',
  'Telefon/Internet': '280',
  'Software/Abos': '228',
  'Weiterbildung': '281',
  'Miete': '150',
  'Material': '100',
  'Fremdleistungen': '110',
  'Werbung': '224',
  'Versicherungen/Beiträge': '223',
  'Steuer- und Rechtsberatung': '194',
  'Sonstiges': '183',
};
/** Categories that may hide an asset, which has to be depreciated (§ 7 EStG) when it costs more than LOW_VALUE net. */
const MAY_BE_ASSET = ['Bürobedarf', 'Software/Abos', 'Sonstiges'];
const LOW_VALUE = 800;
/** Deductible share of business entertainment. */
const ENTERTAINMENT = 0.7;

/**
 * Parts of one payment. Calculated as the difference between everything paid after and before it, so that several part
 * payments add up to exactly the net and VAT of the invoice. Same split as in the advance VAT return, so a dunning fee is covered
 * last. `before` and `after` are the sums of the payments and of the cash discounts taken with them.
 */
function paymentParts(invoice, items, before, after) {
  const doc = documentGroups(invoice, items);
  const previous = new Map(splitPaid(doc, before.paid, before.discount).map((p) => [p.rate, p]));
  return splitPaid(doc, after.paid, after.discount).map((p) => {
    const b = previous.get(p.rate) || { net: 0, tax: 0 };
    return { rate: p.rate, net: round(p.net - b.net), tax: round(p.tax - b.tax) };
  });
}

/** Only an issued invoice or credit note says how much VAT a payment contains; a pro forma invoice does not. Same rule as in the VAT return. */
const saysVat = (invoice) => invoice.invoice_type !== 'proforma' && !['draft', 'cancelled'].includes(invoice.status);

/** Entries (field code, amount) of a payment received. A paid out credit note is a negative receipt. */
function incomeEntries(company, payment, before = { paid: 0, discount: 0 }) {
  const { invoice, items } = payment;
  if (!invoice) return [{ code: isSmallBusiness(company, payment.date) ? '111' : 'unassigned', amount: round(payment.amount) }];
  const after = { paid: round(before.paid + payment.amount), discount: round(before.discount + Number(payment.cash_discount || 0)) };
  if (!saysVat(invoice)) {
    const factor = (invoice.invoice_type === 'credit' ? -1 : 1) * Number(invoice.exchange_rate);
    const amount = round(atRate(after.paid, factor) - atRate(before.paid, factor));
    return [{ code: isSmallBusiness(company, payment.date) ? '111' : 'unassigned', amount }];
  }
  const parts = paymentParts(invoice, items, before, after);
  if (invoice.tax_mode === 'small_business' || isSmallBusiness(company, decisiveDate(invoice))) {
    const amount = round(parts.reduce((s, p) => s + p.net + p.tax, 0));
    // Services taxable abroad are named again in line 13 ("of which")
    return [{ code: '111', amount, ...(invoice.tax_mode === 'reverse_charge' ? { not_taxable: amount } : {}) }];
  }
  return parts.flatMap((p) => {
    if (p.rate === null) return [{ code: 'unassigned', amount: p.net }];
    return p.rate > 0 ? [{ code: '112', amount: p.net }, { code: '140', amount: p.tax }] : [{ code: '103', amount: p.net }];
  }).filter((e) => e.amount);
}

/** Whether an invoice belongs to the sale of an asset: the invoice of the sale, a deposit for it, or a credit note for either. `sales`: IDs of the invoices of sales. */
const belongsToSale = (invoice, sales) =>
  [invoice.id, invoice.deposit_applied_to, invoice.credit_for_invoice_id, invoice.credited_deposit_applied_to].some((id) => id && sales.has(id));

/** A sale of assets: everything except the VAT belongs in the line for sold assets. */
function saleEntries(entries) {
  if (entries.some((e) => e.code === 'unassigned')) return entries;
  const vat = entries.filter((e) => e.code === '140');
  const amount = round(entries.reduce((s, e) => s + (e.code === '140' ? 0 : e.amount), 0));
  return [{ code: '102', amount }, ...vat].filter((e) => e.amount);
}

/**
 * Entries of an asset in one year.
 * @returns {any[]}
 */
function assetEntries(asset, year) {
  const row = inYear(asset, year);
  if (!row) return [];
  const doc = { type: 'asset', id: asset.id, date: `${year}-12-31`, number: '', name: asset.name, category: '' };
  const left = { ...doc, date: asset.disposed_on };
  return [
    { ...doc, code: assetRegister.depreciationCode(asset), amount: row.depreciation },
    { ...doc, code: '134', amount: row.special },
    { ...left, code: '135', amount: row.disposal },
  ].filter((e) => e.amount);
}

/**
 * Entries of an expense; `non_deductible` is the part that the form asks for but does not subtract.
 * `assetCost`: what the asset register depreciates instead.
 */
function expenseEntries(company, expense, assetCost = 0) {
  const gross = round(expense.amount);
  if (expense.category === VAT_PAYMENT) return gross < 0 ? [{ code: '141', amount: -gross }] : [{ code: '186', amount: gross }];
  // No input tax for the time as a small business (§ 19, § 15 (2) UStG)
  const tax = isSmallBusiness(company, expense.expense_date) ? 0 : round(expense.tax_amount);
  const net = round(gross - tax - assetCost);
  const code = Object.hasOwn(CATEGORY_CODE, expense.category || '') ? CATEGORY_CODE[expense.category] : '183';
  const deductible = code === '175' ? round(net * ENTERTAINMENT) : net;
  return [
    { code, amount: deductible, ...(code === '175' ? { non_deductible: round(net - deductible) } : {}) },
    { code: '185', amount: tax },
  ].filter((e) => e.amount || e.non_deductible);
}

/** Year in which an expense counts, null = not paid yet. */
function expenseYear(expense) {
  const paid = paidOn(expense);
  if (!paid) return null;
  const year = Number(paid.slice(0, 4));
  return expense.category === VAT_PAYMENT && paid.slice(5) <= '01-10' ? year - 1 : year;
}

/**
 * The report from payments and expenses that are already loaded.
 * @param {any} company
 * @param {number} year
 * @param {{ payments: any[], expenses: any[], assets?: any[], legacy?: { count: number, total: number } }} data  payments in the order of the payment date, including the earlier ones
 *   of the same invoices; assets only if the asset register is on
 */
function buildReport(company, year, { payments, expenses, assets = [], legacy = { count: 0, total: 0 } }) {
  const form = FORMS[year] || null;
  const entries = [];
  const skipped = [];
  const notices = {
    payment_assumed: { count: 0, total: 0 },
    payment_open: { count: 0, total: 0 },
    without_category: 0,
    possible_assets: 0,
    vat_shifted: [],
    vat_payments_missing: false,
    sold_without_invoice: [],
    withdrawn: [],
    legacy,
  };

  const assetCost = new Map();
  for (const a of assets) if (a.expense_id) assetCost.set(a.expense_id, round((assetCost.get(a.expense_id) || 0) + a.cost));
  const sales = new Set(assets.map((a) => a.disposal_invoice_id).filter(Boolean));

  const paidBefore = new Map();
  for (const p of payments) {
    const id = p.invoice && p.invoice.id;
    const before = paidBefore.get(id) ?? { paid: round((p.invoice && p.invoice.legacy_paid) || 0), discount: 0 };
    if (id) paidBefore.set(id, { paid: round(before.paid + Number(p.amount)), discount: round(before.discount + Number(p.cash_discount || 0)) });
    if (Number(p.date.slice(0, 4)) !== year) continue;
    const doc = { type: 'payment', id: p.id, date: p.date, number: p.invoice ? p.invoice.number : p.number, name: p.name || '', category: '' };
    if (p.invoice && rateMissing(company.currency, p.invoice.currency, p.invoice.exchange_rate)) {
      skipped.push({ type: 'payment', id: p.id, number: doc.number, reason: 'currency' });
      continue;
    }
    const sold = p.invoice && belongsToSale(p.invoice, sales);
    const received = incomeEntries(company, { ...p, amount: Number(p.amount) }, before);
    for (const e of sold ? saleEntries(received) : received) entries.push({ ...doc, ...e });
  }

  for (const stored of expenses) {
    // In the company currency, null while the converted amount is missing
    const e = converted(stored, company.currency);
    const number = stored.document_number || '';
    const counted = expenseYear(stored);
    if (counted === null && Number(String(stored.expense_date).slice(0, 4)) <= year) {
      notices.payment_open.count++;
      if (e) notices.payment_open.total = round(notices.payment_open.total + Number(e.amount));
    }
    if (counted !== year) continue;
    if (!e) {
      skipped.push({ type: 'expense', id: stored.id, number: number || stored.vendor || String(stored.id), reason: 'currency' });
      continue;
    }
    const date = paidOn(e);
    const covered = assetCost.get(e.id) || 0;
    const booked = expenseEntries(company, e, covered);
    if (!e.payment_date) {
      notices.payment_assumed.count++;
      notices.payment_assumed.total = round(notices.payment_assumed.total + Number(e.amount));
    }
    if (Number(date.slice(0, 4)) !== year) notices.vat_shifted.push({ id: e.id, date, amount: Number(e.amount) });
    // Imports and the API accept any text as a category; what the form has no line for lands in "other"
    const known = e.category === VAT_PAYMENT || Object.hasOwn(CATEGORY_CODE, e.category || '');
    if (!known) notices.without_category++;
    if ((!known || MAY_BE_ASSET.includes(e.category)) && round(e.amount - e.tax_amount - covered) > LOW_VALUE) notices.possible_assets++;
    for (const b of booked) entries.push({ type: 'expense', id: e.id, date, number, name: e.vendor || '', category: e.category || '', ...b });
  }

  for (const a of assets) {
    entries.push(...assetEntries(a, year));
    // Nothing to report for the years before the book value was taken over: readAsset() refuses to let the asset leave there
    if (!a.disposed_on || yearOf(a.disposed_on) !== year) continue;
    if (a.disposal_kind === 'sold' && !a.disposal_invoice_id) notices.sold_without_invoice.push(a.name);
    if (a.disposal_kind !== 'withdrawn') continue;
    notices.withdrawn.push(a.name);
    if (a.disposal_value) entries.push({ type: 'asset', id: a.id, date: a.disposed_on, number: '', name: a.name, category: '', code: '102', amount: a.disposal_value });
  }

  const sums = new Map();
  for (const e of entries) {
    const s = sums.get(e.code) || { amount: 0, non_deductible: 0, not_taxable: 0 };
    s.amount = round(s.amount + e.amount);
    s.non_deductible = round(s.non_deductible + (e.non_deductible || 0));
    s.not_taxable = round(s.not_taxable + (e.not_taxable || 0));
    sums.set(e.code, s);
  }
  const line = (code) => (form && form.lines[code]) || null;
  const rows = (codes) => codes.filter((c) => sums.has(c)).map((code) => ({ code, line: line(code), amount: sums.get(code).amount }));
  const income = rows(INCOME_CODES).map((r) => (sums.get(r.code).not_taxable
    ? { ...r, not_taxable: { code: '119', line: line('119'), amount: sums.get(r.code).not_taxable } }
    : r));
  const costs = rows(EXPENSE_CODES).map((r) => (r.code === '175' ? { ...r, non_deductible: sums.get('175').non_deductible } : r));
  const add = (list) => round(list.reduce((s, r) => s + r.amount, 0));
  const totals = { income: add(income), expenses: add(costs) };
  notices.vat_payments_missing = sums.has('140') && !sums.has('186') && !sums.has('141');
  entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    year,
    form: form ? { year, source: form.source } : null,
    form_pending: formPending(year),
    income,
    expenses: costs,
    totals: { ...totals, profit: round(totals.income - totals.expenses) },
    notices,
    skipped,
    entries: entries.map((e) => ({ ...e, line: line(e.code) })),
  };
}

/**
 * Payments dated `from` to `to` with their invoice and its items, in the order of the payment date. Includes the earlier payments on the same
 * invoices, because a part payment is split by what was paid before it.
 */
async function loadPayments(companyId, from, to) {
  // Payment, invoice and items in one statement: an edit saved in between must not mix old and new amounts
  const rows = await db.all(
    `SELECT p.id, p.number, p.payment_date, p.amount, p.cash_discount, c.name AS client_name, c.country AS client_country, c.vat_number AS client_vat_number,
            i.id AS invoice_id, i.number AS invoice_number, i.invoice_type, i.status, i.exchange_rate, i.discount_total, i.total, i.currency, i.tax_mode,
            i.invoice_date, i.service_from, i.service_to, i.deposit_applied_to, i.credit_for_invoice_id, i.legacy_paid,
            (SELECT o.deposit_applied_to FROM invoices o WHERE o.id=i.credit_for_invoice_id AND o.company_id=i.company_id) AS credited_deposit_applied_to,
            (SELECT json_agg(json_build_object('line_total', ii.line_total, 'tax_rate', ii.tax_rate,
                      'deposit_invoice_id', ii.deposit_invoice_id, 'discount_exempt', ii.discount_exempt) ORDER BY ii.sort_order, ii.id)
             FROM invoice_items ii WHERE ii.invoice_id=i.id) AS items
     FROM payments p
     LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
     LEFT JOIN clients c ON c.id=p.client_id AND c.company_id=p.company_id
     WHERE p.company_id=? AND p.payment_date <= ?
       AND (p.payment_date >= ? OR p.invoice_id IN (SELECT invoice_id FROM payments WHERE company_id=? AND payment_date BETWEEN ? AND ?))
     ORDER BY p.payment_date, p.id`,
    companyId, to, from, companyId, from, to
  );
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    date: String(r.payment_date).slice(0, 10),
    amount: r.amount,
    cash_discount: r.cash_discount,
    name: r.client_name,
    invoice: r.invoice_id ? { ...r, id: r.invoice_id, number: r.invoice_number } : null,
    items: r.items || [],
  }));
}

/** Loads the payments and expenses that matter for the year and builds the report. */
async function cashBasis(company, year) {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const payments = await loadPayments(company.id, from, to);
  // Ten days into the next year: VAT payments that still belong to this one
  const expenses = await db.all(
    `SELECT id, vendor, category, amount, tax_amount, expense_date, payment_date, payment_open, currency, base_amount, document_number
     FROM expenses
     WHERE company_id=? AND ((payment_open AND expense_date <= ?) OR (NOT payment_open AND COALESCE(payment_date, expense_date) BETWEEN ? AND ?))
     ORDER BY COALESCE(payment_date, expense_date), id`,
    company.id, to, from, `${year + 1}-01-10`
  );
  const assets = company.asset_register ? await assetRegister.load(company.id) : [];
  const legacy = await db.get(
    `SELECT COUNT(*)::int AS count, ROUND(COALESCE(SUM(i.legacy_paid * i.exchange_rate) FILTER (WHERE NOT ${INVOICE_NO_RATE}), 0), 2) AS total FROM invoices i
     WHERE i.company_id=? AND i.legacy_paid > 0 AND i.status <> 'cancelled' AND i.invoice_date <= ? AND i.legacy_since >= ?`,
    company.id, to, from
  );
  return { ...buildReport(company, year, { payments, expenses, assets, legacy: { count: legacy.count, total: Number(legacy.total) } }), asset_register: !!company.asset_register };
}

module.exports = { FORMS, assetEntries, belongsToSale, CATEGORY_CODE, INCOME_CODES, EXPENSE_CODES, buildReport, cashBasis, expenseEntries, expenseYear, incomeEntries, loadPayments, paymentParts, saysVat };
