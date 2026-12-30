'use strict';

/**
 * CSV import of invoices from another program with their original number and what has been paid (ADR-0018).
 *
 * One row per invoice, or one per tax rate; rows with the same number belong together. All invoices are written in ONE
 * transaction with a savepoint each: a dry run does the same and rolls back, so it also reports what the database refuses.
 * Archive version and log entry are part of the transaction, no invoice is stored without them.
 */

const db = require('./db');
const docs = require('./documents');
const archive = require('./archive');
const { readNumber, readDate, findClient } = require('./importValues');
const { readServiceDates } = require('./serviceDate');
const { translator } = require('./i18n');
const { round, token, log, assertPeriodOpen, businessToday } = require('./utils');

class DryRun extends Error {}

/** Rounding per item or from gross amounts can differ from net × rate by a few cents. */
const TOLERANCE = 0.05;
/** Rates that may be derived from the amounts, the current ones first; 16 % and 5 % applied in the second half of 2020. */
const KNOWN_RATES = [19, 7, 16, 5];

const PAID = ['bezahlt', 'voll bezahlt', 'beglichen', 'ausgeglichen', 'erledigt', 'paid', 'settled', 'closed'];
/** What an unpaid invoice is called, and words that only say that it was sent or reminded. */
const UNPAID = ['offen', 'unbezahlt', 'fällig', 'überfällig', 'open', 'unpaid', 'due', 'overdue', 'outstanding'];
const SENT = ['versendet', 'verschickt', 'gesendet', 'gemahnt', 'sent'];
const PARTIAL = ['teilbezahlt', 'teilweise bezahlt', 'teilzahlung', 'partial', 'partially paid', 'partly paid'];
/** Never issued, or no claim any more. */
const NOT_OPEN = [
  'entwurf', 'storniert', 'storno', 'gutgeschrieben', 'abgeschrieben', 'ausgebucht', 'uneinbringlich', 'erstattet',
  'draft', 'cancelled', 'canceled', 'void', 'credited', 'refunded', 'written off', 'uncollectible',
];

/** Fields that describe the invoice, not a tax rate: every row may repeat them, but not contradict. */
const HEAD = {
  client: 'Client', client_email: 'Client email', date: 'Date', due_date: 'Due date', service_from: 'Date of supply', service_to: 'Date of supply',
  currency: 'Currency', exchange_rate: 'Exchange rate', paid: 'Paid', open: 'Open', status: 'Status',
};

function readHead(rows, number) {
  /** @type {Record<string, string>} */
  const head = {};
  for (const [key, label] of Object.entries(HEAD)) {
    const values = [...new Set(rows.map(({ r }) => String(r[key] || '').trim()).filter(Boolean))];
    if (values.length > 1) throw new Error(`Rows with the number “${number}” differ in “${label}”: the same number must be the same invoice`);
    head[key] = values[0] || '';
  }
  return head;
}

/** Net, tax and gross of one row. Two of net, tax, gross and rate are enough, except tax and rate. */
function readAmounts(r) {
  const optional = (value, label) => { const n = readNumber(value, label, null); return n === null ? null : round(n); };
  let net = optional(r.net, 'Net');
  let gross = optional(r.gross, 'Gross');
  let tax = optional(r.tax_amount, 'Tax amount');
  let rate = readNumber(String(r.tax_rate).replace(/%\s*$/, ''), 'Tax rate', null);
  if (rate !== null && (rate < 0 || rate > 100)) throw new Error(`Tax rate ${rate} is outside 0–100`);
  if (net === null && gross === null) throw new Error('Amount missing (net or gross)');
  if (net === null && tax !== null) net = round(gross - tax);
  if (net === null && rate !== null) net = round(gross / (1 + rate / 100));
  if (net !== null && gross === null && tax !== null) gross = round(net + tax);
  if (net !== null && gross === null && rate !== null) gross = round(net + (net * rate) / 100);
  if (net === null || gross === null) throw new Error('Tax rate missing: the amounts alone do not show it');
  if (!(net > 0) || gross < net) throw new Error('Only invoices with a positive amount can be taken over, no credit notes');
  if (tax !== null && Math.abs(round(net + tax) - gross) > 0.005) throw new Error(`Net ${net} and tax ${tax} do not add up to gross ${gross}`);
  tax = round(gross - net);
  const off = (percent) => Math.abs((net * percent) / 100 - tax);
  if (rate === null) {
    rate = tax === 0 ? 0 : KNOWN_RATES.reduce((a, b) => (off(b) < off(a) - 1e-9 ? b : a));
    if (off(rate) > TOLERANCE) throw new Error('The tax fits no single rate: please use one row per tax rate and fill in the rate');
  } else if (off(rate) > TOLERANCE) {
    throw new Error(`Net ${net} and gross ${gross} do not match the tax rate ${rate}`);
  }
  return { rate, net, tax, gross };
}

