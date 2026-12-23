'use strict';

/**
 * Onboarding: Welcome-Status und Beispieldaten.
 *
 * Beispieldaten anlegen und entfernen dürfen nur Eigentümer und Administratoren in einer echten Sitzung (kein
 * API-Token), und nur mit Schreibrecht auf jedes betroffene Modul. Angelegt wird über dieselben Wege wie in den
 * Fachrouten (Nummernkreis, Periodensperre, Protokoll, GoBD-Archiv); Rechnungen entstehen als Entwürfe.
 * Jeder angelegte Datensatz steht in `demo_records`; entfernt wird nur, was dort steht und noch löschbar ist:
 * Rechnungen nur als Entwurf, Ausgaben nur in offener Periode, Kunden nur ohne Belege.
 */

const express = require('express');
const db = require('../db');
const docs = require('../documents');
const archive = require('../archive');
const { requireAuth } = require('../auth');
const { isFullRole, assertCan } = require('../permissions');
const { businessToday, addDays, assertPeriodOpen, log } = require('../utils');
const router = express.Router();

const DEMO_MODULES = ['clients', 'products', 'invoices', 'expenses'];

/** Darf der Aufrufer Beispieldaten anlegen/entfernen? (ohne Wurf, für den Status) */
function demoAllowed(req) {
  return !req.viaApiToken && isFullRole(req.companyRole) && DEMO_MODULES.every((m) => typeof req.can === 'function' && req.can(m, 'write'));
}

/** Middleware: wirft 403, wenn der Aufrufer keine Beispieldaten verwalten darf. */
function requireDemoRights(req, res, next) {
  if (req.viaApiToken || !isFullRole(req.companyRole)) {
    return res.status(403).json({ error: 'Beispieldaten können nur Eigentümer und Administratoren verwalten.' });
  }
  for (const m of DEMO_MODULES) assertCan(req, m, 'write');
  next();
}

/** IDs der gemerkten Beispieldatensätze einer Art. */
async function demoIds(companyId, entity, q = db) {
  const rows = await q.all('SELECT entity_id FROM demo_records WHERE company_id=? AND entity=? ORDER BY entity_id', companyId, entity);
  return rows.map((r) => r.entity_id);
}

/** GET /api/onboard/status – Liefert Onboarding-Status des aktuellen Benutzers. */
router.get('/status', requireAuth, async (req, res) => {
  const user = await db.get('SELECT onboarding_seen_at FROM users WHERE id=?', req.user.id);
  const demo = await db.get('SELECT 1 FROM demo_records WHERE company_id=? LIMIT 1', req.company.id);
  res.json({
    welcome_seen: !!user?.onboarding_seen_at,
    demo_data_loaded: !!demo,
    demo_allowed: demoAllowed(req),
  });
});

/**
 * SQL-Bedingung „keine Beispieldaten“. Beide Werte sind feste Namen aus PROGRESS_COUNTS, nie Eingaben.
 * @param {string} table
 * @param {string} entity
 */
const ownRow = (table, entity) =>
  `NOT EXISTS (SELECT 1 FROM demo_records d WHERE d.company_id=${table}.company_id AND d.entity='${entity}' AND d.entity_id=${table}.id)`;

/**
 * SQL-Bedingung „Beleg mit Inhalt“: ein Betrag und mindestens eine beschriebene Position. Ein leer gespeicherter Beleg
 * über 0 € ist kein erledigter Schritt. Feste Namen aus PROGRESS_COUNTS, nie Eingaben.
 * @param {'invoice' | 'quote'} kind
 */
const filled = (kind) =>
  `${kind}s.total>0 AND EXISTS (SELECT 1 FROM ${kind}_items it WHERE it.${kind}_id=${kind}s.id AND btrim(it.description)<>'')`;

/** SQL-Bedingung „Kunde mit Anschrift“: Straße, PLZ und Ort gehören auf jede Rechnung an ihn. */
const ADDRESSED = "btrim(coalesce(address1,''))<>'' AND btrim(coalesce(postal_code,''))<>'' AND btrim(coalesce(city,''))<>''";

