'use strict';

/**
 * Figures for the German advance VAT return (Umsatzsteuer-Voranmeldung, form USt 1 A) of a month or quarter, by field code
 * (Kennzahl). For copying by hand; nothing is sent to the tax office. Off by default (companies.vat_return_report).
 *
 * Preview, not reviewed by a tax adviser. Sources (read 2026-12-29):
 * - Form USt 1 A and instructions USt 1 E: Federal Ministry of Finance, letters of 2025-12-29 (III C 3 - S 7344/00039/007/036)
 *   for 2026 and of 2026-12-18 (III C 3 - S 7344/00039/008/033) for 2027, see FORMS
 * - § 13 (1) no. 1 UStG: the VAT arises with the supply (a) or, when calculated on receipts (§ 20), with the payment (b);
 *   a payment received before the supply is taxed when it arrives (a, sentence 4)
 *   https://www.gesetze-im-internet.de/ustg_1980/__13.html, https://www.gesetze-im-internet.de/ustg_1980/__20.html
 * - § 18b UStG: intra-Community supplies belong to the period of the invoice, at the latest to that in which the month after the
 *   supply ends; services taxable in another EU country to the period of the supply. Both regardless of § 20
 *   https://www.gesetze-im-internet.de/ustg_1980/__18b.html
 * - Instructions, lines 19 to 23 and 35: advance payments for exempt supplies and for services taxed in another EU country are
 *   not entered; the whole amount follows with the supply
 * - § 17 (1) sentence 8, (2) no. 2 UStG: reductions count in the period in which they occur; a deposit without a supply is
 *   corrected when it is paid back https://www.gesetze-im-internet.de/ustg_1980/__17.html
 * - UStAE 17.1 (2) sentence 3: money that was already paid reduces the VAT only when it is paid back, see src/creditReduction.js
 * - § 13b (1), (2), (5) UStG: the recipient owes the VAT https://www.gesetze-im-internet.de/ustg_1980/__13b.html
 * - § 15 (1) UStG: input tax with supply and invoice, whenever the invoice is paid. From 2028 that changes for suppliers who
 *   calculate on receipts, so FORMS must not get a year 2028 without a new rule here
 *   https://www.gesetze-im-internet.de/ustg_1980/__15.html
 *
 * - UStAE 13.1 (3), 13.4, 13.5: a service is supplied when it is completed, part supplies each on their own, advance payments
 *   count when they arrive https://usth.bundesfinanzministerium.de/usth/2024/ (at § 13)
 * - § 153 AO: a return that turns out to be wrong has to be corrected https://www.gesetze-im-internet.de/ao_1977/__153.html
 *
 * - § 20 sentence 3 UStG, ADR-0018: an invoice taken over from another program was declared there. On supplies only later cash
 *   discounts count here, on receipts the payments after the take-over
 *
 * The day of a supply is the end of the service period, without one the invoice date (`supplyDay()`). The day of an expense is the date of
 * the document. The form wants tax bases in whole euros without cents and calculates 19 % and 7 % from them.
 */
const db = require('./db');
const { DUNNING_FEE_ITEM, FEE, convertedGroups, documentGroups, splitAmount, splitPaid } = require('./taxReport');
const { revenueKey } = require('./revenueKey');
const { isSmallBusiness } = require('./taxMode');
const { VAT_PAYMENT } = require('./expensePayment');
const { addDays, periodLocked, round } = require('./utils');
const { converted, rateMissing } = require('./companyCurrency');
const { RECEIPT } = require('./invoiceAmounts');
const { creditReduction } = require('./creditReduction');

const BMF = 'https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/';

/**
 * Official form per year. Codes and line numbers (CODES) are the same in all years listed; check that before adding one.
 * 2026 and 2027 compared on 2026-12-30: the pages of the form differ only in the year.
 */
const FORMS = {
  2026: `${BMF}2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf?__blob=publicationFile&v=7`,
  2027: `${BMF}2026-12-22-vordruckmuster-USt-voranmeldung-2027.pdf?__blob=publicationFile&v=5`,
};

/**
 * Field codes in the order of the form. `rate`: the form calculates the tax from the base. `tax_code`: the tax has a code of
 * its own. Input tax has no base.
 */
