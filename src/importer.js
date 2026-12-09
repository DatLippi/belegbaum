'use strict';

/**
 * CSV-Import: konfigurationsgetrieben.
 *
 * Pro Art (`KINDS`) gibt es eine Definition mit Vorlage (Kopfzeile + Beispiel) und einer
 * Ausführung. Zwei Ausführungsarten:
 *
 *  - Einfache Arten (Kunden, Produkte, Ausgaben, Projekte, Aufgaben, Lieferanten, Zeiteinträge): alle Zeilen laufen in
 *    EINER Transaktion; jede Zeile hat einen SAVEPOINT, damit ein fehlerhafter Datensatz
 *    (Validierung oder Datenbankfehler) nur diese Zeile verwirft. Beim Trockenlauf wird die
 *    Transaktion am Ende zurückgerollt – so meldet er auch Datenbankfehler zuverlässig.
 *  - Belegarten (Rechnungen, Angebote) und Zahlungen nutzen `documents.createInvoice/-Quote`
 *    bzw. `insertPayment`, die intern eigene Transaktionen (Nummernkreis, Positionen, Bestand)
 *    öffnen und nicht verschachtelbar sind. Deshalb wird dort beleg- bzw. zeilenweise
 *    gebucht und jeder Fehler einzeln berichtet; bereits gebuchte Belege bleiben bestehen.
 *    Der Trockenlauf validiert nur (ohne zu schreiben, Nummernkreis bleibt unberührt).
 *
 * Zeilenzählung in Fehlermeldungen: 1-basiert über die Datenzeilen, die Kopfzeile zählt nicht
 * (Zeile 1 = erste Zeile unter der Kopfzeile; leere Zeilen werden nicht mitgezählt).
 */

const db = require('./db');
const docs = require('./documents');
const archive = require('./archive');
const { parseCsv, numStrict, parseDate, parseBool, pick } = require('./csv');
const { round, log, assertPeriodOpen, businessToday } = require('./utils');
const { METHODS, METHOD_LABEL } = require('./payments');

const MAX_ROWS = 5000;
const DEFAULT_TAX = 19;

class DryRun extends Error {}

const today = () => businessToday();

/* ------------------------------------------------------------------ *
 * Feld-Helfer (werfen Fehler mit deutscher Meldung → Zeilenfehler)
 * ------------------------------------------------------------------ */

/** Zahl lesen: leer → `fallback`, ungültig → Fehler. */
function readNumber(value, label, fallback = 0) {
  const n = numStrict(value);
  if (n === null) return fallback;
  if (Number.isNaN(n)) throw new Error(`${label} „${value}“ ist keine gültige Zahl`);
  return n;
}

/** Datum lesen: leer → `fallback`, ungültig → Fehler. */
function readDate(value, label, fallback = null) {
  const d = parseDate(value);
  if (d === null) throw new Error(`${label} „${value}“ ist kein gültiges Datum (erlaubt: JJJJ-MM-TT oder TT.MM.JJJJ)`);
  return d || fallback;
}

/** Steuersatz: leer → 19 %, sonst 0–100 (0 ist erlaubt). */
function readTaxRate(value) {
  const n = readNumber(value, 'Steuersatz', DEFAULT_TAX);
  if (n < 0 || n > 100) throw new Error(`Steuersatz ${n} liegt außerhalb von 0–100`);
  return n;
}

