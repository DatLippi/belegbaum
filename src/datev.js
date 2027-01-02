'use strict';

/**
 * DATEV booking batch ("Buchungsstapel", EXTF header 700, category 21, format version 13).
 *
 * Sources:
 * - Format: https://developer.datev.de/de/file-formats/details/datev-format/format-description/booking-batch, header and
 *   character set on the pages next to it (read 2026-12-28)
 * - Accounts: DATEV charts SKR 03 (Art.-Nr. 11174) and SKR 04 (Art.-Nr. 11175), edition 2026-01-01
 * - Cash discounts granted (DISCOUNT_ACCOUNTS): the same charts
 * - 8192/4184 (small business, § 19 UStG): new in both charts for 2025, replaces 8195/4185
 * - Tax keys 8 and 9 (input tax 7 % and 19 %): DATEV tax key table SKR03/SKR04, document 0907049
 *
 * The fields "Leistungsdatum" and "Datum Zuord. Steuerperiode" stay empty: DATEV wants the first only together with the second
 * and only as agreed with the tax adviser. Invoices that would need them are named (`checkBatch()`).
 *
 * An invoice taken over from another program (ADR-0018) was posted there and is not in the batch. What happens to it here is: a cash
 * discount, a credit note and a dunning fee.
 *
 * Every booking carries the gross amount. DATEV splits off the VAT itself: for revenue through the automatic account
 * (e.g. 8400 = 19 %), for expenses through the tax key. A separate VAT line would post the tax twice.
 */
const db = require('./db');
const { FEE, cashDiscounts, convertedGroups, documentGroups, legacyInvoices } = require('./taxReport');
const { datevText } = require('./exports');
const { euVatId, revenueKey } = require('./revenueKey');
const { creditsTaxedElsewhere, invoicesTaxedElsewhere } = require('./vatReturn');
const { isSmallBusiness } = require('./taxMode');
const { VAT_PAYMENT } = require('./expensePayment');
const { SELF_ASSESSED } = require('./vatCase');
const { atRate, converted, rateMissing } = require('./companyCurrency');
const { BUSINESS_TZ, businessClock, businessToday, round } = require('./utils');

/** Default accounts per chart; companies.<column> overrides them. */
const ACCOUNTS = {
  datev_account_debit: { '03': '1410', '04': '1210' },
  datev_account_revenue: { '03': '8400', '04': '4400' },
  datev_account_revenue_reduced: { '03': '8300', '04': '4300' },
  datev_account_revenue_zero: { '03': '8200', '04': '4200' },
  datev_account_reverse_charge: { '03': '8337', '04': '4337' },
  datev_account_eu_services: { '03': '8336', '04': '4336' },
  datev_account_foreign_services: { '03': '8338', '04': '4338' },
  datev_account_intra_eu: { '03': '8125', '04': '4125' },
  datev_account_export: { '03': '8120', '04': '4120' },
  datev_account_small_business: { '03': '8192', '04': '4184' },
  datev_account_expense: { '03': '4900', '04': '6300' },
  datev_account_payables: { '03': '1610', '04': '3310' },
};
/**
 * "Gewährte Skonti": one account per revenue account. They are fixed, because DATEV corrects the VAT through their
 * automatic function (8736/4736 = 19 %, 8731/4731 = 7 %). 8730/4730 has no VAT.
 */
const DISCOUNT_ACCOUNTS = {
  datev_account_revenue: { '03': '8736', '04': '4736' },
  datev_account_revenue_reduced: { '03': '8731', '04': '4731' },
  datev_account_reverse_charge: { '03': '8741', '04': '4741' },
  datev_account_eu_services: { '03': '8742', '04': '4742' },
  datev_account_intra_eu: { '03': '8743', '04': '4743' },
};
const DISCOUNT_ACCOUNT_NO_VAT = { '03': '8730', '04': '4730' };
const CHARTS = ['03', '04'];
/** These two may also be personal accounts, which are one digit longer than general ledger accounts. */
const MAY_BE_PERSONAL = ['datev_account_debit', 'datev_account_payables'];