const CODES = [
  { code: '81', line: 13, section: 'taxable', rate: 19 },
  { code: '86', line: 14, section: 'taxable', rate: 7 },
  { code: '35', line: 16, section: 'taxable', tax_code: '36' },
  { code: '41', line: 19, section: 'exempt' },
  { code: '43', line: 22, section: 'exempt' },
  { code: '48', line: 23, section: 'exempt' },
  { code: '89', line: 25, section: 'acquisitions', rate: 19 },
  { code: '93', line: 26, section: 'acquisitions', rate: 7 },
  { code: '46', line: 30, section: 'recipient', tax_code: '47' },
  { code: '84', line: 32, section: 'recipient', tax_code: '85' },
  { code: '60', line: 34, section: 'other' },
  { code: '21', line: 35, section: 'other' },
  { code: '45', line: 36, section: 'other' },
  { code: '66', line: 38, section: 'input' },
  { code: '61', line: 39, section: 'input' },
  { code: '62', line: 40, section: 'input' },
  { code: '67', line: 41, section: 'input' },
];
const OUTPUT_TAX_LINE = 37;
const PAYABLE = { code: '83', line: 50 };

/** Code for a client's document without VAT, by the account that DATEV uses for the same case (src/datev.js). */
const ZERO_CODE = {
  datev_account_reverse_charge: '60',
  datev_account_eu_services: '21',
  datev_account_foreign_services: '45',
  datev_account_intra_eu: '41',
  datev_account_export: '43',
  datev_account_small_business: '48',
};
/** 0 % on an ordinary invoice: zero rate (87), exempt (43, 48) or not taxable (45), only the user knows. */
const UNCLEAR = 'unclear';
/** Declared with the supply even if the VAT is calculated on receipts (§ 18b UStG). */
const BY_SUPPLY = ['21', '41'];
/** Payments before the supply count when they arrive, for all others with the supply. */
const ADVANCE_COUNTS = ['81', '86', '35', '60'];

const day = (v) => (v ? String(v).slice(0, 10) : '');
const later = (a, b) => (a > b ? a : b);
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/** `2026-03` or `2026-Q1` as first and last day. */
function returnPeriod(value) {
  const m = /^(20\d\d)-(?:(0[1-9]|1[0-2])|Q([1-4]))$/.exec(String(value || ''));
  if (!m) throw badRequest('Invalid period (format: YYYY-MM or YYYY-Q1).');
  const year = Number(m[1]);
  if (!FORMS[year]) throw badRequest(`The form for the advance VAT return is available for these years: ${Object.keys(FORMS).join(', ')}.`);
  const last = m[2] ? Number(m[2]) : Number(m[3]) * 3;
  const first = m[2] ? last : last - 2;
  const pad = (n) => String(n).padStart(2, '0');
  return { period: m[0], year, from: `${m[1]}-${pad(first)}-01`, to: `${m[1]}-${pad(last)}-${pad(new Date(Date.UTC(year, last, 0)).getUTCDate())}` };
}

/** Is the VAT on a supply of this day calculated on receipts (§ 20 UStG)? */
function onReceipts(company, date) {
  if (!company.vat_on_receipts) return false;
  const from = day(company.vat_on_receipts_from);
  const until = day(company.vat_on_receipts_until);
  return (!from || date >= from) && (!until || date <= until);
}

/** How the VAT is calculated from `from` to `to`; `changed`: the method changes in between. */
function vatMethod(company, from, to) {
  const start = onReceipts(company, from);
  return start === onReceipts(company, to) ? (start ? 'receipts' : 'supplies') : 'changed';
}

/** Last day of a month `YYYY-MM`. */
const lastDay = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);

/** Last day of the month after `date`. */
function endOfNextMonth(date) {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
}

/**
 * Day of the supply. A deposit invoice has none until the final invoice (`final`: its dates) deducts it. The credit note
 * carries the dates of the invoice that it corrects.
 */
function supplyDay(invoice) {
  const doc = invoice.is_deposit ? invoice.final : invoice;
  return doc ? day(doc.service_to || doc.service_from || doc.invoice_date) : '';
}

/**
 * Day that decides how the VAT of a document is calculated. A method that ended or began in between: a supply is taxed under the method of its
 * own day, never twice (§ 20 sentence 3). A credit note follows its invoice.
 */
function methodDate(invoice) {
  const original = (invoice.invoice_type === 'credit' && invoice.credit_for) || null;
  return (original && original.is_deposit && supplyDay(original)) || (original && (day(invoice.service_to || invoice.service_from) || day(original.invoice_date)))
    || supplyDay(invoice) || day(invoice.invoice_date);
}

/** Field code for a tax rate of an invoice, or the `reason` why there is none. */
function fieldCode(company, invoice, rate) {
  if (rate > 0) return { code: rate === 19 ? '81' : rate === 7 ? '86' : '35' };
  if ((invoice.tax_mode || 'standard') === 'standard' && isSmallBusiness(company, supplyDay(invoice) || day(invoice.invoice_date))) return { code: '48' };
  const { key, reason } = revenueKey(invoice, 0);
  return reason ? { reason } : { code: ZERO_CODE[key] || UNCLEAR };
}

