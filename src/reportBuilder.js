'use strict';

/**
 * Report builder: translates a JSON definition into parameterised SQL.
 *
 * Security principles:
 * - Fields, operators, aggregations and periods come only from the fixed whitelists below
 *   (`ENTITIES`, `OPS_BY_TYPE`, `FUNCS`, `PERIODS`). Only constants from these tables get into
 *   the SQL text – never characters from user input.
 * - All values (filter, period, limit) are bound only as `?` parameters.
 * - Every query enforces `company_id = ?`; joined tables are additionally restricted to the same
 *   company.
 * - Hard limits: max. 5000 rows, 3 groupings, 20 filters, 10 metrics, 20 columns.
 *
 * Sign convention (invoices): credit notes (`invoice_type = 'credit'`) are stored as positive values in the
 * database and are evaluated with a **negative sign** in all money fields.
 * Amounts are in the company currency (amount × exchange rate of the document, for expenses the converted amount). Documents without
 * a rate have no amount (NULL), and the result names them in `skipped`. Quotes have no rate and stay in the document currency.
 *
 * `exclude_drafts` (default `true`) excludes drafts, cancelled and pro forma invoices for invoices,
 * and drafts for quotes. It has no effect on payments, expenses and times.
 */

const { INV_SIGN, NOT_LEGACY, RECEIPT, invMoney } = require('./invoiceAmounts');
const { EXPENSE_AMOUNT, EXPENSE_NO_RATE, EXPENSE_TAX, INVOICE_NO_RATE } = require('./companyCurrency');
const db = require('./db');
const { round } = require('./utils');

const MAX_ROWS = 5000;
const DEFAULT_ROWS = 1000;
const MAX_GROUPS = 3;
const MAX_FILTERS = 20;
const MAX_METRICS = 10;
const MAX_COLUMNS = 20;
const MAX_IN_VALUES = 50;
const MAX_TEXT = 200;

const ENTITY_KEYS = ['invoices', 'invoice_items', 'quotes', 'payments', 'expenses', 'time_entries'];
const OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'between', 'is_null'];
const FUNCS = ['count', 'sum', 'avg', 'min', 'max'];

/** Periods for grouping by date: format patterns for `to_char` (constants, never user input). */
const PERIODS = {
  year: { label: 'Jahr', fmt: 'YYYY' },
  quarter: { label: 'Quartal', fmt: 'YYYY-"Q"Q' },
  month: { label: 'Monat', fmt: 'YYYY-MM' },
};

const OP_LABEL = {
  eq: 'ist gleich',
  neq: 'ist ungleich',
  gt: 'größer als',
  gte: 'größer oder gleich',
  lt: 'kleiner als',
  lte: 'kleiner oder gleich',
  contains: 'enthält',
  in: 'ist einer von',
  between: 'zwischen',
  is_null: 'ist leer',
};
const FUNC_LABEL = { count: 'Anzahl', sum: 'Summe', avg: 'Durchschnitt', min: 'Minimum', max: 'Maximum' };

/** English labels for users with `users.locale = 'en'` (fields per key, across entities). */
const EN = {
  entities: {
    invoices: 'Invoices', invoice_items: 'Invoice line items', quotes: 'Quotes', payments: 'Payments', expenses: 'Expenses', time_entries: 'Time entries',
  },
  notes: {
    invoices: 'Credit notes count as negative; amounts in company currency (amount × exchange rate); without a rate the amount stays empty. Invoices from another program only count if the report uses the field “Legacy invoice”.',
    invoice_items:
      'One row per invoice line item. Net = after line and pro-rata document discount (per invoice it adds up to the invoice net); ' +
      'credit notes count as negative; amounts in company currency, empty without an exchange rate. Without invoices from another program.',
    quotes: 'Amounts in document currency.',
    payments: 'A paid out credit note counts as negative; amounts in company currency (amount × exchange rate of the invoice); without a rate the amount stays empty.',
    expenses: 'Amounts in company currency; for foreign currencies the converted amount entered with the expense, otherwise empty.',
    time_entries: 'Amount = hours × hourly rate of the entry.',
  },
  fields: {
    number: 'Number', client_name: 'Client', status: 'Status', invoice_type: 'Document type', is_legacy: 'Legacy invoice', currency: 'Currency',
    invoice_date: 'Invoice date', due_date: 'Due date', subtotal: 'Net', discount_total: 'Discount', tax_total: 'VAT',
    total: 'Gross', amount_paid: 'Paid', cash_discount_taken: 'Cash discount', cash_discount: 'Cash discount', balance: 'Open', quote_date: 'Quote date', valid_until: 'Valid until',
    invoice_number: 'Invoice', method: 'Payment method', gateway: 'Provider', transaction_reference: 'Reference',
    payment_date: 'Payment date', amount: 'Amount', document_amount: 'Amount in document currency', vendor: 'Vendor', category: 'Category', notes: 'Note', billable: 'Billable',
    expense_date: 'Expense date', tax_amount: 'Input VAT', project_name: 'Project', description: 'Description',
    invoiced: 'Invoiced', entry_date: 'Date', minutes: 'Minutes', hours: 'Hours', hourly_rate: 'Hourly rate',
    product_name: 'Product', tax_rate: 'Tax rate (%)', deposit_deduction: 'Deposit deduction', quantity: 'Quantity',
    unit_price: 'Unit price', line_net: 'Net before document discount', net: 'Net', tax: 'VAT', gross: 'Gross',
  },
  ops: {
    eq: 'equals', neq: 'does not equal', gt: 'greater than', gte: 'greater than or equal', lt: 'less than',
    lte: 'less than or equal', contains: 'contains', in: 'is one of', between: 'between', is_null: 'is empty',
  },
  funcs: { count: 'Count', sum: 'Sum', avg: 'Average', min: 'Minimum', max: 'Maximum' },
  periods: { year: 'Year', quarter: 'Quarter', month: 'Month' },
};