const isAccount = (key, v) => (MAY_BE_PERSONAL.includes(key) ? /^(?!0+$)\d{4,9}$/ : /^(?!0+$)\d{4,8}$/).test(String(v));

const numbered = (n, make) => Array.from({ length: n }, (_, i) => make(i + 1)).flat();

/** Column names as in the sample file that DATEV publishes with the format. */
const COLUMNS = [
  'Umsatz (ohne Soll/Haben-Kz)', 'Soll/Haben-Kennzeichen', 'WKZ Umsatz', 'Kurs', 'Basis-Umsatz', 'WKZ Basis-Umsatz', 'Konto',
  'Gegenkonto (ohne BU-Schlüssel)', 'BU-Schlüssel', 'Belegdatum', 'Belegfeld 1', 'Belegfeld 2', 'Skonto', 'Buchungstext',
  'Postensperre', 'Diverse Adressnummer', 'Geschäftspartnerbank', 'Sachverhalt', 'Zinssperre', 'Beleglink',
  ...numbered(8, (i) => [`Beleginfo - Art ${i}`, `Beleginfo - Inhalt ${i}`]),
  'KOST1 - Kostenstelle', 'KOST2 - Kostenstelle', 'Kost-Menge', 'EU-Land u. UStID (Bestimmung)', 'EU-Steuersatz (Bestimmung)',
  'Abw. Versteuerungsart', 'Sachverhalt L+L', 'Funktionsergänzung L+L', 'BU 49 Hauptfunktionstyp', 'BU 49 Hauptfunktionsnummer',
  'BU 49 Funktionsergänzung',
  ...numbered(20, (i) => [`Zusatzinformation - Art ${i}`, `Zusatzinformation- Inhalt ${i}`]),
  'Stück', 'Gewicht', 'Zahlweise', 'Forderungsart', 'Veranlagungsjahr', 'Zugeordnete Fälligkeit', 'Skontotyp', 'Auftragsnummer',
  'Buchungstyp', 'USt-Schlüssel (Anzahlungen)', 'EU-Land (Anzahlungen)', 'Sachverhalt L+L (Anzahlungen)',
  'EU-Steuersatz (Anzahlungen)', 'Erlöskonto (Anzahlungen)', 'Herkunft-Kz', 'Buchungs GUID', 'KOST-Datum', 'SEPA-Mandatsreferenz',
  'Skontosperre', 'Gesellschaftername', 'Beteiligtennummer', 'Identifikationsnummer', 'Zeichnernummer', 'Postensperre bis',
  'Bezeichnung SoBil-Sachverhalt', 'Kennzeichen SoBil-Buchung', 'Festschreibung', 'Leistungsdatum', 'Datum Zuord. Steuerperiode',
  'Fälligkeit', 'Generalumkehr (GU)', 'Steuersatz', 'Land', 'Abrechnungsreferenz', 'BVV-Position', 'EU-Land u. UStID (Ursprung)',
  'EU-Steuersatz (Ursprung)', 'Abw. Skontokonto',
];