/** Kunde per Name (optional E-Mail zur Unterscheidung) – ausschließlich innerhalb der Firma. */
async function findClient(ctx, name, email = '') {
  const key = `client|${name.toLowerCase()}|${email.toLowerCase()}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  let rows = await ctx.q.all('SELECT id, email FROM clients WHERE company_id=? AND lower(name)=lower(?) ORDER BY id', ctx.company.id, name);
  if (email) rows = rows.filter((r) => String(r.email).toLowerCase() === email.toLowerCase());
  if (!rows.length) throw new Error(`Kunde „${name}“ nicht gefunden`);
  if (rows.length > 1) throw new Error(`Kunde „${name}“ ist nicht eindeutig (mehrere Treffer) – Spalte „Kunden-E-Mail“ ausfüllen`);
  ctx.cache.set(key, rows[0].id);
  return rows[0].id;
}

async function findProject(ctx, name) {
  const key = `project|${name.toLowerCase()}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const rows = await ctx.q.all('SELECT id FROM projects WHERE company_id=? AND lower(name)=lower(?) ORDER BY id', ctx.company.id, name);
  if (!rows.length) throw new Error(`Projekt „${name}“ nicht gefunden`);
  if (rows.length > 1) throw new Error(`Projekt „${name}“ ist nicht eindeutig (mehrere Projekte mit diesem Namen)`);
  ctx.cache.set(key, rows[0].id);
  return rows[0].id;
}