/**
 * English field name for an error message. "Billable" stands for two German fields: `billable` of expenses is
 * "Weiterberechenbar", that of time entries "Abrechenbar" – so the message names the data source as well.
 */
const errorField = (ent, key) => (key === 'billable' && ent === ENTITIES.expenses ? 'Billable (expense)' : EN.fields[key]);

/** English labels (fields, operators, functions, periods, data sources) → German ones, for error messages. */
function labelTermsDe() {
  const map = new Map();
  for (const [ek, ent] of Object.entries(ENTITIES)) {
    map.set(EN.entities[ek], ent.label);
    for (const [key, f] of Object.entries(ent.fields)) if (EN.fields[key]) map.set(errorField(ent, key), f.label);
  }
  for (const id of OPS) map.set(EN.ops[id], OP_LABEL[id]);
  for (const id of FUNCS) map.set(EN.funcs[id], FUNC_LABEL[id]);
  for (const id of Object.keys(PERIODS)) map.set(EN.periods[id], PERIODS[id].label);
  return map;
}

/** Labels in the user's language (`en`, otherwise German). */
function labels(locale) {
  const en = locale === 'en';
  return {
    entity: (key) => (en ? EN.entities[key] : ENTITIES[key].label),
    notes: (key) => (en ? EN.notes[key] : ENTITIES[key].notes),
    field: (key, f) => (en && EN.fields[key]) || f.label,
    op: (id) => (en ? EN.ops[id] : OP_LABEL[id]),
    func: (id) => (en ? EN.funcs[id] : FUNC_LABEL[id]),
    period: (id) => (en ? EN.periods[id] : PERIODS[id].label),
  };
}

/** Allowed operators per field type. */
const OPS_BY_TYPE = {
  text: ['eq', 'neq', 'contains', 'in', 'is_null'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'is_null'],
  date: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
  bool: ['eq', 'neq'],
};

/**
 * Share of an item after the document discount – like `calculateTotals()`: the document discount is spread
 * proportionally over the regular items (stored `line_total` = after the item discount), deposit deductions and dunning
 * fees stay undiscounted. The discount base (subquery) is only determined for invoices with a document discount.
 */
const ITEM_DISCOUNT_FACTOR =
  '(CASE WHEN i.discount_total = 0 OR ii.deposit_invoice_id IS NOT NULL OR ii.discount_exempt THEN 1 ELSE COALESCE(1 - i.discount_total / NULLIF(' +
  '(SELECT SUM(x.line_total) FROM invoice_items x WHERE x.invoice_id = i.id AND x.deposit_invoice_id IS NULL AND NOT x.discount_exempt), 0), 1) END)';
/** Amount of an invoice item or payment in the company currency, NULL without an exchange rate. */
const atRate = (expr) => `(CASE WHEN ${INVOICE_NO_RATE} THEN NULL ELSE ${expr} * COALESCE(i.exchange_rate, 1) END)`;
/** Net amount of the item in the company currency (credit notes negative), after the proportional document discount. */
const ITEM_NET = atRate(`${INV_SIGN} * ii.line_total * ${ITEM_DISCOUNT_FACTOR}`);

/**
 * Field whitelist per entity.
 * `expr` = SQL expression (constant), `type` = text|number|date|bool, `unit` = money|hours|minutes.
 */