/**
 * Share of every rate in the payments, as the difference between everything paid after and before each one. `paidBefore` was
 * paid on a legacy invoice before the take-over.
 */
function paymentShares(doc, payments, paidBefore = 0) {
  let paid = round(paidBefore);
  let before = new Map(paid ? splitPaid(doc, paid).map((s) => [s.rate || 0, s]) : []);
  let discount = 0;
  return payments.map((p) => {
    paid = round(paid + Number(p.amount));
    discount = round(discount + Number(p.cash_discount || 0));
    const after = new Map(splitPaid(doc, paid, discount).map((s) => [s.rate || 0, s]));
    const shares = new Map([...after].map(([rate, s]) => {
      const b = before.get(rate) || { net: 0, tax: 0 };
      return [rate, { net: round(s.net - b.net), tax: round(s.tax - b.tax) }];
    }));
    before = after;
    return { date: day(p.payment_date), shares };
  });
}

/**
 * Share of every rate in each change of a credit note's reduction (`creditReduction()`). Once all of it counts, the shares add up to the
 * amounts of the document itself.
 */
function reductionShares(doc, totals, steps) {
  const noDiscount = new Map([...doc.groups].filter(([rate]) => rate !== FEE));
  const upTo = ({ amount, discount }) => {
    if (round(doc.owed - discount - amount) > 0) return new Map(amount ? splitPaid(doc, amount, discount).map((s) => [s.rate || 0, s]) : []);
    const taken = new Map(discount ? splitAmount(noDiscount, doc.factor, discount).map((s) => [s.rate || 0, s]) : []);
    return new Map([...totals].map(([rate, t]) => [Number(rate), { net: t.net - (taken.get(Number(rate))?.net || 0), tax: t.tax - (taken.get(Number(rate))?.tax || 0) }]));
  };
  let before = new Map();
  return steps.map((step) => {
    const after = upTo(step);
    const zero = { net: 0, tax: 0 };
    const shares = new Map([...totals.keys()].map(Number).map((rate) => {
      const [a, b] = [after.get(rate) || zero, before.get(rate) || zero];
      return [rate, { net: round(a.net - b.net), tax: round(a.tax - b.tax) }];
    }));
    before = after;
    return { date: step.date, shares };
  });
}

/** The invoice whose money a credit note gives back, if it is known and not a deposit (that has rules of its own). */
const creditedInvoice = (invoice) => (invoice.invoice_type === 'credit' && invoice.credit_for && !invoice.credit_for.is_deposit ? invoice.credit_for : null);

/** First day on which a credit note can reduce the VAT: its own date, for a supply still to come that of the supply. */
const creditDue = (credit) => later(day(credit.invoice_date), supplyDay(credit));

/** Does all VAT of a credit note go by payment? EU supplies do not, whatever the method (§ 18b UStG). */
const byPaymentOnly = (company, credit) => onReceipts(company, methodDate(credit))
  && !credit.items.some((it) => BY_SUPPLY.includes(fieldCode(company, credit, Number(it.tax_rate)).code || ''));

/** Part of a credit note (gross) that only counts once it is paid back; 0 when everything goes by payment anyway. */
function waitingCredit(company, invoice) {
  const original = creditedInvoice(invoice);
  if (!original || byPaymentOnly(company, invoice) || rateMissing(company.currency, invoice.currency, invoice.exchange_rate)) return 0;
  const { fees } = documentGroups(invoice, invoice.items);
  return creditReduction({ ...invoice, fees }, original, { due: creditDue(invoice), advances: true }).waiting;
}

/** Day on which a supply is declared: an EU delivery with its invoice, at the latest at the end of the following month. */
function supplyDue(code, supply, issued) {
  if (code !== '41' || !supply || issued <= supply) return supply;
  return issued < endOfNextMonth(supply) ? issued : endOfNextMonth(supply);
}

/**
 * All entries of one invoice or credit note, each with the day that decides about the period.
 * @param {any} company
 * @param {any} invoice  with `items`, `payments` (by date), for a deposit `final`, for a credit note `credit_for` (see INVOICES)
 * @returns {{ code?: string, reason?: string, date: string, rate: number, net: number, tax: number }[]}
 */