/** Aufgabe per Beschreibung innerhalb eines Projekts. */
async function findTask(ctx, projectId, description) {
  const key = `task|${projectId}|${description.toLowerCase()}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const rows = await ctx.q.all(
    'SELECT id FROM tasks WHERE company_id=? AND project_id=? AND lower(description)=lower(?) ORDER BY id',
    ctx.company.id,
    projectId,
    description
  );
  if (!rows.length) throw new Error(`Aufgabe „${description}“ im Projekt nicht gefunden`);
  if (rows.length > 1) throw new Error(`Aufgabe „${description}“ ist im Projekt nicht eindeutig`);
  ctx.cache.set(key, rows[0].id);
  return rows[0].id;
}

/** Dauer in Minuten: Spalte „Minuten“ oder „Dauer“/„Stunden“ als Dezimalstunden (1,5) bzw. H:MM (1:30). */
function readDuration(r) {
  const minutes = pick(r, 'minuten', 'minutes');
  let m;
  if (minutes !== '') {
    m = readNumber(minutes, 'Minuten');
  } else {
    const raw = String(pick(r, 'dauer', 'stunden', 'duration', 'hours')).trim();
    if (!raw) throw new Error('Dauer fehlt (Spalte „Dauer“ in Stunden, z. B. 1,5 oder 1:30)');
    const hm = /^(\d+):([0-5]\d)$/.exec(raw);
    m = hm ? Number(hm[1]) * 60 + Number(hm[2]) : readNumber(raw, 'Dauer') * 60;
  }
  m = Math.round(m);
  if (!(m > 0)) throw new Error('Dauer muss größer als 0 sein');
  if (m > 24 * 60) throw new Error(`Dauer ${m} Minuten liegt über 24 Stunden – bitte je Tag einen Eintrag`);
  return m;
}

const clientRef = (r) => ({
  name: pick(r, 'kunde', 'kundenname', 'client', 'client_name'),
  email: pick(r, 'kunden-email', 'kunden_email', 'kunde_email', 'client_email'),
});

/** Zahlungsart aus technischem Wert oder deutscher Bezeichnung; leer → Überweisung. */
function readMethod(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return 'bank_transfer';
  if (METHODS.includes(v)) return v;
  const byLabel = METHODS.find((m) => METHOD_LABEL[m].toLowerCase() === v);
  if (byLabel) return byLabel;
  const alias = { überweisung: 'bank_transfer', ueberweisung: 'bank_transfer', bar: 'cash', kreditkarte: 'credit_card', lastschrift: 'sepa', scheck: 'check', sonstiges: 'other' };
  if (alias[v]) return alias[v];
  throw new Error(`Zahlungsart „${value}“ unbekannt (erlaubt: ${METHODS.join(', ')})`);
}

/* ------------------------------------------------------------------ *
 * Einfache Arten: prepare() validiert/löst Verweise auf, insert() schreibt.
 * prepare() darf `{ duplicate: 'Hinweis' }` liefern → Zeile wird übersprungen.
 * ------------------------------------------------------------------ */

const simple = {
  clients: {
    entity: 'client',
    label: 'Kunden',
    async prepare(r, ctx) {
      const name = pick(r, 'name', 'firma', 'kunde');
      if (!name) throw new Error('Name fehlt');
      const email = pick(r, 'email', 'e-mail');
      const dup = await ctx.q.get(
        'SELECT id FROM clients WHERE company_id=? AND lower(name)=lower(?) AND lower(email)=lower(?)',
        ctx.company.id,
        name,
        email
      );
      if (dup) return { duplicate: `Kunde „${name}“${email ? ` (${email})` : ''} existiert bereits` };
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
      if (!name) throw new Error('Bezeichnung fehlt');
      const dup = await ctx.q.get('SELECT id FROM products WHERE company_id=? AND lower(name)=lower(?)', ctx.company.id, name);
      if (dup) return { duplicate: `Produkt „${name}“ existiert bereits` };
      return {
        name,
        description: pick(r, 'beschreibung', 'description'),
        price: readNumber(pick(r, 'preis', 'price', 'einzelpreis'), 'Preis'),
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
      const amount = readNumber(pick(r, 'betrag', 'amount', 'brutto'), 'Betrag', null);
      if (amount === null) throw new Error('Betrag fehlt');
      if (amount === 0) throw new Error('Betrag darf nicht 0 sein');
      const date = readDate(pick(r, 'datum', 'date', 'expense_date'), 'Datum', today());
      assertPeriodOpen(ctx.company, date);
      const c = clientRef(r);
      const billable = parseBool(pick(r, 'abrechenbar', 'billable'));
      if (billable === undefined) throw new Error('Abrechenbar: bitte „ja“ oder „nein“ angeben');
      return {
        client_id: c.name ? await findClient(ctx, c.name, c.email) : null,
        vendor: pick(r, 'lieferant', 'vendor', 'händler', 'haendler'),
        category: pick(r, 'kategorie', 'category'),
        amount: round(amount),
        tax_amount: round(readNumber(pick(r, 'steuerbetrag', 'steuer', 'mwst', 'tax_amount'), 'Steuerbetrag')),
        expense_date: date,
        currency: pick(r, 'währung', 'waehrung', 'currency') || ctx.company.currency || 'EUR',
        notes: pick(r, 'notiz', 'notizen', 'notes'),
        billable: !!billable,
      };
    },
    async insert(rec, ctx) {
      await ctx.q.run(
        `INSERT INTO expenses (company_id, client_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        ctx.company.id, rec.client_id, rec.vendor, rec.category, rec.amount, rec.tax_amount, rec.expense_date, rec.currency, rec.notes, rec.billable
      );
    },
    template: {
      header: ['Datum', 'Lieferant', 'Kategorie', 'Betrag', 'Steuerbetrag', 'Währung', 'Kunde', 'Abrechenbar', 'Notiz'],
      example: ['2025-01-15', 'Büro GmbH', 'Bürobedarf', '119,00', '19,00', 'EUR', '', 'nein', 'Druckerpapier'],
    },
  },

  projects: {
    entity: 'project',
    label: 'Projekte',
    async prepare(r, ctx) {
      const name = pick(r, 'name', 'projekt', 'projektname');
      if (!name) throw new Error('Projektname fehlt');
      const c = clientRef(r);
      const status = (pick(r, 'status') || 'active').toLowerCase();
      if (!['active', 'completed', 'archived'].includes(status)) throw new Error(`Status „${status}“ unbekannt (active, completed, archived)`);
      return {
        client_id: c.name ? await findClient(ctx, c.name, c.email) : null,
        name,
        description: pick(r, 'beschreibung', 'description'),
        budget: round(readNumber(pick(r, 'budget'), 'Budget')),
        hourly_rate: round(readNumber(pick(r, 'stundensatz', 'hourly_rate'), 'Stundensatz')),
        start_date: readDate(pick(r, 'start', 'startdatum', 'start_date'), 'Start'),
        due_date: readDate(pick(r, 'fällig', 'faellig', 'ende', 'due_date'), 'Fällig'),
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
      if (!project) throw new Error('Projekt fehlt');
      const description = pick(r, 'beschreibung', 'aufgabe', 'description', 'name');
      if (!description) throw new Error('Beschreibung fehlt');
      const billable = parseBool(pick(r, 'abrechenbar', 'billable'));
      if (billable === undefined) throw new Error('Abrechenbar: bitte „ja“ oder „nein“ angeben');
      return {
        project_id: await findProject(ctx, project),
        description,
        billable: billable === null ? true : billable,
        hourly_rate: round(readNumber(pick(r, 'stundensatz', 'hourly_rate'), 'Stundensatz')),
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
      if (!name) throw new Error('Name fehlt');
      const dup = await ctx.q.get('SELECT id FROM vendors WHERE company_id=? AND lower(name)=lower(?)', ctx.company.id, name);
      if (dup) return { duplicate: `Lieferant „${name}“ existiert bereits` };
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
      const entry_date = readDate(pick(r, 'datum', 'date', 'entry_date'), 'Datum', today());
      const minutes = readDuration(r);
      const project = pick(r, 'projekt', 'project', 'projektname');
      const task = pick(r, 'aufgabe', 'task');
      if (task && !project) throw new Error('Aufgabe angegeben, aber kein Projekt');
      const project_id = project ? await findProject(ctx, project) : null;
      const task_id = task ? await findTask(ctx, project_id, task) : null;
      const billable = parseBool(pick(r, 'abrechenbar', 'billable'));
      if (billable === undefined) throw new Error('Abrechenbar: bitte „ja“ oder „nein“ angeben');
      const rateRaw = pick(r, 'stundensatz', 'hourly_rate');
      let hourly_rate;
      if (rateRaw !== '') {
        hourly_rate = round(readNumber(rateRaw, 'Stundensatz'));
      } else {
        // wie beim Live-Timer: Satz der Aufgabe, sonst des Projekts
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
      if (dup) return { duplicate: `Zeiteintrag vom ${entry_date} (${minutes} min) existiert bereits` };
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

/** Alle Zeilen in einer Transaktion, je Zeile ein SAVEPOINT; Trockenlauf rollt am Ende zurück. */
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
          // Datenbankfehler (SQLSTATE in e.code) nicht roh ausliefern – Tabellen-/Spaltennamen, Werte
          res.errors.push({ row: n, message: e.code && !e.status ? 'Zeile konnte nicht gespeichert werden (ungültige Werte).' : e.message });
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
 * Zahlungen: eine Buchung pro Zeile (eigene Transaktion je Zeile)
 * ------------------------------------------------------------------ */

async function runPayments(rows, ctx) {
  const res = newResult(ctx.dryRun);
  const pending = new Map(); // Trockenlauf: bereits "gebuchte" Beträge je Rechnung
  for (let i = 0; i < rows.length; i++) {
    const n = i + 1;
    const r = rows[i];
    try {
      const number = pick(r, 'rechnungsnummer', 'rechnung', 'invoice', 'invoice_number', 'belegnummer');
      if (!number) throw new Error('Rechnungsnummer fehlt');
      const found = await db.all('SELECT * FROM invoices WHERE company_id=? AND number=? LIMIT 2', ctx.company.id, number);
      if (!found.length) throw new Error(`Rechnung „${number}“ nicht gefunden`);
      if (found.length > 1) throw new Error(`Rechnungsnummer „${number}“ ist nicht eindeutig`);
      const inv = found[0];
      if (inv.invoice_type === 'credit') throw new Error(`„${number}“ ist eine Gutschrift – darauf werden keine Zahlungen gebucht`);
      if (['draft', 'cancelled'].includes(inv.status)) {
        throw new Error(`Rechnung „${number}“ ist ${inv.status === 'draft' ? 'ein Entwurf' : 'storniert'} – Zahlungen nur auf versendete Rechnungen`);
      }
      const amount = round(readNumber(pick(r, 'betrag', 'amount'), 'Betrag', null));
      if (!(amount > 0)) throw new Error(pick(r, 'betrag', 'amount') === '' ? 'Betrag fehlt' : 'Betrag muss größer als 0 sein');
      const date = readDate(pick(r, 'datum', 'date', 'payment_date', 'zahldatum'), 'Datum', today());
      assertPeriodOpen(ctx.company, date);
      const method = readMethod(pick(r, 'methode', 'zahlungsart', 'method'));
      const open = round(inv.total - inv.amount_paid - (pending.get(inv.id) || 0));
      if (amount > open + 0.005) throw new Error(`Betrag ${amount} übersteigt den offenen Betrag ${open} der Rechnung „${number}“`);
      if (ctx.dryRun) {
        pending.set(inv.id, round((pending.get(inv.id) || 0) + amount));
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
          })
        );
        await log(ctx.company.id, ctx.user.id, 'payment', pay.id, 'created', `Zahlung über ${amount} ${inv.currency || ctx.company.currency} auf ${number} erfasst (CSV-Import)`);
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
 * Belege (Rechnungen/Angebote): mehrere Zeilen mit gleicher Nummer = ein Beleg
 * ------------------------------------------------------------------ */

const DOC_NUMBER_KEYS = ['belegnummer', 'nummer', 'number', 'referenz', 'reference'];

const DOC_KINDS = {
  invoices: {
    entity: 'invoice',
    label: 'Rechnungen',
    numberKeys: ['rechnungsnummer', ...DOC_NUMBER_KEYS],
    dateKeys: ['datum', 'rechnungsdatum', 'invoice_date', 'date'],
    dueKeys: ['fällig', 'faellig', 'fälligkeit', 'faelligkeit', 'zahlungsziel', 'due_date'],
    create: (company, data) => docs.createInvoice(company, data),
    template: {
      header: ['Rechnungsnummer', 'Kunde', 'Datum', 'Fällig', 'Währung', 'Beschreibung', 'Menge', 'Einzelpreis', 'Steuersatz', 'Rabatt', 'Notiz'],
      examples: [
        ['ALT-1001', 'Musterfirma GmbH', '2025-01-15', '2025-01-29', 'EUR', 'Webentwicklung', '10', '95', '19', '', 'Altbeleg aus Altsystem'],
        ['ALT-1001', '', '', '', '', 'Hosting Januar', '1', '25', '19', '', ''],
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

/** Positionszeile prüfen → Position für calculateTotals. */
function readLine(r) {
  const description = pick(r, 'beschreibung', 'position', 'bezeichnung', 'description');
  if (!description) throw new Error('Positionsbeschreibung fehlt');
  const quantity = readNumber(pick(r, 'menge', 'anzahl', 'quantity'), 'Menge', 1);
  if (quantity === 0) throw new Error('Menge darf nicht 0 sein');
  const discount = readNumber(pick(r, 'rabatt', 'discount'), 'Rabatt');
  if (discount < 0 || discount > 100) throw new Error(`Rabatt ${discount} liegt außerhalb von 0–100`);
  return {
    description,
    quantity,
    unit_price: readNumber(pick(r, 'einzelpreis', 'preis', 'price', 'unit_price'), 'Einzelpreis'),
    tax_rate: readTaxRate(pick(r, 'steuersatz', 'ust', 'tax', 'tax_rate')),
    discount,
  };
}

/**
 * Belege immer als ENTWURF mit NEUER Nummer aus dem Nummernkreis anlegen. Die Ursprungsnummer
 * steht als „Import: <Nummer>“ in den Notizen. Kopfdaten stammen aus der ersten Zeile eines Belegs.
 */
async function runDocuments(def, rows, ctx) {
  const res = newResult(ctx.dryRun);
  res.documents = [];
  const groups = new Map();
  rows.forEach((r, i) => {
    const key = pick(r, ...def.numberKeys);
    if (!key) {
      res.skipped++;
      res.errors.push({ row: i + 1, message: 'Belegnummer/Referenz fehlt (gleiche Nummer = gleicher Beleg)' });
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
      if (!c.name) throw new Error('Kunde fehlt');
      const date = readDate(pick(head, ...def.dateKeys), 'Datum', today());
      assertPeriodOpen(ctx.company, date);
      header = {
        client_id: await findClient(ctx, c.name, c.email),
        date,
        due: readDate(pick(head, ...def.dueKeys), 'Fälligkeit/Gültigkeit'),
        notes: pick(head, 'notiz', 'notizen', 'notes'),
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
    if (ctx.dryRun) {
      res.created++;
      continue;
    }
    try {
      const notes = [header.notes, `Import: ${source}`].filter(Boolean).join('\n');
      const data = { client_id: header.client_id, status: 'draft', notes, items };
      if (def.entity === 'invoice') {
        data.invoice_date = header.date;
        data.due_date = header.due;
        if (header.currency) data.currency = header.currency;
      } else {
        data.quote_date = header.date;
        data.valid_until = header.due;
      }
      const doc = await def.create(ctx.company, data);
      await log(ctx.company.id, ctx.user.id, def.entity, doc.id, 'created', `${def.entity === 'invoice' ? 'Rechnung' : 'Angebot'} ${doc.number} als Entwurf importiert (Ursprung: ${source})`);
      await archive.archiveDocument(ctx.company, def.entity, doc, ctx.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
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
 * Öffentliche API
 * ------------------------------------------------------------------ */

const KIND_NAMES = ['clients', 'products', 'expenses', 'payments', 'projects', 'tasks', 'vendors', 'time_entries', 'quotes', 'invoices'];

const paymentTemplate = {
  header: ['Rechnungsnummer', 'Betrag', 'Datum', 'Methode', 'Referenz', 'Notiz'],
  example: ['RE-2025-0001', '119,00', '2025-02-01', 'bank_transfer', 'Überweisung 4711', ''],
};

const isKind = (kind) => KIND_NAMES.includes(kind);

/** Zelle für die Vorlage (bei Bedarf in Anführungszeichen). */
const cell = (v) => (/[;"\n\r]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);

/** Vorlagen-CSV (BOM + Kopfzeile + Beispielzeile[n]) oder null bei unbekannter Art. */
function templateCsv(kind) {
  if (!isKind(kind)) return null;
  const t = kind === 'payments' ? paymentTemplate : (simple[kind] || DOC_KINDS[kind]).template;
  const examples = t.examples || [t.example];
  return '﻿' + [t.header, ...examples].map((row) => row.map(cell).join(';')).join('\n') + '\n';
}

/**
 * Führt einen Import aus.
 * @param {string} kind eine von `KIND_NAMES`
 * @param {{ csv: string, dryRun: boolean, company: any, user: any }} opts
 * @returns {Promise<{created:number, skipped:number, errors:{row:number,message:string}[], warnings:{row:number,message:string}[], dry_run:boolean, documents?:any[]}>}
 */
async function runImport(kind, { csv, dryRun, company, user }) {
  const rows = parseCsv(csv);
  if (rows.length > MAX_ROWS) {
    throw Object.assign(new Error(`Maximal ${MAX_ROWS} Zeilen pro Import erlaubt (gefunden: ${rows.length}). Bitte die Datei aufteilen.`), { status: 400 });
  }
  const ctx = { company, user, dryRun: !!dryRun, cache: new Map(), q: db };
  if (simple[kind]) return runSimple(simple[kind], rows, ctx);
  if (kind === 'payments') return runPayments(rows, ctx);
  return runDocuments(DOC_KINDS[kind], rows, ctx);
}

module.exports = { runImport, templateCsv, isKind, KIND_NAMES, MAX_ROWS };