const ENTITIES = {
  invoices: {
    label: 'Rechnungen',
    from: 'invoices i LEFT JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id',
    companyCol: 'i.company_id',
    idCol: 'i.id',
    defaultDate: 'invoice_date',
    defaultMetric: 'total',
    draftFilter: "i.status NOT IN ('draft','cancelled') AND i.invoice_type <> 'proforma'",
    defaultColumns: ['number', 'client_name', 'invoice_date', 'status', 'total'],
    legacyField: 'is_legacy',
    skip: { type: 'invoice', cond: INVOICE_NO_RATE, id: 'i.id', number: 'i.number', invoice: 'i.id' },
    notes:
      'Gutschriften werden mit negativem Vorzeichen gerechnet; Beträge in Firmenwährung (Betrag × Wechselkurs), ohne Kurs bleibt der Betrag leer. Altbelege aus einem ' +
      'anderen Programm zählen nur mit, wenn der Bericht das Feld „Altbeleg“ verwendet.',
    fields: {
      number: { label: 'Nummer', type: 'text', expr: 'i.number' },
      client_name: { label: 'Kunde', type: 'text', expr: 'c.name' },
      status: { label: 'Status', type: 'text', expr: 'i.status', values: ['draft', 'sent', 'viewed', 'partial', 'paid', 'cancelled'] },
      invoice_type: { label: 'Belegart', type: 'text', expr: 'i.invoice_type', values: ['invoice', 'credit', 'proforma'] },
      is_legacy: { label: 'Altbeleg', type: 'bool', expr: 'i.is_legacy' },
      currency: { label: 'Währung', type: 'text', expr: 'i.currency' },
      invoice_date: { label: 'Rechnungsdatum', type: 'date', expr: 'i.invoice_date' },
      due_date: { label: 'Fälligkeitsdatum', type: 'date', expr: 'i.due_date' },
      subtotal: { label: 'Netto', type: 'number', unit: 'money', expr: invMoney('subtotal') },
      discount_total: { label: 'Rabatt', type: 'number', unit: 'money', expr: invMoney('discount_total') },
      tax_total: { label: 'Umsatzsteuer', type: 'number', unit: 'money', expr: invMoney('tax_total') },
      total: { label: 'Brutto', type: 'number', unit: 'money', expr: invMoney('total') },
      amount_paid: { label: 'Bezahlt', type: 'number', unit: 'money', expr: invMoney('amount_paid') },
      cash_discount_taken: { label: 'Skonto', type: 'number', unit: 'money', expr: invMoney('cash_discount_taken') },
      balance: { label: 'Offen', type: 'number', unit: 'money', expr: invMoney('balance') },
    },
  },
  invoice_items: {
    label: 'Rechnungspositionen',
    from:
      'invoice_items ii JOIN invoices i ON i.id=ii.invoice_id ' +
      'LEFT JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id ' +
      'LEFT JOIN products pd ON pd.id=ii.product_id AND pd.company_id=i.company_id',
    companyCol: 'i.company_id',
    idCol: 'ii.id',
    defaultDate: 'invoice_date',
    defaultMetric: 'net',
    draftFilter: "i.status NOT IN ('draft','cancelled') AND i.invoice_type <> 'proforma'",
    defaultColumns: ['invoice_date', 'invoice_number', 'client_name', 'product_name', 'description', 'quantity', 'net'],
    legacyField: null,
    skip: { type: 'invoice', cond: INVOICE_NO_RATE, id: 'i.id', number: 'i.number', invoice: 'i.id' },
    notes:
      'Eine Zeile je Rechnungsposition. Netto = nach Positions- und anteiligem Belegrabatt (je Rechnung ergibt die Summe das ' +
      'Rechnungsnetto); Gutschriften werden negativ gerechnet; Beträge in Firmenwährung, ohne Wechselkurs leer. Ohne Altbelege aus einem anderen Programm.',
    fields: {
      invoice_number: { label: 'Rechnung', type: 'text', expr: 'i.number' },
      client_name: { label: 'Kunde', type: 'text', expr: 'c.name' },
      status: { label: 'Status', type: 'text', expr: 'i.status', values: ['draft', 'sent', 'viewed', 'partial', 'paid', 'cancelled'] },
      invoice_type: { label: 'Belegart', type: 'text', expr: 'i.invoice_type', values: ['invoice', 'credit', 'proforma'] },
      currency: { label: 'Währung', type: 'text', expr: 'i.currency' },
      invoice_date: { label: 'Rechnungsdatum', type: 'date', expr: 'i.invoice_date' },
      product_name: { label: 'Produkt', type: 'text', expr: 'pd.name' },
      description: { label: 'Beschreibung', type: 'text', expr: 'ii.description' },
      // as text, so that it can be used for grouping ("19", "7", "0")
      tax_rate: { label: 'Steuersatz (%)', type: 'text', expr: "rtrim(to_char(ii.tax_rate, 'FM999990.999'), '.')" },
      deposit_deduction: { label: 'Anzahlungsabzug', type: 'bool', expr: '(ii.deposit_invoice_id IS NOT NULL)' },
      quantity: { label: 'Menge', type: 'number', expr: `(${INV_SIGN} * ii.quantity)` },
      unit_price: { label: 'Einzelpreis', type: 'number', unit: 'money', expr: atRate('ii.unit_price') },
      line_net: { label: 'Netto vor Belegrabatt', type: 'number', unit: 'money', expr: atRate(`${INV_SIGN} * ii.line_total`) },
      net: { label: 'Netto', type: 'number', unit: 'money', expr: ITEM_NET },
      tax: { label: 'Umsatzsteuer', type: 'number', unit: 'money', expr: `(${ITEM_NET} * ii.tax_rate / 100)` },
      gross: { label: 'Brutto', type: 'number', unit: 'money', expr: `(${ITEM_NET} * (1 + ii.tax_rate / 100))` },
    },
  },
  quotes: {
    label: 'Angebote',
    from: 'quotes qt LEFT JOIN clients c ON c.id=qt.client_id AND c.company_id=qt.company_id',
    companyCol: 'qt.company_id',
    idCol: 'qt.id',
    defaultDate: 'quote_date',
    defaultMetric: 'total',
    draftFilter: "qt.status <> 'draft'",
    defaultColumns: ['number', 'client_name', 'quote_date', 'status', 'total'],
    notes: 'Beträge in Belegwährung.',
    fields: {
      number: { label: 'Nummer', type: 'text', expr: 'qt.number' },
      client_name: { label: 'Kunde', type: 'text', expr: 'c.name' },
      status: { label: 'Status', type: 'text', expr: 'qt.status', values: ['draft', 'sent', 'approved', 'expired', 'converted'] },
      currency: { label: 'Währung', type: 'text', expr: 'qt.currency' },
      quote_date: { label: 'Angebotsdatum', type: 'date', expr: 'qt.quote_date' },
      valid_until: { label: 'Gültig bis', type: 'date', expr: 'qt.valid_until' },
      subtotal: { label: 'Netto', type: 'number', unit: 'money', expr: 'qt.subtotal' },
      discount_total: { label: 'Rabatt', type: 'number', unit: 'money', expr: 'qt.discount_total' },
      tax_total: { label: 'Umsatzsteuer', type: 'number', unit: 'money', expr: 'qt.tax_total' },
      total: { label: 'Brutto', type: 'number', unit: 'money', expr: 'qt.total' },
    },
  },
  payments: {
    label: 'Zahlungen',
    from:
      'payments p LEFT JOIN clients c ON c.id=p.client_id AND c.company_id=p.company_id ' +
      'LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id',
    companyCol: 'p.company_id',
    idCol: 'p.id',
    defaultDate: 'payment_date',
    defaultMetric: 'amount',
    draftFilter: null,
    defaultColumns: ['number', 'client_name', 'payment_date', 'method', 'amount'],
    skip: { type: 'payment', cond: INVOICE_NO_RATE, id: 'p.id', number: 'i.number', invoice: 'i.id' },
    notes: 'Eine ausgezahlte Gutschrift zählt negativ; Beträge in Firmenwährung (Betrag × Wechselkurs der Rechnung), ohne Kurs leer.',
    fields: {
      number: { label: 'Nummer', type: 'text', expr: 'p.number' },
      client_name: { label: 'Kunde', type: 'text', expr: 'c.name' },
      invoice_number: { label: 'Rechnung', type: 'text', expr: 'i.number' },
      method: { label: 'Zahlungsart', type: 'text', expr: 'p.method' },
      gateway: { label: 'Anbieter', type: 'text', expr: 'p.gateway' },
      transaction_reference: { label: 'Referenz', type: 'text', expr: 'p.transaction_reference' },
      payment_date: { label: 'Zahlungsdatum', type: 'date', expr: 'p.payment_date' },
      amount: { label: 'Betrag', type: 'number', unit: 'money', expr: RECEIPT },
      document_amount: { label: 'Betrag in Belegwährung', type: 'number', expr: `${INV_SIGN} * p.amount` },
      cash_discount: { label: 'Skonto', type: 'number', unit: 'money', expr: atRate(`${INV_SIGN} * p.cash_discount`) },
    },
  },
  expenses: {
    label: 'Ausgaben',
    from: 'expenses e LEFT JOIN clients c ON c.id=e.client_id AND c.company_id=e.company_id',
    companyCol: 'e.company_id',
    idCol: 'e.id',
    defaultDate: 'expense_date',
    defaultMetric: 'amount',
    draftFilter: null,
    defaultColumns: ['expense_date', 'vendor', 'category', 'amount'],
    skip: { type: 'expense', cond: EXPENSE_NO_RATE, id: 'e.id', number: "COALESCE(NULLIF(e.document_number,''), NULLIF(e.vendor,''), e.id::text)" },
    notes: 'Beträge in Firmenwährung; bei Fremdwährung der umgerechnete Betrag, der bei der Ausgabe eingetragen ist, sonst leer.',
    fields: {
      vendor: { label: 'Lieferant', type: 'text', expr: 'e.vendor' },
      category: { label: 'Kategorie', type: 'text', expr: "COALESCE(NULLIF(e.category,''),'Ohne Kategorie')" },
      client_name: { label: 'Kunde', type: 'text', expr: 'c.name' },
      currency: { label: 'Währung', type: 'text', expr: 'e.currency' },
      notes: { label: 'Notiz', type: 'text', expr: 'e.notes' },
      billable: { label: 'Weiterberechenbar', type: 'bool', expr: 'e.billable' },
      expense_date: { label: 'Ausgabendatum', type: 'date', expr: 'e.expense_date' },
      payment_date: { label: 'Zahlungsdatum', type: 'date', expr: 'e.payment_date' },
      amount: { label: 'Betrag', type: 'number', unit: 'money', expr: EXPENSE_AMOUNT },
      document_amount: { label: 'Betrag in Belegwährung', type: 'number', expr: 'e.amount' },
      tax_amount: { label: 'Vorsteuer', type: 'number', unit: 'money', expr: EXPENSE_TAX },
    },
  },
  time_entries: {
    label: 'Zeiteinträge',
    from:
      'time_entries te LEFT JOIN projects pr ON pr.id=te.project_id AND pr.company_id=te.company_id ' +
      'LEFT JOIN clients c ON c.id=pr.client_id AND c.company_id=te.company_id',
    companyCol: 'te.company_id',
    idCol: 'te.id',
    defaultDate: 'entry_date',
    defaultMetric: 'hours',
    draftFilter: null,
    defaultColumns: ['entry_date', 'project_name', 'description', 'hours', 'amount'],
    notes: 'Betrag = Stunden × Stundensatz des Eintrags.',
    fields: {
      project_name: { label: 'Projekt', type: 'text', expr: 'pr.name' },
      client_name: { label: 'Kunde', type: 'text', expr: 'c.name' },
      description: { label: 'Beschreibung', type: 'text', expr: 'te.description' },
      billable: { label: 'Abrechenbar', type: 'bool', expr: 'te.billable' },
      invoiced: { label: 'Abgerechnet', type: 'bool', expr: '(te.invoiced_invoice_id IS NOT NULL)' },
      entry_date: { label: 'Datum', type: 'date', expr: 'te.entry_date' },
      minutes: { label: 'Minuten', type: 'number', unit: 'minutes', expr: 'te.minutes' },
      hours: { label: 'Stunden', type: 'number', unit: 'hours', expr: '(te.minutes / 60.0)' },
      hourly_rate: { label: 'Stundensatz', type: 'number', unit: 'money', expr: 'te.hourly_rate' },
      amount: { label: 'Betrag', type: 'number', unit: 'money', expr: '(te.minutes / 60.0 * te.hourly_rate)' },
    },
  },
};