function invoiceEntries(company, invoice) {
  const { items = [], payments = [] } = invoice;
  const credit = invoice.invoice_type === 'credit';
  const original = (credit && invoice.credit_for) || null;
  const issued = day(invoice.invoice_date);
  const supply = supplyDay(invoice);
  // Money back for a deposit: the supply is that of the final invoice, as for the deposit itself
  const refund = !!(original && original.is_deposit);
  const refunded = refund ? supplyDay(original) : '';
  const methodDay = methodDate(invoice);
  const doc = documentGroups(invoice, items);
  const { groups, factor } = doc;
  const paid = paymentShares(doc, payments, invoice.legacy_paid);
  const noDiscount = new Map([...groups].filter(([rate]) => rate !== FEE));
  const unusable = rateMissing(company.currency, invoice.currency, invoice.exchange_rate) ? { reason: 'currency' } : null;

  const totals = convertedGroups(invoice, items);
  const corrected = creditedInvoice(invoice);
  const entries = [];
  for (const [rate, total] of totals) {
    if (rate === FEE) continue;
    const known = fieldCode(company, invoice, Number(rate));
    const field = unusable || known;
    // Without a code the document is only named, in the period where it is missing: a reason exists for EU supplies only
    const code = known.code || (invoice.tax_mode === 'intra_eu' ? '41' : '21');
    const add = (date, net, tax) => { if (round(net) || round(tax)) entries.push({ ...field, date, rate: Number(rate), net: round(net), tax: round(tax) }); };
    const advances = ADVANCE_COUNTS.includes(code);
    // Money back for a deposit counts when it is paid out: until then the VAT on the deposit stays owed. With the final invoice the whole
    // deposit is declared, so what was not paid out (offset against an unpaid part) counts then too.
    // Without VAT the deposit itself was not declared before the final invoice, so neither is money back for it
    const declared = refund ? refunded : supply;
    const received = (onReceipts(company, methodDay) && !BY_SUPPLY.includes(code)) || (refund && !refunded);
    if (received) {
      for (const p of paid) {
        const share = p.shares.get(rate);
        if (share && (advances || declared)) add(advances ? p.date : later(p.date, declared), share.net, share.tax);
      }
      continue;
    }
    if (corrected && !field.reason) {
      const { steps } = creditReduction({ ...invoice, fees: doc.fees }, corrected, { due: creditDue(invoice), advances });
      for (const { date, shares } of reductionShares(doc, totals, steps)) add(date, shares.get(Number(rate)).net, shares.get(Number(rate)).tax);
      continue;
    }
    const due = refund ? supplyDue(code, refunded, issued) : credit ? creditDue(invoice) : supplyDue(code, supply, issued);
    const rest = { net: total.net, tax: total.tax };
    if (invoice.is_legacy) rest.net = rest.tax = 0;
    else if (advances && (!credit || refund)) {
      for (const p of paid) {
        const share = p.shares.get(rate);
        if (!share || (due && p.date >= due)) continue;
        add(p.date, share.net, share.tax);
        rest.net -= share.net;
        rest.tax -= share.tax;
      }
    }
    if (!due) continue;
    add(due, rest.net, rest.tax);
    for (const p of payments) {
      if (!(Number(p.cash_discount) > 0)) continue;
      const part = splitAmount(noDiscount, factor, p.cash_discount).find((s) => (s.rate || 0) === rate);
      if (part) add(later(day(p.payment_date), due), -part.net, -part.tax);
    }
  }
  return entries;
}

/**
 * Can the other program have VAT of this legacy invoice in the period? By the day of the supply, on receipts by a payment before the
 * take-over, whose day is unknown. In the month of the change both programs have figures.
 */
function declaredElsewhere(company, invoice, { from, to }) {
  if (!invoice.is_legacy) return false;
  const supply = supplyDay(invoice);
  const code = invoice.items.map((it) => fieldCode(company, invoice, Number(it.tax_rate)).code).find((c) => BY_SUPPLY.includes(c || ''));
  if (code || !onReceipts(company, supply)) {
    const due = supplyDue(code, supply, day(invoice.invoice_date));
    return due >= from && due <= to;
  }
  return Number(invoice.legacy_paid) > 0 && day(invoice.invoice_date) <= to && day(invoice.legacy_since) >= from;
}

/** Entries of an expense by field code. `net` is null for input tax, which has no base in the form. */
function expenseEntries(company, expense) {
  const amount = round(expense.amount);
  const tax = round(expense.tax_amount);
  // No input tax for the time as a small business (§ 19, § 15 (2) UStG); the VAT as a recipient is owed all the same
  const input = (code, value) => (value && !isSmallBusiness(company, expense.expense_date) ? [{ code, net: null, tax: value, rate: null }] : []);
  const rate = Number(expense.vat_case_rate) || 19;
  const owed = round((amount * rate) / 100);
  switch (expense.vat_case) {
    case 'eu_service': return [{ code: '46', net: amount, tax: owed, rate }, ...input('67', owed)];
    case 'reverse_charge': return [{ code: '84', net: amount, tax: owed, rate }, ...input('67', owed)];
    case 'eu_goods': return [{ code: rate === 7 ? '93' : '89', net: amount, tax: owed, rate }, ...input('61', owed)];
    case 'import_vat': return input('62', tax);
    default: return input('66', tax);
  }
}

