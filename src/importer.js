'use strict';

/**
 * CSV import: driven by configuration.
 *
 * For each kind (`KINDS`) there is a definition with a template (header row + example) and an
 * execution. Two types of execution:
 *
 *  - Simple kinds (clients, products, expenses, projects, tasks, vendors, time entries): all rows run in
 *    ONE transaction; every row has a SAVEPOINT, so that a faulty record
 *    (validation or database error) discards only this row. In a dry run the
 *    transaction is rolled back at the end – so it reliably reports database errors too.
 *  - Document kinds (invoices, quotes) and payments use `documents.createInvoice/-Quote`
 *    or `insertPayment`, which open transactions of their own internally (number range, items, stock)
 *    and cannot be nested. That is why booking there is per document or row
 *    and every error is reported individually; documents already booked remain.
 *    The dry run only validates (without writing, the number range stays untouched).
 *
 * Row count in error messages: 1-based over the data rows, the header row does not count
 * (row 1 = first row below the header row; empty rows are not counted).
 */

const db = require('./db');
const docs = require('./documents');
const archive = require('./archive');
const { parseCsv, numStrict, parseDate, parseBool, pick } = require('./csv');
const { round, openAmount, log, assertPeriodOpen, businessToday } = require('./utils');
const { readServiceDates } = require('./serviceDate');
const { assertDiscountAllowed, readDiscount } = require('./cashDiscount');
const { METHODS, METHOD_LABEL } = require('./payments');

const MAX_ROWS = 5000;
const DEFAULT_TAX = 19;

class DryRun extends Error {}

const today = () => businessToday();

/* ------------------------------------------------------------------ *
 * Field helpers (throw errors with a message for the user → row errors)
 * ------------------------------------------------------------------ */

/** Read a number: empty → `fallback`, invalid → error. */
function readNumber(value, label, fallback = 0) {
  const n = numStrict(value);
  if (n === null) return fallback;
  if (Number.isNaN(n)) throw new Error(`${label} “${value}” is not a valid number`);
  return n;
}

/** Read a date: empty → `fallback`, invalid → error. */
function readDate(value, label, fallback = null) {
  const d = parseDate(value);
  if (d === null) throw new Error(`${label} “${value}” is not a valid date (allowed: YYYY-MM-DD or DD.MM.YYYY)`);
  return d || fallback;
}

/** Tax rate: empty → 19 %, otherwise 0–100 (0 is allowed). */
function readTaxRate(value) {
  const n = readNumber(value, 'Tax rate', DEFAULT_TAX);
  if (n < 0 || n > 100) throw new Error(`Tax rate ${n} is outside 0–100`);
  return n;
}

/** Client by name (optionally email to tell them apart) – only within the company. */
async function findClient(ctx, name, email = '') {
  const key = `client|${name.toLowerCase()}|${email.toLowerCase()}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  let rows = await ctx.q.all('SELECT id, email FROM clients WHERE company_id=? AND lower(name)=lower(?) ORDER BY id', ctx.company.id, name);
  if (email) rows = rows.filter((r) => String(r.email).toLowerCase() === email.toLowerCase());
  if (!rows.length) throw new Error(`Client “${name}” not found`);
  if (rows.length > 1) throw new Error(`Client “${name}” is not unique (several matches) – fill in the column “Kunden-E-Mail”`);
  ctx.cache.set(key, rows[0].id);
  return rows[0].id;
}

async function findProject(ctx, name) {
  const key = `project|${name.toLowerCase()}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const rows = await ctx.q.all('SELECT id FROM projects WHERE company_id=? AND lower(name)=lower(?) ORDER BY id', ctx.company.id, name);
  if (!rows.length) throw new Error(`Project “${name}” not found`);
  if (rows.length > 1) throw new Error(`Project “${name}” is not unique (several projects with this name)`);
  ctx.cache.set(key, rows[0].id);
  return rows[0].id;
}