/** Error in the definition → HTTP 400 with a message for the user. */
class ReportDefinitionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReportDefinitionError';
    this.status = 400;
  }
}
const bad = (msg) => {
  throw new ReportDefinitionError(msg);
};

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const show = (v) => JSON.stringify(String(v)).slice(0, 60);

function checkDate(v, what) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad(`${what}: date in the format YYYY-MM-DD expected.`);
  const d = new Date(v + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) bad(`${what}: invalid date ${show(v)}.`);
  return v;
}

function scalar(type, v, what) {
  if (type === 'number') {
    if (v === '' || v === null || typeof v === 'boolean' || (typeof v !== 'number' && typeof v !== 'string')) bad(`${what}: number expected.`);
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) > 1e12) bad(`${what}: invalid number ${show(v)}.`);
    return n;
  }
  if (type === 'date') return checkDate(v, what);
  if (type === 'bool') {
    if (v === true || v === 'true') return true;
    if (v === false || v === 'false') return false;
    return bad(`${what}: boolean (true/false) expected.`);
  }
  if (typeof v !== 'string' && typeof v !== 'number') bad(`${what}: text expected.`);
  const s = String(v);
  if (s.length > MAX_TEXT) bad(`${what}: value is too long (max. ${MAX_TEXT} characters).`);
  return s;
}