/**
 * E-invoice on which the supplier states that the recipient owes the VAT (categories AE and K). Small ZUGFeRD profiles have no
 * lines, only the tax breakdown.
 */
const statesReverseCharge = ({ einvoice_lines: lines, einvoice_taxes: taxes }) =>
  [...(Array.isArray(lines) ? lines : []).map((l) => l?.tax_category), ...(Array.isArray(taxes) ? taxes : []).map((t) => t?.category)].some((c) => c === 'AE' || c === 'K');

/**
 * The return from documents that are already loaded.
 * @param {any} company
 * @param {ReturnType<typeof returnPeriod>} period
 * @param {{ invoices: any[], expenses: any[], payments?: any[] }} data  `payments`: those of the period that belong to no issued invoice,
 *   `amount` in the company currency, null without an exchange rate
 */
function buildReturn(company, period, { invoices, expenses, payments = [] }) {
  const { from, to } = period;
  const within = (date) => date >= from && date <= to;
  const entries = [];
  const skipped = [];
  const lateInvoices = new Map();
  const earlier = [];
  const unpaidCredits = [];
  const legacy = [];

  for (const invoice of invoices) {
    const doc = { type: invoice.invoice_type === 'credit' ? 'credit' : 'invoice', id: invoice.id, number: invoice.number, name: invoice.client_name || '' };
    const own = invoiceEntries(company, invoice);
    if (declaredElsewhere(company, invoice, period)) legacy.push(doc.number);
    if (doc.type === 'credit' && within(day(invoice.invoice_date)) && !own.some((e) => e.reason)) {
      const waiting = !own.length && !invoice.payments.length;
      if (waiting || waitingCredit(company, invoice) > 0) unpaidCredits.push(doc.number);
    }
    // Whoever writes the invoice looks at its month, not at the earlier one that changes
    if (within(day(invoice.invoice_date))) {
      for (const month of new Set(own.filter((e) => !e.reason && e.date < from).map((e) => e.date.slice(0, 7)))) {
        earlier.push({ id: doc.id, number: doc.number, month, locked: periodLocked(company, lastDay(month)) });
      }
    }
    for (const e of own) {
      if (!within(e.date)) continue;
      if (e.reason) {
        if (!skipped.some((s) => s.type === doc.type && s.id === doc.id)) skipped.push({ type: doc.type, id: doc.id, number: doc.number, reason: e.reason });
        continue;
      }
      if (day(invoice.invoice_date) > to) lateInvoices.set(invoice.id, { id: invoice.id, number: invoice.number, invoice_date: day(invoice.invoice_date) });
      entries.push({ ...doc, ...e });
    }
  }

  const open = payments.filter((p) => p.amount !== null);
  for (const p of payments) if (p.amount === null) skipped.push({ type: 'payment', id: p.id, number: p.number, reason: 'currency' });

  let unmarked = 0;
  const foreignInput = [];
  for (const e of expenses) {
    const date = day(e.expense_date);
    if (!within(date) || e.category === VAT_PAYMENT) continue;
    const number = e.document_number || e.vendor || String(e.id);
    if (!e.vat_case && statesReverseCharge(e)) unmarked++;
    const own = converted(e, company.currency);
    if (!own) {
      if (Number(e.tax_amount) || e.vat_case) skipped.push({ type: 'expense', id: e.id, number, reason: 'currency' });
      continue;
    }
    const lines = expenseEntries(company, own);
    // Only German VAT is input tax; a bill in francs or dollars can show that of another country
    if (own !== e && lines.some((x) => x.code === '66')) foreignInput.push(number);
    for (const x of lines) entries.push({ type: 'expense', id: e.id, number: e.document_number || '', name: e.vendor || '', date, ...x });
  }

  const sums = new Map();
  for (const e of entries) {
    const s = sums.get(e.code) || { net: 0, tax: 0 };
    sums.set(e.code, { net: round(s.net + (e.net || 0)), tax: round(s.tax + e.tax) });
  }
  // Entries that cancel each other out leave no line
  const filled = (code) => { const s = sums.get(code); return !!s && (s.net !== 0 || s.tax !== 0); };
  const rows = CODES.filter((c) => filled(c.code)).map(({ code, line, section, rate, tax_code }) => {
    const { net, tax } = sums.get(code);
    // `+ 0` turns -0 into 0
    const base = section === 'input' ? null : Math.trunc(net) + 0;
    return { code, line, section, base, net: base === null ? null : net, tax_code: tax_code || null, tax: rate ? round((base * rate) / 100) : section === 'input' || tax_code ? tax : null };
  });
  const add = (list) => round(list.reduce((s, r) => s + (r.tax || 0), 0));
  const outputTax = add(rows.filter((r) => r.section !== 'input'));
  const inputTax = add(rows.filter((r) => r.section === 'input'));
  const unclear = entries.filter((e) => e.code === UNCLEAR);
  entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    period: period.period,
    from,
    to,
    form: { year: period.year, source: FORMS[period.year] },
    locked: periodLocked(company, to),
    method: vatMethod(company, from, to),
    rows,
    totals: { output_tax: outputTax, output_tax_line: OUTPUT_TAX_LINE, input_tax: inputTax, payable: round(outputTax - inputTax), payable_code: PAYABLE.code, payable_line: PAYABLE.line },
    notices: {
      unclear_zero: { net: round(unclear.reduce((s, e) => s + e.net, 0)), numbers: [...new Set(unclear.map((e) => e.number))] },
      open_payments: { count: open.length, total: round(open.reduce((s, p) => s + Number(p.amount), 0)) },
      invoiced_later: [...lateInvoices.values()],
      earlier_periods: earlier,
      credits_not_paid_out: unpaidCredits,
      legacy: { count: legacy.length, numbers: legacy.slice(0, 10) },
      reverse_charge_unmarked: unmarked,
      foreign_input_tax: foreignInput,
      small_business: isSmallBusiness(company, from) || isSmallBusiness(company, to),
    },
    skipped,
    entries,
  };
}