const quoted = (s) => `"${s}"`;
/** Text field without control characters and quotation marks, cut to the length that DATEV allows. */
// eslint-disable-next-line no-control-regex
const text = (v, max) => quoted(datevText(String(v ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ')).replace(/ {2,}/g, ' ').trim().slice(0, max));
/** Document number: DATEV allows only letters without umlauts, digits and $ & % * + - / (at most 36). */
const documentField = (v) => quoted(String(v ?? '').trim().replace(/[^A-Za-z0-9$&%*+\-/]+/g, '-').slice(0, 36));
const amount = (n) => Math.abs(n).toFixed(2).replace('.', ',');
const compact = (iso) => iso.replace(/-/g, '');

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const isDate = (s) => /^20\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

/**
 * Period of the batch. The booking lines contain only day and month; DATEV takes the year from the header. A batch must
 * therefore stay within one year (financial year = calendar year).
 */
function batchPeriod({ from = '', to = '' } = {}) {
  for (const d of [from, to]) if (d && !(typeof d === 'string' && isDate(d))) throw badRequest('Invalid date (format: YYYY-MM-DD).');
  const year = (from || to || businessToday()).slice(0, 4);
  const period = { from: from || `${year}-01-01`, to: to || `${year}-12-31` };
  if (period.from > period.to) throw badRequest('The start of the period is after its end.');
  if (period.to.slice(0, 4) !== year) throw badRequest('A DATEV export covers at most one calendar year. Please export each year separately.');
  return period;
}

/** Accounts of the company, all general ledger accounts filled up to one length (DATEV: 8400 = 84000 with five digits). */
function accountsOf(company) {
  const chart = CHARTS.includes(company.datev_chart) ? company.datev_chart : '03';
  const own = (key) => String(company[key] || '').trim();
  const ledger = Object.keys(ACCOUNTS).filter((key) => !MAY_BE_PERSONAL.includes(key));
  // A personal account has exactly one digit more than the ledger accounts, so it sets the length too
  const length = Math.min(8, Math.max(4, ...ledger.map((key) => own(key).length), ...MAY_BE_PERSONAL.map((key) => own(key).length - 1)));
  const accounts = Object.fromEntries(Object.entries(ACCOUNTS).map(([key, defaults]) => [key, (own(key) || defaults[chart]).padEnd(length, '0')]));
  return { chart, length, accounts };
}

/** Accounts whose bookings carry the VAT ID of the client. */
const NEEDS_VAT_ID = ['datev_account_eu_services', 'datev_account_intra_eu'];

/**
 * Bookings of an invoice: receivables to revenue, one gross amount per account in the company currency. A dunning fee is
 * no supply: it goes to the account for 0 %, not to the one for tax-free supplies abroad or for a small business.
 * The rounding difference between the rates and the invoice total goes to the largest amount, so that receivables match
 * the document. Returns `{ reason }` when the invoice cannot be posted.
 */
function invoiceBookings(invoice, items, accounts, currency = 'EUR') {
  // The API stores 1 when no rate was given: a foreign amount would be posted as if it were the company currency
  if (rateMissing(currency, invoice.currency, invoice.exchange_rate)) return { reason: 'currency' };
  const groups = convertedGroups(invoice, items);
  const parts = [];
  for (const [rate, g] of groups) {
    const target = rate === FEE ? { key: 'datev_account_revenue_zero' } : revenueKey(invoice, Number(rate));
    const gross = round(g.net + g.tax);
    const same = target.key && parts.find((p) => p.key === target.key);
    if (same) same.gross = round(same.gross + gross);
    else parts.push({ ...target, gross });
  }
  const blocked = parts.find((p) => p.reason && p.gross);
  if (blocked) return { reason: blocked.reason };
  // A cent per rate is rounding; more means that total and items do not belong together. Compared before the conversion, which spreads
  // any difference over the rates
  const own = documentGroups(invoice, items);
  const sum = [...own.groups.values()].reduce((s, g) => s + g.net + g.tax, 0) / own.factor;
  if (Math.abs(Number(invoice.total) - sum) > 0.01 * (parts.length + 1) + 0.001) return { reason: 'total' };
  const total = atRate(invoice.total, Number(invoice.exchange_rate) * (invoice.invoice_type === 'credit' ? -1 : 1));
  const difference = round(total - parts.reduce((s, p) => s + p.gross, 0));
  if (difference && parts.length) parts.reduce((a, b) => (Math.abs(b.gross) > Math.abs(a.gross) ? b : a)).gross += difference;
  return {
    bookings: parts.map((p) => ({
      gross: round(p.gross),
      account: accounts.datev_account_debit,
      contra: accounts[p.key],
      key: '',
      date: invoice.invoice_date,
      document: invoice.number,
      text: invoice.client_name,
      vatId: NEEDS_VAT_ID.includes(p.key) ? euVatId(invoice.client_vat_number) : '',
    })).filter((b) => b.gross),
  };
}

/**
 * Bookings of a cash discount taken with a payment: "Gewährte Skonti" to receivables on the day of the payment, one gross
 * amount per tax rate. The payment itself is not part of the batch.
 */
function discountBookings(discount, { chart, length, accounts }, currency = 'EUR') {
  if (rateMissing(currency, discount.currency, discount.exchange_rate)) return { reason: 'currency' };
  const parts = discount.parts.map((p) => ({ ...revenueKey(discount, Number(p.rate)), gross: round(p.net + p.tax) })).filter((p) => p.gross);
  const blocked = parts.find((p) => p.reason);
  if (blocked) return { reason: blocked.reason };
  return {
    bookings: parts.map((p) => ({
      gross: -p.gross,
      account: accounts.datev_account_debit,
      contra: (DISCOUNT_ACCOUNTS[p.key] || DISCOUNT_ACCOUNT_NO_VAT)[chart].padEnd(length, '0'),
      key: '',
      date: discount.payment_date,
      document: discount.invoice_number,
      text: `Skonto ${discount.client_name}`,
      vatId: NEEDS_VAT_ID.includes(p.key) ? euVatId(discount.client_vat_number) : '',
    })),
  };
}

/** Dunning fees on legacy invoices by the day of the reminder. On all other invoices the fee is part of the invoice booking. */
async function legacyFees(companyId, from, to) {
  return db.all(
    `SELECT * FROM (
       SELECT r.id, r.fee, (r.sent_at AT TIME ZONE current_setting('TimeZone') AT TIME ZONE ?)::date AS date,
              i.id AS invoice_id, i.number, i.currency, i.exchange_rate, c.name AS client_name
       FROM invoice_reminders r JOIN invoices i ON i.id=r.invoice_id AND i.company_id=r.company_id
       JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
       WHERE r.company_id=? AND r.fee > 0 AND i.is_legacy AND i.status <> 'cancelled') f
     WHERE date BETWEEN ? AND ? ORDER BY date, id`,
    BUSINESS_TZ, companyId, from, to
  );
}

/** Booking of such a fee: receivables to the account for 0 %, like the fee on an own invoice. */
function feeBooking(fee, accounts, currency = 'EUR') {
  if (rateMissing(currency, fee.currency, fee.exchange_rate)) return { reason: 'currency' };
  return {
    bookings: [{
      gross: atRate(fee.fee, fee.exchange_rate), account: accounts.datev_account_debit, contra: accounts.datev_account_revenue_zero,
      key: '', date: fee.date, document: fee.number, text: `Mahngebühr ${fee.client_name}`, vatId: '',
    }],
  };
}

/**
 * Bookings of an expense: expense to payables. The expense stores only gross and tax, not the rate: if the tax fits 19 %
 * or 7 %, the whole amount gets that key. Otherwise (several rates on one receipt) the part that yields exactly this tax
 * at 19 % gets the key and the rest none, so that input tax and total are right. `review: 'split'` asks the user to check
 * this: foreign VAT below 19 % looks the same and is not German input tax.
 * VAT that the company owes as the recipient or paid at import (`vat_case`) needs tax keys or accounts that Belegbaum does not
 * set: the first goes without a key and is named for review, the second is left out.
 * A small business (§ 19 UStG) cannot deduct input tax (§ 15 (2) UStG): the whole amount without a key.
 */
function expenseBookings(stored, accounts, currency, smallBusiness = false) {
  const expense = converted(stored, currency);
  if (!expense) return { reason: 'currency' };
  // A tax payment is no cost; the tax adviser posts it from the advance VAT return
  if (expense.category === VAT_PAYMENT) return { reason: 'vat_payment' };
  if (expense.vat_case === 'import_vat') return { reason: 'import_vat' };
  const gross = Number(expense.amount);
  const tax = Number(expense.tax_amount);
  const base = {
    account: accounts.datev_account_payables,
    contra: accounts.datev_account_expense,
    date: expense.expense_date,
    document: expense.document_number || `AUS${expense.id}`,
    text: [expense.vendor, expense.category].filter(Boolean).join(', ') || 'Ausgabe',
    vatId: '',
  };
  // Payables are credited: the sign is the other way round than for receivables
  const booking = (value, key) => ({ ...base, gross: round(-value), key });
  if (gross && SELF_ASSESSED.includes(expense.vat_case)) return { bookings: [booking(gross, '')], review: 'recipient_owes' };
  if (!tax || smallBusiness) return { bookings: [booking(gross, '')].filter((b) => b.gross) };
  const fits = (rate) => Math.abs((gross * rate) / (100 + rate) - tax) < 0.015;
  if (fits(19)) return { bookings: [booking(gross, '9')] };
  if (fits(7)) return { bookings: [booking(gross, '8')] };
  const at19 = round((tax * 119) / 19);
  // Rounding per item can exceed 19 % by a few cents
  if (Math.abs((gross * 19) / 119 - tax) <= 0.05 && Math.sign(tax) === Math.sign(gross)) return { bookings: [booking(gross, '9')] };
  // More tax than 19 % or a different sign: foreign VAT or a typing error
  if (Math.sign(at19) !== Math.sign(gross) || Math.abs(at19) > Math.abs(gross)) return { reason: 'tax_rate' };
  return { bookings: [booking(at19, '9'), booking(gross - at19, '')], review: 'split' };
}

/** One line with all 125 fields; empty fields stay empty. */
function bookingLine(b) {
  const fields = Array(COLUMNS.length).fill('');
  const set = (name, value) => { fields[COLUMNS.indexOf(name)] = value; };
  const [, month, day] = String(b.date).slice(0, 10).split('-');
  set('Umsatz (ohne Soll/Haben-Kz)', amount(b.gross));
  set('Soll/Haben-Kennzeichen', quoted(b.gross > 0 ? 'S' : 'H'));
  set('Konto', b.account);
  set('Gegenkonto (ohne BU-Schlüssel)', b.contra);
  if (b.key) set('BU-Schlüssel', quoted(b.key));
  set('Belegdatum', day + month);
  set('Belegfeld 1', documentField(b.document));
  set('Buchungstext', text(b.text, 60));
  if (b.vatId) set('EU-Land u. UStID (Bestimmung)', quoted(b.vatId));
  // 0 = not finalised: the tax adviser can still correct the batch. Empty would finalise it.
  set('Festschreibung', '0');
  return fields.join(';');
}

function headerLine(company, period, { chart, length }) {
  const c = businessClock();
  const milliseconds = String(new Date().getMilliseconds()).padStart(3, '0');
  const digits = (v) => String(v || '').replace(/\D/g, '');
  return [
    '"EXTF"', '700', '21', '"Buchungsstapel"', '13', `${c.year}${c.month}${c.day}${c.hour}${c.minute}${c.second}${milliseconds}`, '',
    '"BB"', '"Belegbaum"', '""', digits(company.datev_consultant_number), digits(company.datev_client_number),
    `${period.from.slice(0, 4)}0101`, String(length), compact(period.from), compact(period.to),
    quoted(`Belegbaum ${period.from.slice(0, 7)} - ${period.to.slice(0, 7)}`), '""', '1', '0', '0',
    quoted(company.currency || 'EUR'), '', '""', '', '', quoted(chart), '', '', '""', '""',
  ].join(';');
}

/**
 * Bookings of the period and the documents that cannot be posted: `skipped` with `type`, `id`, `number` and `reason`
 * (`tax_rate` no DATEV account for the rate, `currency` foreign currency without a rate or converted amount, `vat_id` EU client without a VAT ID,
 * `country` unknown country of the client, `vat_payment` VAT paid to the tax office, `import_vat` import VAT, `total` items do not add up to the total). `review` lists posted documents that the user should check, in the same form. Only issued invoices; no drafts, cancelled or pro forma invoices.
 */
async function collect(company, query) {
  const period = batchPeriod(query);
  const settings = accountsOf(company);
  // Invoice and items in one statement: an edit saved in between must not mix old and new amounts
  const rows = await db.all(
    `SELECT i.id, i.number, i.invoice_date, i.invoice_type, i.exchange_rate, i.discount_total, i.total, i.tax_mode, i.currency,
            c.name AS client_name, c.vat_number AS client_vat_number, c.country AS client_country,
            ii.id AS item_id, ii.tax_rate, ii.line_total, ii.deposit_invoice_id, ii.discount_exempt
     FROM invoices i JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
     LEFT JOIN invoice_items ii ON ii.invoice_id=i.id
     WHERE i.company_id=? AND i.status NOT IN ('cancelled','draft') AND COALESCE(i.invoice_type,'invoice') <> 'proforma' AND NOT i.is_legacy
       AND i.invoice_date BETWEEN ? AND ?
     ORDER BY i.invoice_date, i.id, ii.sort_order, ii.id`,
    company.id, period.from, period.to
  );
  const expenses = await db.all(
    `SELECT id, vendor, category, amount, tax_amount, expense_date, currency, base_amount, document_number, vat_case FROM expenses
     WHERE company_id=? AND expense_date BETWEEN ? AND ? ORDER BY expense_date, id`,
    company.id, period.from, period.to
  );
  const invoices = new Map();
  for (const r of rows) {
    if (!invoices.has(r.id)) invoices.set(r.id, { invoice: r, items: [] });
    if (r.item_id) invoices.get(r.id).items.push(r);
  }

  const bookings = [];
  const skipped = [];
  const review = [];
  const add = (type, id, number, result) => {
    if (result.reason) skipped.push({ type, id, number, reason: result.reason });
    else bookings.push(...result.bookings);
    if (result.review) review.push({ type, id, number, reason: result.review });
  };
  const currency = company.currency || 'EUR';
  for (const { invoice, items } of invoices.values()) {
    add('invoice', invoice.id, invoice.number, invoiceBookings(invoice, items, settings.accounts, currency));
  }
  for (const d of await cashDiscounts(company.id, period.from, period.to)) add('payment', d.id, d.number, discountBookings(d, settings, currency));
  for (const f of await legacyFees(company.id, period.from, period.to)) add('invoice', f.invoice_id, f.number, feeBooking(f, settings.accounts, currency));
  for (const e of expenses) add('expense', e.id, e.document_number || e.vendor || `AUS${e.id}`, expenseBookings(e, settings.accounts, currency, isSmallBusiness(company, e.expense_date)));
  return { period, settings, bookings, skipped, review };
}

/** The file: header, column names, bookings; UTF-8 with BOM, which DATEV reads besides Windows-1252. */
async function bookingBatch(company, query = {}) {
  const { period, settings, bookings } = await collect(company, query);
  const lines = [headerLine(company, period, settings), COLUMNS.join(';'), ...bookings.map(bookingLine)];
  return { filename: `EXTF_Buchungsstapel_${period.from}_${period.to}.csv`, content: '\ufeff' + lines.join('\r\n') + '\r\n' };
}

/** What the file for the period contains and what is missing, for the notice in the interface. */
async function checkBatch(company, query = {}) {
  const { period, bookings, skipped, review } = await collect(company, query);
  const missing = new Set(skipped.filter((s) => s.type === 'invoice').map((s) => s.id));
  // The batch contains only the invoice date, but the VAT may belong to the month of the supply
  for (const { id, number } of await invoicesTaxedElsewhere(company, period.from, period.to, { monthly: true })) {
    if (!missing.has(id)) review.push({ type: 'invoice', id, number, reason: 'service_month' });
  }
  for (const { id, number } of await creditsTaxedElsewhere(company, period.from, period.to, { monthly: true })) {
    if (!missing.has(id)) review.push({ type: 'invoice', id, number, reason: 'refund_month' });
  }
  const consultant = Number(company.datev_consultant_number);
  const client = Number(company.datev_client_number);
  return {
    ...period,
    bookings: bookings.length,
    skipped,
    review,
    legacy: await legacyInvoices(company.id, period.from, period.to),
    // Ranges from the description of the header, fields 11 and 12
    numbers_missing: !(consultant >= 1001 && consultant <= 9999999 && client >= 1 && client <= 99999),
  };
}

module.exports = { ACCOUNTS, CHARTS, COLUMNS, accountsOf, isAccount, batchPeriod, bookingLine, bookingBatch, checkBatch, discountBookings, expenseBookings, headerLine, invoiceBookings, revenueKey };