/**
 * Zählungen für den Tutorial-Fortschritt: je Datenart eine Abfrage, scharf auf die Firma. Ein Eintrag zählt nur, wenn
 * der Aufrufer das Modul lesen darf; sonst bleibt er `null` (das Tutorial zeigt den Schritt dann als nicht freigegeben).
 * Nur feste SQL-Texte, keine Eingaben des Aufrufers. Gezählt wird nur, was der Schritt wirklich verlangt: Beispieldaten
 * (`demo_records`) zählen nicht als selbst angelegt, Kunden nur mit Anschrift (`ADDRESSED`),
 * Rechnungen und Angebote nur mit Inhalt (`filled`), „gesendet“ heißt Mail verschickt (nicht nur Status „Offen“),
 * „angenommen“ gilt auch nach der Umwandlung, aber nur mit vermerkter Annahme.
 * @type {Array<[string, string, string]>} [Schlüssel, Modul, SQL mit genau einem Platzhalter für company_id]
 */
const PROGRESS_COUNTS = [
  ['clients', 'clients', `SELECT COUNT(*)::int AS n FROM clients WHERE company_id=? AND ${ADDRESSED} AND ${ownRow('clients', 'client')}`],
  ['products', 'products', `SELECT COUNT(*)::int AS n FROM products WHERE company_id=? AND ${ownRow('products', 'product')}`],
  ['invoices', 'invoices', `SELECT COUNT(*)::int AS n FROM invoices WHERE company_id=? AND invoice_type='invoice' AND ${filled('invoice')} AND ${ownRow('invoices', 'invoice')}`],
  ['invoices_issued', 'invoices', `SELECT COUNT(*)::int AS n FROM invoices WHERE company_id=? AND invoice_type='invoice' AND status<>'draft' AND ${filled('invoice')}`],
  ['invoices_emailed', 'invoices', `SELECT COUNT(DISTINCT entity_id)::int AS n FROM activity_log
    WHERE company_id=? AND entity='invoice' AND action='emailed' AND message NOT LIKE '%(failed)' AND message NOT LIKE '%(simulated)'`],
  ['credit_notes', 'invoices', "SELECT COUNT(*)::int AS n FROM invoices WHERE company_id=? AND invoice_type<>'invoice'"],
  ['recurring_invoices', 'invoices', 'SELECT COUNT(*)::int AS n FROM recurring_invoices WHERE company_id=?'],
  ['reminders', 'invoices', "SELECT COUNT(*)::int AS n FROM invoice_reminders WHERE company_id=? AND level>0 AND status NOT IN ('failed','sending')"],
  ['quotes', 'quotes', `SELECT COUNT(*)::int AS n FROM quotes WHERE company_id=? AND ${filled('quote')}`],
  ['quotes_accepted', 'quotes', `SELECT COUNT(*)::int AS n FROM quotes WHERE company_id=? AND (status='approved' OR (status='converted' AND EXISTS (
    SELECT 1 FROM activity_log a WHERE a.company_id=quotes.company_id AND a.entity='quote' AND a.entity_id=quotes.id
      AND (a.action IN ('approved','signed','signed_onsite') OR (a.action='status' AND a.message LIKE '%→ approved%')))))`],
  ['payments', 'payments', 'SELECT COUNT(*)::int AS n FROM payments WHERE company_id=?'],
  ['bank_transactions', 'payments', 'SELECT COUNT(*)::int AS n FROM bank_transactions WHERE company_id=?'],
  ['expenses', 'expenses', `SELECT COUNT(*)::int AS n FROM expenses WHERE company_id=? AND ${ownRow('expenses', 'expense')}`],
  ['einvoices_received', 'expenses', 'SELECT COUNT(*)::int AS n FROM expenses WHERE company_id=? AND einvoice IS NOT NULL'],
  ['vendors', 'expenses', 'SELECT COUNT(*)::int AS n FROM vendors WHERE company_id=?'],
  ['projects', 'projects', 'SELECT COUNT(*)::int AS n FROM projects WHERE company_id=?'],
  ['time_entries', 'projects', 'SELECT COUNT(*)::int AS n FROM time_entries WHERE company_id=?'],
];

/**
 * GET /api/onboard/progress – Fakten für den Tutorial-Fortschritt (Zahlen je Datenart, `null` ohne Leserecht) und
 * Angaben aus den Firmendaten, die jeder Angemeldete sieht.
 */