/** What had been paid before: from the amounts, otherwise from the status. */
function readPaid(head, total) {
  const status = head.status.toLowerCase();
  const paid = readNumber(head.paid, 'Paid', null);
  const open = readNumber(head.open, 'Open', null);
  if (paid === null && open === null) {
    // Never guess: a settled invoice taken for an open one would be reminded
    if (!status) throw new Error('Nothing shows how much was paid: please fill in “Paid” (0 if nothing), “Open” or “Status”');
    if (UNPAID.includes(status) || SENT.includes(status)) return 0;
    if (PAID.includes(status)) return total;
    throw new Error(`Status “${head.status}” does not show how much was paid: please fill in “Paid” or “Open”`);
  }
  const amount = round(paid === null ? total - open : paid);
  if (paid !== null && open !== null && Math.abs(total - paid - open) > 0.005) throw new Error(`Paid ${round(paid)} and open ${round(open)} do not add up to the total ${total}`);
  if (amount < 0 || amount > total) throw new Error(`The amount paid must be between 0 and the total ${total}`);
  if (PAID.includes(status) ? amount < total : UNPAID.includes(status) && amount === total) throw new Error(`Status “${head.status}” contradicts the open amount ${round(total - amount)}`);
  return amount;
}

/** Number already in use? Returns a note for an invoice that was taken over before, throws for an own one. */
async function takenBefore(ctx, number) {
  const other = await ctx.q.get(
    `SELECT number, is_legacy FROM invoices WHERE company_id=? AND lower(number)=lower(?) AND NOT (is_legacy AND status='cancelled') ORDER BY is_legacy LIMIT 1`,
    ctx.company.id, number
  );
  if (!other) return null;
  if (!other.is_legacy) throw new Error(`Number “${other.number}” already belongs to an invoice written in Belegbaum`);
  return `Invoice “${other.number}” has already been taken over`;
}

/** Check the rows of one invoice → record, or `{ skip }` with the reason. */
async function prepare(ctx, number, rows) {
  const head = readHead(rows, number);
  const status = head.status.toLowerCase();
  if (NOT_OPEN.includes(status)) return { skip: `Invoice “${number}” has the status “${head.status}” and is not taken over` };
  const before = await takenBefore(ctx, number);
  if (before) return { skip: before };
  if (!head.client) throw new Error('Client missing');
  const date = readDate(head.date, 'Date');
  if (!date) throw new Error('Date missing');
  if (date > ctx.today) throw new Error(`Date ${date} is in the future: write this invoice in Belegbaum`);
  assertPeriodOpen(ctx.company, date);
  const due = readDate(head.due_date, 'Due date/validity');
  const service = readServiceDates({ service_from: readDate(head.service_from, 'Date of supply'), service_to: readDate(head.service_to, 'Date of supply') });
  const own = String(ctx.company.currency || 'EUR').toUpperCase();
  const currency = (head.currency.replace('€', 'EUR') || own).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid currency');
  const exchange = readNumber(head.exchange_rate, 'Exchange rate', currency === own ? 1 : null);
  if (exchange === null) throw new Error(`Exchange rate missing for ${currency}`);
  if (!(exchange > 0)) throw new Error('The exchange rate must be greater than 0.');
  if (currency === own && exchange !== 1) throw new Error('An exchange rate is only possible for a foreign currency');

  const amounts = [];
  for (const { n, r } of rows) {
    try {
      const a = readAmounts(r);
      if (amounts.some((x) => x.rate === a.rate)) throw new Error(`Number “${number}” appears twice with the tax rate ${a.rate} %`);
      amounts.push(a);
    } catch (e) {
      throw Object.assign(e, { row: n });
    }
  }
  const sum = (key) => round(amounts.reduce((s, a) => s + a[key], 0));
  const total = sum('gross');
  const client_id = await findClient(ctx, head.client, head.client_email);
  // VAT on the invoice: it was issued with VAT, whatever applies to the client today
  const tax_mode = amounts.some((a) => a.rate > 0)
    ? 'standard'
    : await docs.resolveTaxMode(ctx.q, ctx.company, { client_id, invoice_date: date, service_from: service.from, service_to: service.to });
  return {
    number, client_id, date, due, service, currency, exchange, amounts, tax_mode, total,
    net: sum('net'), tax: sum('tax'), paid: readPaid(head, total),
    unknownStatus: status && ![...PAID, ...UNPAID, ...SENT, ...PARTIAL].includes(status) ? head.status : '',
    notes: [...new Set(rows.map(({ r }) => r.notes).filter(Boolean))].join('\n'),
  };
}

async function insert(ctx, rec) {
  const open = round(rec.total - rec.paid);
  const status = open <= 0 ? 'paid' : rec.paid > 0 ? 'partial' : rec.due && rec.due < ctx.today ? 'overdue' : 'sent';
  const { lastInsertRowid: id } = await ctx.q.run(
    `INSERT INTO invoices (company_id, client_id, number, invoice_date, due_date, status, notes, subtotal, tax_total, total, amount_paid, balance,
       public_token, currency, exchange_rate, tax_mode, service_from, service_to, is_legacy, legacy_paid, legacy_since)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,true,?,?)`,
    ctx.company.id, rec.client_id, rec.number, rec.date, rec.due, status, rec.notes, rec.net, rec.tax, rec.total, rec.paid, open,
    token(), rec.currency, rec.exchange, rec.tax_mode, rec.service.from, rec.service.to, rec.paid, ctx.today
  );
  const text = translator(ctx.company.locale)('legacy_item');
  await docs.saveItems(ctx.q, 'invoice_items', 'invoice_id', id, rec.amounts.map((a) => ({
    description: text, quantity: 1, unit_price: a.net, tax_rate: a.rate, line_total: a.net,
  })));
  return id;
}