/** Payments on the document `alias`, by date. */
const paymentsOf = (alias) => `COALESCE((SELECT json_agg(json_build_object('payment_date', p.payment_date, 'amount', p.amount, 'cash_discount', p.cash_discount, 'created_at', p.created_at::text)
                   ORDER BY p.payment_date, p.id)
          FROM payments p WHERE p.invoice_id=${alias}.id AND p.company_id=i.company_id), '[]'::json)`;
/** Dunning fees in the document `alias`. */
const feesOf = (alias) => `COALESCE((SELECT SUM(ii.line_total) FROM invoice_items ii WHERE ii.invoice_id=${alias}.id AND ${DUNNING_FEE_ITEM}), 0)`;

/**
 * Did anything happen in a period to the invoice `o` of the credit note `i` or to one of its credit notes? Each of them can move the day on which
 * another one counts. Four parameters: the period twice.
 */
const CREDIT_MOVED = `(i.invoice_type='credit' AND EXISTS (SELECT 1 FROM invoices d WHERE d.company_id=i.company_id AND (d.id=o.id OR d.credit_for_invoice_id=o.id)
           AND (d.invoice_date BETWEEN ? AND ? OR EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id=d.id AND p.company_id=i.company_id AND p.payment_date BETWEEN ? AND ?))))`;

/**
 * Invoices `i` with items and payments, for a deposit its final invoice, for a credit note the invoice it corrects, with the payments on that
 * and its other issued credit notes.
 */
const INVOICES = `SELECT i.id, i.number, i.invoice_type, i.is_deposit, i.invoice_date, i.service_from, i.service_to, i.exchange_rate, i.discount_total, i.total,
         i.currency, i.tax_mode, i.is_legacy, i.legacy_paid, i.legacy_since, c.name AS client_name, c.vat_number AS client_vat_number, c.country AS client_country,
         CASE WHEN f.id IS NOT NULL THEN json_build_object('invoice_date', f.invoice_date, 'service_from', f.service_from, 'service_to', f.service_to) END AS final,
         CASE WHEN o.id IS NOT NULL THEN json_build_object('invoice_date', o.invoice_date, 'is_deposit', o.is_deposit, 'id', o.id, 'currency', o.currency,
                   'exchange_rate', o.exchange_rate, 'total', o.total, 'fees', ${feesOf('o')}, 'is_legacy', o.is_legacy, 'legacy_paid', o.legacy_paid,
                   'payments', ${paymentsOf('o')}, 'credits', COALESCE((
                     SELECT json_agg(json_build_object('id', x.id, 'invoice_date', x.invoice_date, 'currency', x.currency, 'exchange_rate', x.exchange_rate,
                       'total', x.total, 'fees', ${feesOf('x')}, 'payments', ${paymentsOf('x')}) ORDER BY x.id)
                     FROM invoices x WHERE x.company_id=i.company_id AND x.credit_for_invoice_id=o.id AND x.id<>i.id AND x.invoice_type='credit'
                       AND x.status NOT IN ('draft','cancelled')), '[]'::json), 'final',
                   CASE WHEN fo.id IS NOT NULL THEN json_build_object('invoice_date', fo.invoice_date, 'service_from', fo.service_from, 'service_to', fo.service_to) END) END AS credit_for,
         COALESCE((SELECT json_agg(json_build_object('line_total', ii.line_total, 'tax_rate', ii.tax_rate,
                   'deposit_invoice_id', ii.deposit_invoice_id, 'discount_exempt', ii.discount_exempt) ORDER BY ii.sort_order, ii.id)
          FROM invoice_items ii WHERE ii.invoice_id=i.id), '[]'::json) AS items,
         ${paymentsOf('i')} AS payments
  FROM invoices i
  LEFT JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
  LEFT JOIN invoices f ON f.id=i.deposit_applied_to AND f.company_id=i.company_id AND f.status NOT IN ('draft','cancelled')
  LEFT JOIN invoices o ON o.id=i.credit_for_invoice_id AND o.company_id=i.company_id
  LEFT JOIN invoices fo ON fo.id=o.deposit_applied_to AND fo.company_id=o.company_id AND fo.status NOT IN ('draft','cancelled')`;