router.get('/progress', requireAuth, async (req, res) => {
  const c = req.company;
  /** @type {Record<string, number | boolean | null>} */
  const facts = {
    company_profile: !!(c.name && c.address1 && c.postal_code && c.city && (c.vat_number || c.tax_number)),
    company_logo: false,
    lock_date: !!c.lock_date,
    team_members: null,
  };
  const counts = await Promise.all(
    PROGRESS_COUNTS.map(async ([key, mod, sql]) => {
      if (typeof req.can !== 'function' || !req.can(mod, 'read')) return [key, null];
      const row = await db.get(sql, c.id);
      return [key, row ? row.n : 0];
    })
  );
  for (const [key, n] of counts) facts[key] = n;
  const team = await db.get('SELECT COUNT(*)::int AS n FROM company_users WHERE company_id=?', c.id);
  facts.team_members = team ? team.n : 0;
  // Das Logo lädt `requireAuth` nicht mit (große Data-URL); hier nur, ob eines hinterlegt ist
  const logo = await db.get("SELECT (logo IS NOT NULL AND logo<>'') AS has FROM companies WHERE id=?", c.id);
  facts.company_logo = !!logo?.has;
  res.json({ facts });
});

/** POST /api/onboard/welcome – Markiert Welcome-Screen als gesehen. */
router.post('/welcome', requireAuth, async (req, res) => {
  await db.run('UPDATE users SET onboarding_seen_at=now() WHERE id=?', req.user.id);
  res.json({ ok: true });
});