/** Archive version and log entry of every invoice, in the order in which all writers take these locks. */
async function record(ctx, created) {
  await archive.lockArchive(ctx.q, ctx.company.id);
  for (const { id, rec } of created) {
    const doc = await docs.getInvoice(ctx.company.id, id, ctx.q);
    await archive.archiveDocument(ctx.company, 'invoice', doc, ctx.user.id, ctx.q);
    await log(ctx.company.id, ctx.user.id, 'invoice', id, 'taken_over',
      `Altbeleg ${rec.number} vom ${rec.date} aus einem anderen Programm übernommen: ${rec.total.toFixed(2)} ${rec.currency}, davon vorher bezahlt ${rec.paid.toFixed(2)}`, ctx.q);
  }
  await log(ctx.company.id, ctx.user.id, 'invoice', null, 'imported', `${created.length} Altbelege übernommen`, ctx.q);
}

/**
 * @param {Record<string, string>[]} rows
 * @param {{ company: any, user: any, dryRun: boolean, cache: Map<string, any> }} ctx
 */
async function runLegacyInvoices(rows, ctx) {
  const totals = { total: 0, paid: 0, open: 0 };
  /** @type {{ created: number, skipped: number, errors: any[], warnings: any[], dry_run: boolean, documents: any[], totals: typeof totals }} */
  const res = { created: 0, skipped: 0, errors: [], warnings: [], dry_run: ctx.dryRun, documents: [], totals };
  const groups = new Map();
  rows.forEach((r, i) => {
    const number = String(r.number || '').trim();
    if (!number) {
      res.skipped++;
      res.errors.push({ row: i + 1, message: 'Invoice number missing' });
      return;
    }
    const key = number.toLowerCase();
    if (!groups.has(key)) groups.set(key, { number, rows: [] });
    groups.get(key).rows.push({ n: i + 1, r });
  });

  const created = [];
  try {
    await db.tx(async (t) => {
      const c = { ...ctx, q: t, today: businessToday() };
      for (const { number, rows: lines } of groups.values()) {
        const row = lines[0].n;
        await t.exec('SAVEPOINT import_row');
        try {
          const rec = await prepare(c, number, lines);
          if (rec.skip) {
            res.skipped++;
            res.warnings.push({ row, message: rec.skip });
          } else {
            const id = await insert(c, rec);
            created.push({ id, rec });
            totals.total = round(totals.total + rec.total * rec.exchange);
            totals.paid = round(totals.paid + rec.paid * rec.exchange);
            if (rec.unknownStatus && rec.paid < rec.total) res.warnings.push({ row, message: `Invoice “${number}” has the unknown status “${rec.unknownStatus}” and is taken over as open: please check` });
            if (!rec.due && rec.paid < rec.total) res.warnings.push({ row, message: `Invoice “${number}” is open and has no due date: it will not be reminded` });
          }
          await t.exec('RELEASE SAVEPOINT import_row');
        } catch (e) {
          await t.exec('ROLLBACK TO SAVEPOINT import_row');
          res.skipped++;
          // Do not deliver database errors (SQLSTATE in e.code) raw – table/column names, values
          res.errors.push({ row: e.row || row, message: e.code && !e.status ? 'Row could not be saved (invalid values).' : e.message });
        }
      }
      if (ctx.dryRun) throw new DryRun();
      if (created.length) await record(c, created);
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  totals.open = round(totals.total - totals.paid);
  res.created = created.length;
  if (!ctx.dryRun) res.documents = created.map(({ id, rec }) => ({ id, number: rec.number, source: rec.number }));
  res.errors.sort((a, b) => a.row - b.row);
  return res;
}

const template = {
  header: ['Rechnungsnummer', 'Kunde', 'Datum', 'Fällig', 'Leistung von', 'Leistung bis', 'Netto', 'Steuersatz', 'Steuerbetrag', 'Brutto', 'Bezahlt', 'Währung', 'Notiz'],
  examples: [
    ['2025-117', 'Musterfirma GmbH', '2025-11-28', '2025-12-12', '2025-11-01', '2025-11-28', '1000,00', '19', '190,00', '1190,00', '0', 'EUR', ''],
    ['2025-118', 'Musterfirma GmbH', '2025-12-02', '2025-12-16', '', '', '200,00', '19', '38,00', '238,00', '100,00', 'EUR', 'Zwei Steuersätze: eine Zeile je Satz'],
    ['2025-118', '', '', '', '', '', '50,00', '7', '3,50', '53,50', '', '', ''],
  ],
};

module.exports = { runLegacyInvoices, template, readAmounts, readPaid };