function normalizeFilter(ent, f, i) {
  const what = `Filter ${i + 1}`;
  if (!isObj(f)) bad(`${what}: object with field, op and value expected.`);
  for (const k of Object.keys(f)) if (!['field', 'op', 'value'].includes(k)) bad(`${what}: unknown key ${show(k)}.`);
  if (typeof f.field !== 'string' || !has(ent.fields, f.field)) bad(`${what}: unknown field ${show(f.field)}.`);
  if (typeof f.op !== 'string' || !OPS.includes(f.op)) bad(`${what}: unknown operator ${show(f.op)}.`);
  const def = ent.fields[f.field];
  if (!OPS_BY_TYPE[def.type].includes(f.op)) bad(`${what}: operator “${EN.ops[f.op]}” is not allowed for the field “${errorField(ent, f.field)}”.`);
  if (f.op === 'is_null') {
    const v = f.value === undefined || f.value === null ? true : scalar('bool', f.value, what);
    return { field: f.field, op: f.op, value: v };
  }
  if (f.op === 'in') {
    if (!Array.isArray(f.value) || !f.value.length) bad(`${what}: list with at least one value expected.`);
    if (f.value.length > MAX_IN_VALUES) bad(`${what}: at most ${MAX_IN_VALUES} values allowed.`);
    return { field: f.field, op: f.op, value: f.value.map((x) => scalar(def.type, x, what)) };
  }
  if (f.op === 'between') {
    if (!Array.isArray(f.value) || f.value.length !== 2) bad(`${what}: “between” needs exactly two values.`);
    return { field: f.field, op: f.op, value: f.value.map((x) => scalar(def.type, x, what)) };
  }
  if (f.value === undefined || f.value === null) bad(`${what}: value missing.`);
  return { field: f.field, op: f.op, value: scalar(def.type, f.value, what) };
}

/** group_by entry: "field", "field:month" or { field, period }. */
function normalizeGroup(ent, g, i) {
  const what = `Grouping ${i + 1}`;
  let field;
  let period = null;
  if (typeof g === 'string') {
    [field, period] = g.split(':');
    period = period || null;
  } else if (isObj(g)) {
    for (const k of Object.keys(g)) if (!['field', 'period'].includes(k)) bad(`${what}: unknown key ${show(k)}.`);
    field = g.field;
    period = g.period || null;
  } else bad(`${what}: field name or object expected.`);
  if (typeof field !== 'string' || !has(ent.fields, field)) bad(`${what}: unknown field ${show(field)}.`);
  const def = ent.fields[field];
  if (def.type === 'number') bad(`${what}: cannot group by number field “${errorField(ent, field)}”.`);
  if (period !== null) {
    if (typeof period !== 'string' || !has(PERIODS, period)) bad(`${what}: unknown period ${show(period)} (allowed: year, quarter, month).`);
    if (def.type !== 'date') bad(`${what}: a period is only possible for date fields.`);
  }
  return period ? { field, period } : { field };
}

function normalizeMetric(ent, m, i) {
  const what = `Metric ${i + 1}`;
  if (!isObj(m)) bad(`${what}: object with fn and field expected.`);
  for (const k of Object.keys(m)) if (!['fn', 'field'].includes(k)) bad(`${what}: unknown key ${show(k)}.`);
  if (typeof m.fn !== 'string' || !FUNCS.includes(m.fn)) bad(`${what}: unknown function ${show(m.fn)} (allowed: count, sum, avg, min, max).`);
  if (m.fn === 'count' && (m.field === undefined || m.field === null || m.field === '')) return { fn: 'count' };
  if (typeof m.field !== 'string' || !has(ent.fields, m.field)) bad(`${what}: unknown field ${show(m.field)}.`);
  if (m.fn !== 'count' && ent.fields[m.field].type !== 'number') bad(`${what}: “${EN.funcs[m.fn]}” is only possible for number fields.`);
  return { fn: m.fn, field: m.field };
}

const KNOWN_KEYS = ['entity', 'filters', 'group_by', 'metrics', 'columns', 'date_field', 'from', 'to', 'exclude_drafts', 'sort', 'limit'];

/**
 * Checks a definition and returns the normalised version (which is also what gets stored).
 * Throws `ReportDefinitionError` (400).
 * @param {any} input
 */