/** Loads the documents that can matter for the period and builds the return. */
async function vatReturn(company, value) {
  if ((company.currency || 'EUR') !== 'EUR') throw Object.assign(new Error('The advance VAT return needs the euro as the currency of the company.'), { status: 409 });
  const period = returnPeriod(value);
  const { from, to } = period;
  // Invoice, items and payments in one statement: an edit saved in between must not mix old and new amounts.
  // An intra-Community supply can be declared up to the end of the following month, hence the 62 days
  const invoices = await db.all(
    `${INVOICES}
     WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled') AND COALESCE(i.invoice_type,'invoice') <> 'proforma'
       AND (i.invoice_date BETWEEN ? AND ?
         OR COALESCE(i.service_to, i.service_from, i.invoice_date) BETWEEN ? AND ?
         OR COALESCE(f.service_to, f.service_from, f.invoice_date) BETWEEN ? AND ?
         OR COALESCE(fo.service_to, fo.service_from, fo.invoice_date) BETWEEN ? AND ?
         OR EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.company_id=i.company_id AND p.payment_date BETWEEN ? AND ?)
         OR ${CREDIT_MOVED}
         OR (i.legacy_paid > 0 AND i.invoice_date <= ? AND i.legacy_since >= ?))
     ORDER BY i.invoice_date, i.id`,
    company.id, from, to, addDays(from, -62), to, addDays(from, -62), to, addDays(from, -62), to, from, to, from, to, from, to, to, from
  );
  const expenses = await db.all(
    `SELECT id, vendor, category, amount, tax_amount, expense_date, currency, base_amount, document_number, vat_case, vat_case_rate, einvoice->'lines' AS einvoice_lines, einvoice->'taxes' AS einvoice_taxes
     FROM expenses WHERE company_id=? AND expense_date BETWEEN ? AND ? ORDER BY expense_date, id`,
    company.id, from, to
  );
  const payments = await db.all(
    `SELECT p.id, COALESCE(i.number, p.number) AS number, ${RECEIPT} AS amount FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
     WHERE p.company_id=? AND p.payment_date BETWEEN ? AND ?
       AND (i.id IS NULL OR i.status IN ('draft','cancelled') OR i.invoice_type='proforma')`,
    company.id, from, to
  );
  return buildReturn(company, period, { invoices, expenses, payments });
}

/**
 * Does VAT of this invoice fall on a day that `within` refuses, because the date of supply counts? Uses the entries of the
 * return, so money received before the supply and EU supplies follow the same rule. Receipts and cash discounts are left
 * out: they always go by payment. A small business has no VAT.
 */
function taxedElsewhere(company, invoice, within) {
  if (invoice.tax_mode === 'small_business') return false;
  const byPayment = onReceipts(company, supplyDay(invoice));
  const payments = invoice.payments.map((p) => ({ ...p, cash_discount: 0 }));
  return invoiceEntries(company, { ...invoice, payments }).some((e) => !e.reason && (!byPayment || BY_SUPPLY.includes(e.code || '')) && !within(e.date));
}

/**
 * Invoices whose date and VAT lie in different periods because of the date of supply, for reports that go by invoice date.
 * Without credit notes (`creditsTaxedElsewhere()`) and deposits (the payment counts).
 * `monthly`: invoices of the period with VAT in another month. Otherwise `issued` tells on which side of the period they are:
 * true = issued in it, taxed outside; false = the other way round.
 */