/** POST /api/onboard/demo-data – Legt Beispieldaten an (idempotent). */
router.post('/demo-data', requireAuth, requireDemoRights, async (req, res) => {
  const company = req.company;
  const today = businessToday();
  assertPeriodOpen(company, today);
  const exists = await db.get('SELECT 1 FROM demo_records WHERE company_id=? LIMIT 1', company.id);
  if (exists) return res.json({ ok: true });

  const created = await db.tx(async (t) => {
    const remember = (entity, id) =>
      t.run('INSERT INTO demo_records (company_id, entity, entity_id) VALUES (?,?,?) ON CONFLICT DO NOTHING RETURNING entity_id', company.id, entity, id);
    const out = { clients: [], products: [], invoices: [], expenses: [] };

    const clients = [
      ['Beispielkunde Muster GmbH', 'muster@example.org', 'Musterstraße 12', 'Berlin', '10115', 'DE123456789'],
      ['Testfirma AG', 'test@example.org', 'Hauptweg 5', 'München', '80331', 'DE987654321'],
      ['Klein & Partner', 'klein@example.org', 'Nebenweg 3', 'Hamburg', '20095', ''],
    ];
    for (const [name, email, address1, city, postal, vat] of clients) {
      const r = await t.run(
        `INSERT INTO clients (company_id, name, email, address1, city, postal_code, country, vat_number, portal_enabled)
         VALUES (?,?,?,?,?,?,'DE',?,false)`,
        company.id, name, email, address1, city, postal, vat
      );
      out.clients.push({ id: r.lastInsertRowid, name });
      await remember('client', r.lastInsertRowid);
    }

    const products = [
      ['Beratungstag', 'Ganztägige Beratung vor Ort', 800, 'Tag'],
      ['Software-Lizenz (Monat)', 'Monatliche Lizenzgebühr', 49, 'Monat'],
    ];
    for (const [name, description, price, unit] of products) {
      const r = await t.run(
        'INSERT INTO products (company_id, name, description, price, tax_rate, unit) VALUES (?,?,?,?,19,?)',
        company.id, name, description, price, unit
      );
      out.products.push({ id: r.lastInsertRowid, name });
      await remember('product', r.lastInsertRowid);
    }

    // Rechnungen als Entwürfe über den regulären Weg (Nummernkreis, Summen)
    const [beratung, lizenz] = out.products;
    const drafts = [
      { client_id: out.clients[0].id, items: [
        { product_id: beratung.id, description: 'Beratungstag', quantity: 1, unit_price: 800, tax_rate: 19 },
        { product_id: lizenz.id, description: 'Software-Lizenz (Monat)', quantity: 3, unit_price: 49, tax_rate: 19 },
      ] },
      { client_id: out.clients[1].id, items: [
        { product_id: beratung.id, description: 'Beratungstag', quantity: 1, unit_price: 800, tax_rate: 19 },
      ] },
    ];
    for (const d of drafts) {
      const inv = await docs.createInvoiceTx(t, company, { ...d, status: 'draft', invoice_date: today, due_date: addDays(today, 14) });
      out.invoices.push(inv);
      await remember('invoice', inv.id);
    }

    const ex = await t.run(
      `INSERT INTO expenses (company_id, expense_date, category, notes, amount, tax_amount, currency)
       VALUES (?,?,'office','Büromaterial',119,19,'EUR')`,
      company.id, today
    );
    out.expenses.push({ id: ex.lastInsertRowid });
    await remember('expense', ex.lastInsertRowid);
    return out;
  });

  for (const c of created.clients) await log(company.id, req.user.id, 'client', c.id, 'created', `Beispielkunde ${c.name} angelegt`);
  for (const p of created.products) await log(company.id, req.user.id, 'product', p.id, 'created', `Beispielprodukt ${p.name} angelegt`);
  for (const inv of created.invoices) {
    await log(company.id, req.user.id, 'invoice', inv.id, 'created', `Beispielrechnung ${inv.number} erstellt`);
    await archive.archiveDocument(company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  }
  for (const e of created.expenses) await log(company.id, req.user.id, 'expense', e.id, 'created', 'Beispielausgabe angelegt');
  res.json({ ok: true });
});

/**
 * DELETE /api/onboard/demo-data – Entfernt nur die gemerkten Beispieldaten, soweit sie noch löschbar sind.
 * Antwort: { ok, kept } – `kept` zählt Datensätze, die bleiben (ausgestellte Rechnungen, gesperrte Periode,
 * Kunden mit Belegen); sie lassen sich wie alle anderen Daten über die Fachseiten stornieren bzw. archivieren.
 */
router.delete('/demo-data', requireAuth, requireDemoRights, async (req, res) => {
  const company = req.company;
  let kept = 0;
  const forget = (entity, id) => db.run('DELETE FROM demo_records WHERE company_id=? AND entity=? AND entity_id=?', company.id, entity, id);
  const isOpen = (date) => {
    try {
      assertPeriodOpen(company, date);
      return true;
    } catch (e) {
      if (e && e.status === 423) return false;
      throw e;
    }
  };

  for (const id of await demoIds(company.id, 'invoice')) {
    const inv = await docs.getInvoice(company.id, id);
    if (!inv) { await forget('invoice', id); continue; }
    if (inv.status !== 'draft' || !isOpen(inv.invoice_date)) { kept++; continue; }
    // Ohne Löschvermerk im Archiv nicht löschen (GoBD) – Fehler brechen ab
    await archive.archiveDeletion(company, 'invoice', inv, req.user.id);
    await db.run('DELETE FROM invoices WHERE id=? AND company_id=?', inv.id, company.id);
    await log(company.id, req.user.id, 'invoice', inv.id, 'deleted', `Beispielrechnung ${inv.number} gelöscht`);
    await forget('invoice', id);
  }

  for (const id of await demoIds(company.id, 'expense')) {
    const e = await db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', id, company.id);
    if (!e) { await forget('expense', id); continue; }
    if (e.einvoice || !isOpen(e.expense_date)) { kept++; continue; }
    await db.run('DELETE FROM expenses WHERE id=? AND company_id=?', e.id, company.id);
    await log(company.id, req.user.id, 'expense', e.id, 'deleted', 'Beispielausgabe gelöscht');
    await forget('expense', id);
  }

  for (const id of await demoIds(company.id, 'product')) {
    const p = await db.get('SELECT * FROM products WHERE id=? AND company_id=?', id, company.id);
    if (p) {
      await db.run('DELETE FROM products WHERE id=? AND company_id=?', p.id, company.id);
      await log(company.id, req.user.id, 'product', p.id, 'deleted', `Beispielprodukt ${p.name} gelöscht`);
    }
    await forget('product', id);
  }

  for (const id of await demoIds(company.id, 'client')) {
    const c = await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', id, company.id);
    if (!c) { await forget('client', id); continue; }
    // Belege (GoBD) nie über den Kunden mitlöschen
    const used = await db.get(
      `SELECT EXISTS (SELECT 1 FROM invoices WHERE client_id=? AND company_id=?)
           OR EXISTS (SELECT 1 FROM quotes WHERE client_id=? AND company_id=?)
           OR EXISTS (SELECT 1 FROM payments WHERE client_id=? AND company_id=?) AS used`,
      c.id, company.id, c.id, company.id, c.id, company.id
    );
    if (used.used) { kept++; continue; }
    await db.run('DELETE FROM clients WHERE id=? AND company_id=?', c.id, company.id);
    await log(company.id, req.user.id, 'client', c.id, 'deleted', `Beispielkunde ${c.name} gelöscht`);
    await forget('client', id);
  }

  res.json({ ok: true, kept });
});

module.exports = Object.assign(router, { demoAllowed, DEMO_MODULES, PROGRESS_COUNTS });