function normalizeDefinition(input) {
  if (!isObj(input)) bad('The report definition must be an object.');
  for (const k of Object.keys(input)) if (!KNOWN_KEYS.includes(k)) bad(`Unknown key in the definition: ${show(k)}.`);
  if (typeof input.entity !== 'string' || !ENTITY_KEYS.includes(input.entity)) {
    bad(`Unknown data source ${show(input.entity)} (allowed: ${ENTITY_KEYS.join(', ')}).`);
  }
  const ent = ENTITIES[input.entity];
  const arr = (v, name, max) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) bad(`“${name}” must be a list.`);
    if (v.length > max) bad(`“${name}”: at most ${max} entries allowed.`);
    return v;
  };
  const filters = arr(input.filters, 'filters', MAX_FILTERS).map((f, i) => normalizeFilter(ent, f, i));
  const rawGroups = arr(input.group_by, 'group_by', 100);
  if (rawGroups.length > MAX_GROUPS) bad(`At most ${MAX_GROUPS} groupings allowed.`);
  const group_by = rawGroups.map((g, i) => normalizeGroup(ent, g, i));
  const groupKeys = group_by.map(groupAlias);
  if (new Set(groupKeys).size !== groupKeys.length) bad('Groupings must not repeat.');
  const metrics = arr(input.metrics, 'metrics', MAX_METRICS).map((m, i) => normalizeMetric(ent, m, i));
  const metricKeys = metrics.map(metricAlias);
  if (new Set(metricKeys).size !== metricKeys.length) bad('Metrics must not repeat.');

  const columns = arr(input.columns, 'columns', MAX_COLUMNS).map((c, i) => {
    if (typeof c !== 'string' || !has(ent.fields, c)) bad(`Column ${i + 1}: unknown field ${show(c)}.`);
    return c;
  });
  if (new Set(columns).size !== columns.length) bad('Columns must not repeat.');
  if (columns.length && (group_by.length || metrics.length)) bad('Columns are only possible without grouping and metrics (detail view).');

  let date_field = ent.defaultDate;
  if (input.date_field !== undefined && input.date_field !== null && input.date_field !== '') {
    if (typeof input.date_field !== 'string' || !has(ent.fields, input.date_field) || ent.fields[input.date_field].type !== 'date') {
      bad(`Period field ${show(input.date_field)} is not a date field of this data source.`);
    }
    date_field = input.date_field;
  }
  const from = input.from ? checkDate(input.from, 'Zeitraum von') : null;
  const to = input.to ? checkDate(input.to, 'Zeitraum bis') : null;
  if (from && to && from > to) bad('Period: “from” is after “to”.');

  let exclude_drafts = true;
  if (input.exclude_drafts !== undefined && input.exclude_drafts !== null) {
    if (typeof input.exclude_drafts !== 'boolean') bad('“exclude_drafts” must be true or false.');
    exclude_drafts = input.exclude_drafts;
  }

  let limit = DEFAULT_ROWS;
  if (input.limit !== undefined && input.limit !== null && input.limit !== '') {
    const n = Number(input.limit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_ROWS) bad(`“limit” must be a whole number between 1 and ${MAX_ROWS}.`);
    limit = n;
  }

  const out = { entity: input.entity, filters, group_by, metrics, columns, date_field, from, to, exclude_drafts, limit };
  const cols = outputColumns(out);
  if (input.sort !== undefined && input.sort !== null && input.sort !== '') {
    let s = input.sort;
    if (typeof s === 'string') s = { field: s.replace(/^-/, ''), dir: s.startsWith('-') ? 'desc' : 'asc' };
    if (!isObj(s)) bad('“sort” must be an object with field and dir.');
    for (const k of Object.keys(s)) if (!['field', 'dir'].includes(k)) bad(`Sorting: unknown key ${show(k)}.`);
    const dir = s.dir === undefined || s.dir === null ? 'asc' : s.dir;
    if (dir !== 'asc' && dir !== 'desc') bad('Sorting: direction must be asc or desc.');
    if (typeof s.field !== 'string' || !cols.some((c) => c.key === s.field)) bad(`Sorting: unknown column ${show(s.field)} (allowed: ${cols.map((c) => c.key).join(', ')}).`);
    out.sort = { field: s.field, dir };
  } else out.sort = null;
  return out;
}

const groupAlias = (g) => (g.period ? `${g.field}_${g.period}` : g.field);
const metricAlias = (m) => (m.field ? `${m.fn}_${m.field}` : 'count');

/** Output columns (key, label in the user's language, type) of a normalised definition. */
function outputColumns(def, locale = 'de') {
  const ent = ENTITIES[def.entity];
  const L = labels(locale);
  const cols = [];
  if (def.group_by.length || def.metrics.length) {
    for (const g of def.group_by) {
      const f = ent.fields[g.field];
      const label = L.field(g.field, f);
      cols.push({ key: groupAlias(g), label: g.period ? `${label} (${L.period(g.period)})` : label, type: f.type === 'date' && !g.period ? 'date' : f.type === 'bool' ? 'bool' : 'text', role: 'group' });
    }
    const metrics = def.metrics.length ? def.metrics : [{ fn: 'count' }];
    for (const m of metrics) {
      if (!m.field) cols.push({ key: 'count', label: L.func('count'), type: 'number', unit: 'count', role: 'metric' });
      else {
        const f = ent.fields[m.field];
        cols.push({ key: metricAlias(m), label: `${L.func(m.fn)} ${L.field(m.field, f)}`, type: 'number', unit: m.fn === 'count' ? 'count' : f.unit || null, role: 'metric' });
      }
    }
  } else {
    const keys = def.columns.length ? def.columns : ent.defaultColumns;
    for (const k of keys) {
      const f = ent.fields[k];
      cols.push({ key: k, label: L.field(k, f), type: f.type, unit: f.unit || null, role: 'column' });
    }
  }
  return cols;
}