async function invoicesTaxedElsewhere(company, from, to, { monthly = false } = {}) {
  const supply = 'COALESCE(i.service_to, i.service_from)';
  const rows = await db.all(
    `${INVOICES}
     WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled') AND COALESCE(i.invoice_type,'invoice') NOT IN ('proforma','credit')
       AND i.is_deposit IS NOT TRUE AND NOT i.is_legacy AND i.service_from IS NOT NULL
       AND ${monthly
    ? `i.invoice_date BETWEEN ? AND ? AND date_trunc('month', i.invoice_date) <> date_trunc('month', ${supply})`
    : `(i.invoice_date BETWEEN ? AND ?) <> (${supply} BETWEEN ? AND ?)`}
     ORDER BY i.invoice_date DESC, i.id DESC`,
    company.id, from, to, ...(monthly ? [] : [from, to])
  );
  const inPeriod = (date) => date >= from && date <= to;
  return rows.map((r) => ({ invoice: r, issued: inPeriod(day(r.invoice_date)) })).filter(({ invoice, issued }) => {
    if (monthly) return taxedElsewhere(company, invoice, (date) => date.slice(0, 7) === day(invoice.invoice_date).slice(0, 7));
    return taxedElsewhere(company, invoice, (date) => inPeriod(date) === issued);
  }).map(({ invoice, issued }) => ({ id: invoice.id, number: invoice.number, issued }));
}

/**
 * In which periods does money move the VAT of a credit note away from the day on which it would count for an unpaid invoice (`creditDue()`)?
 * `bucket` gives the period of a day. Movements that cancel out within a period are none. Payments on receipts are left out: there all
 * VAT goes by payment.
 */
function movedTo(company, credit, bucket) {
  const sums = new Map();
  for (const e of byPaymentOnly(company, credit) ? [] : invoiceEntries(company, credit)) {
    if (e.reason || (onReceipts(company, methodDate(credit)) && !BY_SUPPLY.includes(e.code || ''))) continue;
    const key = bucket(e.date);
    const rates = sums.get(key) || new Map();
    sums.set(key, rates.set(e.rate, round((rates.get(e.rate) || 0) + e.net + e.tax)));
  }
  const home = bucket(creditDue(credit));
  return [...sums].filter(([key, rates]) => key !== home && [...rates.values()].some((v) => v !== 0)).map(([key]) => key);
}

const month = (date) => date.slice(0, 7);

/**
 * Credit notes whose VAT does not count with their own date, because the client had paid or paid later (`creditReduction()`), for the same
 * reports. `issued`: dated in the period, while a part of them counts outside it (`monthly`: in another month) or still waits for the refund.
 * Otherwise a payment in the period counts there and the date lies outside it.
 */
async function creditsTaxedElsewhere(company, from, to, { monthly = false } = {}) {
  const rows = await db.all(
    `${INVOICES}
     WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled') AND i.invoice_type='credit' AND i.tax_mode IS DISTINCT FROM 'small_business'
       AND o.id IS NOT NULL AND o.is_deposit IS NOT TRUE AND (i.invoice_date BETWEEN ? AND ?${monthly ? '' : ` OR ${CREDIT_MOVED}`})
     ORDER BY i.invoice_date DESC, i.id DESC`,
    company.id, from, to, ...(monthly ? [] : [from, to, from, to])
  );
  const inPeriod = (date) => date >= from && date <= to;
  return rows.map((credit) => ({ credit, issued: inPeriod(day(credit.invoice_date)) })).filter(({ credit, issued }) => {
    const moved = movedTo(company, credit, monthly ? month : inPeriod);
    return issued ? moved.length > 0 || waitingCredit(company, credit) > 0 : moved.includes(true);
  }).map(({ credit, issued }) => ({ id: credit.id, number: credit.number, issued }));
}

/**
 * Credit notes from before `before` that earlier versions deducted in the month of the credit note, although the invoice had been paid. For
 * the check after an update (src/updateReview.js). What the client paid after the update was not there when the figures were used.
 */
async function creditsDeductedEarly(company, before) {
  const rows = await db.all(
    `${INVOICES}
     WHERE i.company_id=? AND i.status NOT IN ('draft','cancelled') AND i.invoice_type='credit' AND o.id IS NOT NULL AND o.is_deposit IS NOT TRUE AND i.created_at < ?::timestamp
     ORDER BY i.invoice_date, i.id`,
    company.id, before
  );
  return rows.filter((r) => {
    const credit = { ...r, credit_for: { ...r.credit_for, payments: r.credit_for.payments.filter((p) => p.created_at < String(before)) } };
    return waitingCredit(company, credit) > 0 || movedTo(company, credit, month).length > 0;
  }).map((r) => ({ type: 'invoice', id: r.id, number: r.number, date: r.invoice_date }));
}

module.exports = { CODES, FORMS, UNCLEAR, buildReturn, creditsDeductedEarly, creditsTaxedElsewhere, expenseEntries, invoiceEntries, invoicesTaxedElsewhere, movedTo, returnPeriod, taxedElsewhere, vatMethod, vatReturn, waitingCredit };