/** Task by description within a project. */
async function findTask(ctx, projectId, description) {
  const key = `task|${projectId}|${description.toLowerCase()}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const rows = await ctx.q.all(
    'SELECT id FROM tasks WHERE company_id=? AND project_id=? AND lower(description)=lower(?) ORDER BY id',
    ctx.company.id,
    projectId,
    description
  );
  if (!rows.length) throw new Error(`Task “${description}” not found in the project`);
  if (rows.length > 1) throw new Error(`Task “${description}” is not unique in the project`);
  ctx.cache.set(key, rows[0].id);
  return rows[0].id;
}

/** Duration in minutes: column "Minuten", or "Dauer"/"Stunden" as decimal hours (1,5) or H:MM (1:30). */
function readDuration(r) {
  const minutes = pick(r, 'minuten', 'minutes');
  let m;
  if (minutes !== '') {
    m = readNumber(minutes, 'Minutes');
  } else {
    const raw = String(pick(r, 'dauer', 'stunden', 'duration', 'hours')).trim();
    if (!raw) throw new Error('Duration missing (column “Dauer” in hours, e.g. 1.5 or 1:30)');
    const hm = /^(\d+):([0-5]\d)$/.exec(raw);
    m = hm ? Number(hm[1]) * 60 + Number(hm[2]) : readNumber(raw, 'Duration') * 60;
  }
  m = Math.round(m);
  if (!(m > 0)) throw new Error('Duration must be greater than 0');
  if (m > 24 * 60) throw new Error(`Duration of ${m} minutes exceeds 24 hours – please use one entry per day`);
  return m;
}

const clientRef = (r) => ({
  name: pick(r, 'kunde', 'kundenname', 'client', 'client_name'),
  email: pick(r, 'kunden-email', 'kunden_email', 'kunde_email', 'client_email'),
});

/** Payment method from the technical value or the German label; empty → bank transfer. */
function readMethod(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return 'bank_transfer';
  if (METHODS.includes(v)) return v;
  const byLabel = METHODS.find((m) => METHOD_LABEL[m].toLowerCase() === v);
  if (byLabel) return byLabel;
  const alias = { überweisung: 'bank_transfer', ueberweisung: 'bank_transfer', bar: 'cash', kreditkarte: 'credit_card', lastschrift: 'sepa', scheck: 'check', sonstiges: 'other' };
  if (alias[v]) return alias[v];
  throw new Error(`Payment method “${value}” unknown (allowed: ${METHODS.join(', ')})`);
}

/* ------------------------------------------------------------------ *
 * Simple kinds: prepare() validates/resolves references, insert() writes.
 * prepare() may return `{ duplicate: 'note' }` → the row is skipped.
 * ------------------------------------------------------------------ */

const simple = {
  clients: {
    entity: 'client',
    label: 'Kunden',
    async prepare(r, ctx) {
      const name = pick(r, 'name', 'firma', 'kunde');
      if (!name) throw new Error('Name missing');
      const email = pick(r, 'email', 'e-mail');
      const dup = await ctx.q.get(
        'SELECT id FROM clients WHERE company_id=? AND lower(name)=lower(?) AND lower(email)=lower(?)',
        ctx.company.id,
        name,
        email
      );
      if (dup) return { duplicate: email ? `Client “${name}” (${email}) already exists` : `Client “${name}” already exists` };
      return {
        name,
        contact_name: pick(r, 'ansprechpartner', 'contact', 'contact_name'),
        email,
        phone: pick(r, 'telefon', 'phone'),
        address1: pick(r, 'straße', 'strasse', 'address', 'adresse'),
        postal_code: pick(r, 'plz', 'postal_code', 'zip'),
        city: pick(r, 'ort', 'city', 'stadt'),
        country: pick(r, 'land', 'country'),
        vat_number: pick(r, 'ust-idnr', 'ust-idnr.', 'ust-id', 'ust_id', 'vat', 'vat_number'),
        currency: pick(r, 'währung', 'waehrung', 'currency'),
      };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO clients (company_id, name, contact_name, email, phone, address1, postal_code, city, country, vat_number, currency)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        ctx.company.id, rec.name, rec.contact_name, rec.email, rec.phone, rec.address1, rec.postal_code, rec.city, rec.country, rec.vat_number, rec.currency
      );
    },
    template: {
      header: ['Name', 'Ansprechpartner', 'E-Mail', 'Telefon', 'Straße', 'PLZ', 'Ort', 'Land', 'USt-IdNr.', 'Währung'],
      example: ['Musterfirma GmbH', 'Max Mustermann', 'info@muster.de', '030 123456', 'Musterstr. 1', '10115', 'Berlin', 'Deutschland', 'DE123456789', 'EUR'],
    },
  },

  products: {
    entity: 'product',
    label: 'Produkte',
    async prepare(r, ctx) {
      const name = pick(r, 'bezeichnung', 'name', 'artikel', 'produkt');
      if (!name) throw new Error('Label missing');
      const dup = await ctx.q.get('SELECT id FROM products WHERE company_id=? AND lower(name)=lower(?)', ctx.company.id, name);
      if (dup) return { duplicate: `Product “${name}” already exists` };
      return {
        name,
        description: pick(r, 'beschreibung', 'description'),
        price: readNumber(pick(r, 'preis', 'price', 'einzelpreis'), 'Price'),
        unit: pick(r, 'einheit', 'unit') || 'Stk.',
        tax_rate: readTaxRate(pick(r, 'steuersatz', 'ust', 'tax', 'tax_rate')),
      };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO products (company_id, name, description, price, unit, tax_rate) VALUES (?,?,?,?,?,?)`,
        ctx.company.id, rec.name, rec.description, rec.price, rec.unit, rec.tax_rate
      );
    },
    template: {
      header: ['Bezeichnung', 'Beschreibung', 'Preis', 'Einheit', 'Steuersatz'],
      example: ['Webentwicklung', 'Stundensatz', '95', 'Std.', '19'],
    },
  },

  expenses: {
    entity: 'expense',
    label: 'Ausgaben',
    async prepare(r, ctx) {
      const amount = readNumber(pick(r, 'betrag', 'amount', 'brutto'), 'Amount', null);
      if (amount === null) throw new Error('Amount missing');
      if (amount === 0) throw new Error('Amount must not be 0');
      const date = readDate(pick(r, 'datum', 'date', 'expense_date'), 'Date', today());
      assertPeriodOpen(ctx.company, date);
      // Day of payment, "offen" for not paid yet; without a value the document date counts (see src/expensePayment.js)
      const payment = pick(r, 'bezahlt am', 'bezahlt_am', 'zahlungsdatum', 'payment_date', 'paid on');
      const open = /^(offen|open)$/i.test(String(payment || '').trim());
      const paid = open ? null : readDate(payment, 'Payment date', null);
      if (paid) assertPeriodOpen(ctx.company, paid);
      const c = clientRef(r);
      const billable = parseBool(pick(r, 'abrechenbar', 'billable'));
      if (billable === undefined) throw new Error('Billable: please enter “yes” or “no”');
      return {
        client_id: c.name ? await findClient(ctx, c.name, c.email) : null,
        vendor: pick(r, 'lieferant', 'vendor', 'händler', 'haendler'),
        category: pick(r, 'kategorie', 'category'),
        amount: round(amount),
        tax_amount: round(readNumber(pick(r, 'steuerbetrag', 'steuer', 'mwst', 'tax_amount'), 'Tax amount')),
        expense_date: date,
        currency: pick(r, 'währung', 'waehrung', 'currency') || ctx.company.currency || 'EUR',
        notes: pick(r, 'notiz', 'notizen', 'notes'),
        billable: !!billable,
        payment_date: paid,
        payment_open: open,
      };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO expenses (company_id, client_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable, payment_date, payment_open)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        ctx.company.id, rec.client_id, rec.vendor, rec.category, rec.amount, rec.tax_amount, rec.expense_date, rec.currency, rec.notes, rec.billable,
        rec.payment_date, rec.payment_open
      );
    },
    template: {
      header: ['Datum', 'Lieferant', 'Kategorie', 'Betrag', 'Steuerbetrag', 'Währung', 'Kunde', 'Abrechenbar', 'Notiz', 'Bezahlt am'],
      example: ['2025-01-15', 'Büro GmbH', 'Bürobedarf', '119,00', '19,00', 'EUR', '', 'nein', 'Druckerpapier', '2025-01-20'],
    },
  },

  projects: {
    entity: 'project',
    label: 'Projekte',
    async prepare(r, ctx) {
      const name = pick(r, 'name', 'projekt', 'projektname');
      if (!name) throw new Error('Project name missing');
      const c = clientRef(r);
      const status = (pick(r, 'status') || 'active').toLowerCase();
      if (!['active', 'completed', 'archived'].includes(status)) throw new Error(`Status “${status}” unknown (active, completed, archived)`);
      return {
        client_id: c.name ? await findClient(ctx, c.name, c.email) : null,
        name,
        description: pick(r, 'beschreibung', 'description'),
        budget: round(readNumber(pick(r, 'budget'), 'Budget')),
        hourly_rate: round(readNumber(pick(r, 'stundensatz', 'hourly_rate'), 'Hourly rate')),
        start_date: readDate(pick(r, 'start', 'startdatum', 'start_date'), 'Start'),
        due_date: readDate(pick(r, 'fällig', 'faellig', 'ende', 'due_date'), 'Due'),
        status,
      };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO projects (company_id, client_id, name, description, budget, hourly_rate, start_date, due_date, status)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        ctx.company.id, rec.client_id, rec.name, rec.description, rec.budget, rec.hourly_rate, rec.start_date, rec.due_date, rec.status
      );
    },
    template: {
      header: ['Name', 'Kunde', 'Beschreibung', 'Budget', 'Stundensatz', 'Start', 'Fällig', 'Status'],
      example: ['Website-Relaunch', 'Musterfirma GmbH', 'Neuer Webauftritt', '5000', '95', '2025-01-01', '2025-06-30', 'active'],
    },
  },

  tasks: {
    entity: 'task',
    label: 'Aufgaben',
    async prepare(r, ctx) {
      const project = pick(r, 'projekt', 'project', 'projektname');
      if (!project) throw new Error('Project missing');
      const description = pick(r, 'beschreibung', 'aufgabe', 'description', 'name');
      if (!description) throw new Error('Description missing');
      const billable = parseBool(pick(r, 'abrechenbar', 'billable'));
      if (billable === undefined) throw new Error('Billable: please enter “yes” or “no”');
      return {
        project_id: await findProject(ctx, project),
        description,
        billable: billable === null ? true : billable,
        hourly_rate: round(readNumber(pick(r, 'stundensatz', 'hourly_rate'), 'Hourly rate')),
        status: pick(r, 'status') || 'open',
      };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO tasks (company_id, project_id, description, billable, hourly_rate, status) VALUES (?,?,?,?,?,?)`,
        ctx.company.id, rec.project_id, rec.description, rec.billable, rec.hourly_rate, rec.status
      );
    },
    template: {
      header: ['Projekt', 'Beschreibung', 'Abrechenbar', 'Stundensatz', 'Status'],
      example: ['Website-Relaunch', 'Konzept und Design', 'ja', '95', 'open'],
    },
  },

  vendors: {
    entity: 'vendor',
    label: 'Lieferanten',
    async prepare(r, ctx) {
      const name = pick(r, 'name', 'firma', 'lieferant');
      if (!name) throw new Error('Name missing');
      const dup = await ctx.q.get('SELECT id FROM vendors WHERE company_id=? AND lower(name)=lower(?)', ctx.company.id, name);
      if (dup) return { duplicate: `Vendor “${name}” already exists` };
      return {
        name,
        contact_name: pick(r, 'ansprechpartner', 'contact', 'contact_name'),
        email: pick(r, 'email', 'e-mail'),
        phone: pick(r, 'telefon', 'phone'),
        address1: pick(r, 'straße', 'strasse', 'address', 'adresse'),
        postal_code: pick(r, 'plz', 'postal_code', 'zip'),
        city: pick(r, 'ort', 'city', 'stadt'),
        country: pick(r, 'land', 'country'),
        vat_number: pick(r, 'ust-idnr', 'ust-idnr.', 'ust-id', 'ust_id', 'vat', 'vat_number'),
        iban: String(pick(r, 'iban')).replace(/\s+/g, '').toUpperCase(),
        notes: pick(r, 'notiz', 'notizen', 'notes'),
      };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO vendors (company_id, name, contact_name, email, phone, address1, postal_code, city, country, vat_number, iban, notes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        ctx.company.id, rec.name, rec.contact_name, rec.email, rec.phone, rec.address1, rec.postal_code, rec.city, rec.country, rec.vat_number, rec.iban, rec.notes
      );
    },
    template: {
      header: ['Name', 'Ansprechpartner', 'E-Mail', 'Telefon', 'Straße', 'PLZ', 'Ort', 'Land', 'USt-IdNr.', 'IBAN', 'Notiz'],
      example: ['Büro GmbH', 'Erika Muster', 'rechnung@buero.de', '030 987654', 'Lagerweg 5', '10115', 'Berlin', 'Deutschland', 'DE987654321', 'DE02120300000000202051', 'Bürobedarf'],
    },
  },

  time_entries: {
    entity: 'time_entry',
    label: 'Zeiteinträge',
    async prepare(r, ctx) {
      const entry_date = readDate(pick(r, 'datum', 'date', 'entry_date'), 'Date', today());
      const minutes = readDuration(r);
      const project = pick(r, 'projekt', 'project', 'projektname');
      const task = pick(r, 'aufgabe', 'task');
      if (task && !project) throw new Error('Task given but no project');
      const project_id = project ? await findProject(ctx, project) : null;
      const task_id = task ? await findTask(ctx, project_id, task) : null;
      const billable = parseBool(pick(r, 'abrechenbar', 'billable'));
      if (billable === undefined) throw new Error('Billable: please enter “yes” or “no”');
      const rateRaw = pick(r, 'stundensatz', 'hourly_rate');
      let hourly_rate;
      if (rateRaw !== '') {
        hourly_rate = round(readNumber(rateRaw, 'Hourly rate'));
      } else {
        // as with the live timer: rate of the task, otherwise of the project
        const t = task_id ? await ctx.q.get('SELECT hourly_rate FROM tasks WHERE id=?', task_id) : null;
        const p = project_id ? await ctx.q.get('SELECT hourly_rate FROM projects WHERE id=?', project_id) : null;
        hourly_rate = round(Number(t && t.hourly_rate) || Number(p && p.hourly_rate) || 0);
      }
      const description = pick(r, 'beschreibung', 'tätigkeit', 'taetigkeit', 'description');
      const dup = await ctx.q.get(
        `SELECT id FROM time_entries WHERE company_id=? AND user_id=? AND entry_date=? AND minutes=? AND description=?
           AND project_id IS NOT DISTINCT FROM ?::int AND task_id IS NOT DISTINCT FROM ?::int`,
        ctx.company.id, ctx.user.id, entry_date, minutes, description, project_id, task_id
      );
      if (dup) return { duplicate: `Time entry of ${entry_date} (${minutes} min) already exists` };
      return { project_id, task_id, entry_date, minutes, description, billable: billable === null ? true : billable, hourly_rate };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO time_entries (company_id, project_id, task_id, user_id, entry_date, minutes, description, billable, hourly_rate)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        ctx.company.id, rec.project_id, rec.task_id, ctx.user.id, rec.entry_date, rec.minutes, rec.description, rec.billable, rec.hourly_rate
      );
    },
    template: {
      header: ['Datum', 'Projekt', 'Aufgabe', 'Dauer', 'Beschreibung', 'Abrechenbar', 'Stundensatz'],
      example: ['2025-01-15', 'Website-Relaunch', 'Konzept und Design', '1,5', 'Workshop mit dem Kunden', 'ja', ''],
    },
  },
};

const newResult = (dryRun) => ({ created: 0, skipped: 0, errors: [], warnings: [], dry_run: dryRun });

/** All rows in one transaction, one SAVEPOINT per row; a dry run rolls back at the end. */
async function runSimple(def, rows, ctx) {
  const res = newResult(ctx.dryRun);
  try {
    await db.tx(async (t) => {
      const c = { ...ctx, q: t };
      for (let i = 0; i < rows.length; i++) {
        const n = i + 1;
        await t.exec('SAVEPOINT import_row');
        try {
          const rec = await def.prepare(rows[i], c);
          if (rec.duplicate) {
            res.skipped++;
            res.warnings.push({ row: n, message: rec.duplicate });
          } else {
            await def.insert(rec, c);
            res.created++;
          }
          await t.exec('RELEASE SAVEPOINT import_row');
        } catch (e) {
          await t.exec('ROLLBACK TO SAVEPOINT import_row');
          res.skipped++;
          // Do not deliver database errors (SQLSTATE in e.code) raw – table/column names, values
          res.errors.push({ row: n, message: e.code && !e.status ? 'Row could not be saved (invalid values).' : e.message });
        }
      }
      if (ctx.dryRun) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  if (!ctx.dryRun && res.created) {
    await log(ctx.company.id, ctx.user.id, def.entity, null, 'imported', `${res.created} ${def.label} importiert`);
  }
  return res;
}

/* ------------------------------------------------------------------ *
 * Payments: one booking per row (a transaction of its own per row)
 * ------------------------------------------------------------------ */

async function runPayments(rows, ctx) {
  const res = newResult(ctx.dryRun);
  const pending = new Map(); // dry run: amounts already "booked" per invoice
  for (let i = 0; i < rows.length; i++) {
    const n = i + 1;
    const r = rows[i];
    try {
      const number = pick(r, 'rechnungsnummer', 'rechnung', 'invoice', 'invoice_number', 'belegnummer');
      if (!number) throw new Error('Invoice number missing');
      const found = await db.all('SELECT * FROM invoices WHERE company_id=? AND number=? LIMIT 2', ctx.company.id, number);
      if (!found.length) throw new Error(`Invoice “${number}” not found`);
      if (found.length > 1) throw new Error(`Invoice number “${number}” is not unique`);
      const inv = found[0];
      if (inv.invoice_type === 'credit') throw new Error(`“${number}” is a credit note – no payments are posted to it`);
      if (['draft', 'cancelled'].includes(inv.status)) {
        throw new Error(`Invoice “${number}” is ${inv.status === 'draft' ? 'a draft' : 'cancelled'} – payments only on sent invoices`);
      }
      const amount = round(readNumber(pick(r, 'betrag', 'amount'), 'Amount', null));
      if (!(amount > 0)) throw new Error(pick(r, 'betrag', 'amount') === '' ? 'Amount missing' : 'Amount must be greater than 0');
      const date = readDate(pick(r, 'datum', 'date', 'payment_date', 'zahldatum'), 'Date', today());
      assertPeriodOpen(ctx.company, date);
      const method = readMethod(pick(r, 'methode', 'zahlungsart', 'method'));
      const open = round(openAmount(inv) - (pending.get(inv.id) || 0));
      const discount = readDiscount(readNumber(pick(r, 'skonto', 'cash_discount'), 'Cash discount'));
      assertDiscountAllowed(ctx.company, inv, discount);
      const settled = round(amount + discount);
      if (settled > open + 0.005) throw new Error(`Amount ${settled} exceeds the open amount ${open} of invoice “${number}”`);
      if (ctx.dryRun) {
        pending.set(inv.id, round((pending.get(inv.id) || 0) + settled));
      } else {
        const pay = await db.tx((t) =>
          docs.insertPayment(ctx.company, t, {
            client_id: inv.client_id,
            invoice_id: inv.id,
            date,
            amount,
            method,
            transaction_reference: pick(r, 'referenz', 'transaktion', 'verwendungszweck', 'transaction_reference'),
            notes: pick(r, 'notiz', 'notizen', 'notes'),
            cash_discount: discount,
          })
        );
        await log(ctx.company.id, ctx.user.id, 'payment', pay.id, 'created', `Zahlung über ${amount} ${inv.currency || ctx.company.currency}${discount ? ` und Skonto ${discount} ${inv.currency || ctx.company.currency}` : ''} auf ${number} erfasst (CSV-Import)`);
      }
      res.created++;
    } catch (e) {
      res.skipped++;
      res.errors.push({ row: n, message: e.message });
    }
  }
  return res;
}

/* ------------------------------------------------------------------ *
 * Documents (invoices/quotes): several rows with the same number = one document
 * ------------------------------------------------------------------ */

const DOC_NUMBER_KEYS = ['belegnummer', 'nummer', 'number', 'referenz', 'reference'];

const DOC_KINDS = {
  invoices: {
    entity: 'invoice',
    label: 'Rechnungen',
    numberKeys: ['rechnungsnummer', ...DOC_NUMBER_KEYS],
    dateKeys: ['datum', 'rechnungsdatum', 'invoice_date', 'date'],
    dueKeys: ['fällig', 'faellig', 'fälligkeit', 'faelligkeit', 'zahlungsziel', 'due_date'],
    serviceFromKeys: ['leistung von', 'leistungsdatum', 'leistungsbeginn', 'service_from', 'service_date'],
    serviceToKeys: ['leistung bis', 'leistungsende', 'service_to'],
    create: (company, data) => docs.createInvoice(company, data),
    template: {
      header: ['Rechnungsnummer', 'Kunde', 'Datum', 'Fällig', 'Leistung von', 'Leistung bis', 'Währung', 'Beschreibung', 'Menge', 'Einzelpreis', 'Steuersatz', 'Rabatt', 'Notiz'],
      examples: [
        ['ALT-1001', 'Musterfirma GmbH', '2025-01-15', '2025-01-29', '2025-01-02', '2025-01-14', 'EUR', 'Webentwicklung', '10', '95', '19', '', 'Altbeleg aus Altsystem'],
        ['ALT-1001', '', '', '', '', '', '', 'Hosting Januar', '1', '25', '19', '', ''],
      ],
    },
  },
  quotes: {
    entity: 'quote',
    label: 'Angebote',
    numberKeys: ['angebotsnummer', ...DOC_NUMBER_KEYS],
    dateKeys: ['datum', 'angebotsdatum', 'quote_date', 'date'],
    dueKeys: ['gültig bis', 'gueltig bis', 'gültig_bis', 'gueltig_bis', 'valid_until'],
    create: (company, data) => docs.createQuote(company, data),
    template: {
      header: ['Angebotsnummer', 'Kunde', 'Datum', 'Gültig bis', 'Beschreibung', 'Menge', 'Einzelpreis', 'Steuersatz', 'Rabatt', 'Notiz'],
      examples: [
        ['ANG-ALT-1', 'Musterfirma GmbH', '2025-01-10', '2025-02-10', 'Konzeption', '8', '95', '19', '', 'Altes Angebot'],
        ['ANG-ALT-1', '', '', '', 'Umsetzung', '20', '95', '19', '10', ''],
      ],
    },
  },
};

/** Check an item row → item for calculateTotals. */
function readLine(r) {
  const description = pick(r, 'beschreibung', 'position', 'bezeichnung', 'description');
  if (!description) throw new Error('Line description missing');
  const quantity = readNumber(pick(r, 'menge', 'anzahl', 'quantity'), 'Quantity', 1);
  if (quantity === 0) throw new Error('Quantity must not be 0');
  const discount = readNumber(pick(r, 'rabatt', 'discount'), 'Discount');
  if (discount < 0 || discount > 100) throw new Error(`Discount ${discount} is outside 0–100`);
  return {
    description,
    quantity,
    unit_price: readNumber(pick(r, 'einzelpreis', 'preis', 'price', 'unit_price'), 'Unit price'),
    tax_rate: readTaxRate(pick(r, 'steuersatz', 'ust', 'tax', 'tax_rate')),
    discount,
    taxed: readNumber(pick(r, 'steuersatz', 'ust', 'tax', 'tax_rate'), 'Tax rate', 0) > 0,
  };
}

/**
 * Always create documents as a DRAFT with a NEW number from the number range. The original number is in the
 * notes as "Import: <number>". Header data comes from the first row of a document.
 */
async function runDocuments(def, rows, ctx) {
  const res = newResult(ctx.dryRun);
  res.documents = [];
  const groups = new Map();
  rows.forEach((r, i) => {
    const key = pick(r, ...def.numberKeys);
    if (!key) {
      res.skipped++;
      res.errors.push({ row: i + 1, message: 'Document number/reference missing (same number = same document)' });
      return;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ n: i + 1, r });
  });

  for (const [source, lines] of groups) {
    const head = lines[0].r;
    const errs = [];
    let header = null;
    try {
      const c = clientRef(head);
      if (!c.name) throw new Error('Client missing');
      const date = readDate(pick(head, ...def.dateKeys), 'Date', today());
      assertPeriodOpen(ctx.company, date);
      header = {
        client_id: await findClient(ctx, c.name, c.email),
        date,
        due: readDate(pick(head, ...def.dueKeys), 'Due date/validity'),
        notes: pick(head, 'notiz', 'notizen', 'notes'),
        service: def.entity === 'invoice'
          ? readServiceDates({
              service_from: readDate(pick(head, ...def.serviceFromKeys), 'Date of supply'),
              service_to: readDate(pick(head, ...def.serviceToKeys), 'Date of supply'),
            })
          : null,
        currency: def.entity === 'invoice' ? pick(head, 'währung', 'waehrung', 'currency') : '',
      };
    } catch (e) {
      errs.push({ row: lines[0].n, message: e.message });
    }
    const items = [];
    for (const { n, r } of lines) {
      try {
        items.push(readLine(r));
      } catch (e) {
        errs.push({ row: n, message: e.message });
      }
    }
    if (errs.length) {
      res.skipped++;
      res.errors.push(...errs);
      continue;
    }
    // Small business: an empty rate means no VAT, but a document whose file names VAT was issued with VAT
    const resolved = await docs.resolveTaxMode(db, ctx.company, {
      client_id: header.client_id, invoice_date: header.date, ...(header.service ? { service_from: header.service.from, service_to: header.service.to } : {}),
    });
    const keepVat = resolved === 'small_business' && items.some((it) => it.taxed);
    for (const it of items) delete it.taxed;
    if (keepVat) res.warnings.push({ row: lines[0].n, message: 'The document keeps the VAT from the file although the exemption for small businesses applies.' });
    if (ctx.dryRun) {
      res.created++;
      continue;
    }
    try {
      const notes = [header.notes, `Import: ${source}`].filter(Boolean).join('\n');
      const data = { client_id: header.client_id, status: 'draft', notes, items, tax_mode: keepVat ? 'standard' : resolved };
      if (def.entity === 'invoice') {
        data.invoice_date = header.date;
        data.due_date = header.due;
        data.service_from = header.service.from;
        data.service_to = header.service.to;
        // The file knows no cash discount: do not promise one that the original did not offer
        data.cash_discount_percent = null;
        if (header.currency) data.currency = header.currency;
      } else {
        data.quote_date = header.date;
        data.valid_until = header.due;
      }
      const doc = await def.create(ctx.company, data);
      await log(ctx.company.id, ctx.user.id, def.entity, doc.id, 'created', `${def.entity === 'invoice' ? 'Rechnung' : 'Angebot'} ${doc.number} als Entwurf importiert (Ursprung: ${source})`);
      await archive.archiveDocument(ctx.company, def.entity, doc, ctx.user.id).catch((e) => console.error('GoBD archiving:', e.message));
      res.created++;
      res.documents.push({ id: doc.id, number: doc.number, source });
    } catch (e) {
      res.skipped++;
      res.errors.push({ row: lines[0].n, message: e.message });
    }
  }
  res.errors.sort((a, b) => a.row - b.row);
  if (!ctx.dryRun && res.created) {
    await log(ctx.company.id, ctx.user.id, def.entity, null, 'imported', `${res.created} ${def.label} importiert`);
  }
  return res;
}

/* ------------------------------------------------------------------ *
 * Public API
 * ------------------------------------------------------------------ */

const KIND_NAMES = ['clients', 'products', 'expenses', 'payments', 'projects', 'tasks', 'vendors', 'time_entries', 'quotes', 'invoices'];

const paymentTemplate = {
  header: ['Rechnungsnummer', 'Betrag', 'Datum', 'Methode', 'Referenz', 'Notiz', 'Skonto'],
  example: ['RE-2025-0001', '119,00', '2025-02-01', 'bank_transfer', 'Überweisung 4711', '', ''],
};

const isKind = (kind) => KIND_NAMES.includes(kind);

/** Cell for the template (in quotation marks if needed). */
const cell = (v) => (/[;"\n\r]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);

/** Template CSV (BOM + header row + example row[s]) or null for an unknown kind. */
function templateCsv(kind) {
  if (!isKind(kind)) return null;
  const t = kind === 'payments' ? paymentTemplate : (simple[kind] || DOC_KINDS[kind]).template;
  const examples = t.examples || [t.example];
  return '﻿' + [t.header, ...examples].map((row) => row.map(cell).join(';')).join('\n') + '\n';
}

/**
 * Runs an import.
 * @param {string} kind one of `KIND_NAMES`
 * @param {{ csv: string, dryRun: boolean, company: any, user: any }} opts
 * @returns {Promise<{created:number, skipped:number, errors:{row:number,message:string}[],
 *   warnings:{row:number,message:string}[], dry_run:boolean, documents?:any[]}>}
 */
async function runImport(kind, { csv, dryRun, company, user }) {
  const rows = parseCsv(csv);
  if (rows.length > MAX_ROWS) {
    throw Object.assign(new Error(`At most ${MAX_ROWS} rows per import allowed (found: ${rows.length}). Please split the file.`), { status: 400 });
  }
  const ctx = { company, user, dryRun: !!dryRun, cache: new Map(), q: db };
  if (simple[kind]) return runSimple(simple[kind], rows, ctx);
  if (kind === 'payments') return runPayments(rows, ctx);
  return runDocuments(DOC_KINDS[kind], rows, ctx);
}

module.exports = { runImport, templateCsv, isKind, KIND_NAMES, MAX_ROWS };