/** Filter clause; values only as parameters. */
function filterClause(ent, f, params) {
  const def = ent.fields[f.field];
  const e = def.expr;
  const cast = { text: '?::text', number: '?::numeric', date: '?::date', bool: '?::boolean' }[def.type];
  if (f.op === 'is_null') {
    const nullExpr = def.type === 'text' ? `(${e} IS NULL OR ${e} = '')` : `${e} IS NULL`;
    return f.value ? nullExpr : `NOT ${nullExpr}`;
  }
  if (f.op === 'contains') {
    params.push(`%${String(f.value).replace(/[\\%_]/g, '\\$&')}%`);
    return `${e} ILIKE ?::text ESCAPE '\\'`;
  }
  if (f.op === 'in') {
    params.push(...f.value);
    return `${e} IN (${f.value.map(() => cast).join(', ')})`;
  }
  if (f.op === 'between') {
    params.push(f.value[0], f.value[1]);
    return `${e} BETWEEN ${cast} AND ${cast}`;
  }
  const sym = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[f.op];
  params.push(f.value);
  return `${e} ${sym} ${cast}`;
}

/** Does the report name the field, as a filter, group, metric or column? */
const uses = (def, field) => [...def.filters, ...def.group_by, ...def.metrics].some((x) => x.field === field) || def.columns.includes(field);

/** Does the report show or filter amounts that need an exchange rate? */
const usesMoney = (def, ent) => [...def.filters.map((f) => f.field), ...def.metrics.map((m) => m.field), ...outputColumns(def).map((c) => c.key)]
  .some((key) => key && has(ent.fields, key) && ent.fields[key].unit === 'money');

const groupExpr = (ent, g) => {
  const e = ent.fields[g.field].expr;
  return g.period ? `to_char(${e}, '${PERIODS[g.period].fmt}')` : ent.fields[g.field].type === 'date' ? `to_char(${e}, 'YYYY-MM-DD')` : e;
};

function metricExpr(ent, m) {
  if (!m.field) return 'COUNT(*)';
  const e = ent.fields[m.field].expr;
  if (m.fn === 'count') return `COUNT(${e})`;
  return `ROUND(${m.fn.toUpperCase()}(${e})::numeric, 2)`;
}

/**
 * Builds the queries for a definition (`company_id` from the session, never from the definition).
 * Returns `{ definition, columns, mode, sql, params, totalsSql, totalsParams, skippedSql, skippedParams }`.
 * @param {number} companyId
 * @param {any} input
 * @param {string} [locale] language of the column labels (`en`, otherwise German)
 */
function buildQuery(companyId, input, locale = 'de') {
  const def = normalizeDefinition(input);
  const ent = ENTITIES[def.entity];
  const columns = outputColumns(def, locale);
  const mode = def.group_by.length || def.metrics.length ? 'grouped' : 'detail';

  const amountFilter = (f) => ent.fields[f.field].unit === 'money';
  /** @type {any[]} */
  const whereParams = [companyId];
  const where = [`${ent.companyCol} = ?`];
  if (def.exclude_drafts && ent.draftFilter) where.push(ent.draftFilter);
  // Invoices from another program would count its revenue again; who asks for them by name gets them (ADR-0018)
  if (ent.legacyField !== undefined && !(ent.legacyField && uses(def, ent.legacyField))) where.push(NOT_LEGACY);
  const dateExpr = ent.fields[def.date_field].expr;
  if (def.from) {
    where.push(`${dateExpr} >= ?::date`);
    whereParams.push(def.from);
  }
  if (def.to) {
    where.push(`${dateExpr} <= ?::date`);
    whereParams.push(def.to);
  }
  for (const f of def.filters.filter((x) => !amountFilter(x))) where.push(filterClause(ent, f, whereParams));
  // Documents without a rate that would be in the report, whatever a filter on their unknown amount says
  const skippedSql = ent.skip && usesMoney(def, ent)
    ? `SELECT DISTINCT '${ent.skip.type}' AS type, ${ent.skip.id} AS id, ${ent.skip.number} AS number${ent.skip.invoice ? `, ${ent.skip.invoice} AS invoice_id` : ''}, 'currency' AS reason
       FROM ${ent.from} WHERE ${[...where, ent.skip.cond].join(' AND ')} ORDER BY 2`
    : null;
  const skippedParams = [...whereParams];
  for (const f of def.filters.filter(amountFilter)) where.push(filterClause(ent, f, whereParams));
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const metrics = def.metrics.length ? def.metrics : [{ fn: 'count' }];
  let select;
  let groupSql = '';
  let totalsSql = null;
  if (mode === 'grouped') {
    const gSel = def.group_by.map((g) => `${groupExpr(ent, g)} AS "${groupAlias(g)}"`);
    const mSel = metrics.map((m) => `${metricExpr(ent, m)} AS "${metricAlias(m)}"`);
    select = [...gSel, ...mSel].join(', ');
    if (def.group_by.length) groupSql = `GROUP BY ${def.group_by.map((g) => groupExpr(ent, g)).join(', ')}`;
    totalsSql = `SELECT ${mSel.join(', ')} FROM ${ent.from} ${whereSql}`;
  } else {
    select = columns
      .map((c) => {
        const f = ent.fields[c.key];
        const e = f.type === 'date' ? `to_char(${f.expr}, 'YYYY-MM-DD')` : f.type === 'number' ? `ROUND(${f.expr}::numeric, 2)` : f.expr;
        return `${e} AS "${c.key}"`;
      })
      .join(', ');
  }

  // Sorting by the ordinal position of the output column (no alias/column conflict possible)
  let orderSql;
  if (def.sort) {
    const idx = columns.findIndex((c) => c.key === def.sort.field) + 1;
    orderSql = `ORDER BY ${idx} ${def.sort.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`;
  } else if (mode === 'grouped') {
    orderSql = def.group_by.length ? `ORDER BY ${def.group_by.map((_, i) => i + 1).join(', ')}` : '';
  } else {
    const idx = columns.findIndex((c) => c.key === def.date_field) + 1;
    orderSql = idx ? `ORDER BY ${idx} DESC, ${ent.idCol} DESC` : `ORDER BY ${ent.idCol} DESC`;
  }
  const params = [...whereParams, def.limit + 1]; // one more row, to detect truncation
  const sql = `SELECT ${select} FROM ${ent.from} ${whereSql} ${groupSql} ${orderSql} LIMIT ?`.replace(/\s+/g, ' ');
  return { definition: def, columns, mode, sql, params, totalsSql, totalsParams: whereParams, skippedSql, skippedParams };
}

/**
 * Executes a definition. Returns `{ definition, columns, rows, totals, truncated, mode, skipped }`; `skipped` names the documents whose
 * amount is unknown because the exchange rate is missing.
 * `truncated`: there were more rows than the limit.
 */
async function runReport(companyId, input, { locale = 'de' } = {}) {
  const q = buildQuery(companyId, input, locale);
  const [raw, sums, skipped] = await db.tx(async (t) => {
    // JIT compilation does not pay off for these short reports: for invoice items (100 000 rows) it cost
    // ~0.6 s for a query of ~0.1 s. SET LOCAL applies only to this (reading) transaction.
    await t.exec('SET LOCAL jit = off');
    return [await t.all(q.sql, ...q.params), q.totalsSql ? await t.get(q.totalsSql.replace(/\s+/g, ' '), ...q.totalsParams) : null,
      q.skippedSql ? await t.all(q.skippedSql.replace(/\s+/g, ' '), ...q.skippedParams) : []];
  });
  let rows = raw.map((r) => {
    const out = {};
    for (const c of q.columns) out[c.key] = c.type === 'number' && r[c.key] != null ? Number(r[c.key]) : r[c.key];
    return out;
  });
  const truncated = rows.length > q.definition.limit;
  if (truncated) rows = rows.slice(0, q.definition.limit);
  let totals = null;
  if (q.totalsSql) {
    totals = {};
    for (const c of q.columns.filter((x) => x.role === 'metric')) totals[c.key] = sums && sums[c.key] != null ? round(Number(sums[c.key])) : null;
  }
  return { definition: q.definition, columns: q.columns, mode: q.mode, rows, totals, truncated, skipped };
}

/** Description for the interface (`GET /api/reports/builder/meta`) in the user's language. */
/**
 * Module whose read right a data source requires – the report builder delivers row data, and the right "Berichte"
 * alone must not release it.
 */
const ENTITY_MODULE = {
  invoices: 'invoices',
  invoice_items: 'invoices',
  quotes: 'quotes',
  payments: 'payments',
  expenses: 'expenses',
  time_entries: 'projects',
};

/**
 * Labels, fields and options for the interface.
 * @param {string} [locale]
 * @param {(mod: string, action?: string) => boolean} [can] list only data sources with a read right
 */
function describe(locale = 'de', can = null) {
  const L = labels(locale);
  const entities = {};
  for (const [key, ent] of Object.entries(ENTITIES)) {
    if (can && !can(ENTITY_MODULE[key], 'read')) continue;
    entities[key] = {
      label: L.entity(key),
      notes: L.notes(key),
      default_date_field: ent.defaultDate,
      default_metric: ent.defaultMetric,
      default_columns: ent.defaultColumns,
      draft_filter: !!ent.draftFilter,
      fields: Object.entries(ent.fields).map(([k, f]) => ({
        key: k,
        label: L.field(k, f),
        type: f.type,
        unit: f.unit || null,
        ops: OPS_BY_TYPE[f.type],
        groupable: f.type !== 'number',
        periods: f.type === 'date' ? Object.keys(PERIODS) : [],
        metrics: f.type === 'number' ? FUNCS : ['count'],
        values: f.values || null,
      })),
    };
  }
  return {
    entities,
    operators: OPS.map((id) => ({ id, label: L.op(id) })),
    functions: FUNCS.map((id) => ({ id, label: L.func(id) })),
    periods: Object.keys(PERIODS).map((id) => ({ id, label: L.period(id) })),
    limits: { max_rows: MAX_ROWS, default_rows: DEFAULT_ROWS, max_groups: MAX_GROUPS, max_filters: MAX_FILTERS, max_metrics: MAX_METRICS, max_columns: MAX_COLUMNS },
  };
}

module.exports = {
  ENTITIES,
  ENTITY_MODULE,
  OPS,
  FUNCS,
  PERIODS,
  MAX_ROWS,
  MAX_GROUPS,
  ReportDefinitionError,
  normalizeDefinition,
  buildQuery,
  runReport,
  describe,
  outputColumns,
  labelTermsDe,
};
