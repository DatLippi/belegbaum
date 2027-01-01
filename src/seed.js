'use strict';

const db = require('./db');
const { register } = require('./auth');
const PDFDocument = require('pdfkit');
const docs = require('./documents');
const archive = require('./archive');
const recurring = require('./recurring');
const expenseReceipts = require('./expenseReceipts');
const { createExpense } = require('./expenses');
const { nextNumber, round, businessToday, addDays, calculateTotals, log } = require('./utils');

const DEMO_EMAIL = 'demo@example.org';
const DEMO_PASSWORD = 'demo1234';

/** Business date (time zone of the instance, as everywhere in Belegbaum) plus `n` days. */
function daysFromNow(n) {
  return addDays(businessToday(), n);
}

/** Like daysFromNow(), but Saturday and Sunday become the Friday before: a business rarely writes invoices on Sundays. */
function workdayFromNow(n) {
  const date = daysFromNow(n);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, weekday === 6 ? -1 : weekday === 0 ? -2 : 0);
}

/**
 * Number of a document written in the past: the number range uses the current year, the document belongs to its own.
 * @param {string} number e.g. RE-2027-0004
 * @param {string} date e.g. 2026-11-20
 */
function numberInYear(number, date) {
  return number.replace(`-${businessToday().slice(0, 4)}-`, `-${date.slice(0, 4)}-`);
}

const DEMO_CLIENTS = [
  { name: 'TechSolutions GmbH', contact: 'Anna Schmidt', email: 'buchhaltung@techsolutions.example', address: 'Musterweg 3', postcode: '10117', city: 'Berlin', country: 'Deutschland', vat: 'DE987654321' },
  { name: 'Handel & Partner KG', contact: 'Thomas Krüger', email: 'info@handel-partner.example', address: 'Musterkontor 8', postcode: '20095', city: 'Hamburg', country: 'Deutschland', vat: 'DE555444333' },
  // Service for a business in another EU country: the client owes the VAT
  { name: 'Atelier Gestaltung GmbH', contact: 'Lena Hofer', email: 'rechnungen@atelier-gestaltung.example', address: 'Mustergasse 10', postcode: '1010', city: 'Wien', country: 'Österreich', vat: 'ATU12345678', taxMode: 'reverse_charge' },
  { name: 'Bäckerei Sonnenschein', contact: 'Peter Wagner', email: 'peter@baeckerei-sonnenschein.example', address: 'Musterplatz 2', postcode: '80331', city: 'München', country: 'Deutschland', vat: '' },
  { name: 'Grüne Energie eG', contact: 'Sarah Neumann', email: 'buchhaltung@gruene-energie.example', address: 'Musterallee 7', postcode: '79098', city: 'Freiburg', country: 'Deutschland', vat: 'DE111222333' },
];

const DEMO_PRODUCTS = {
  web: ['Webentwicklung', 'Entwicklung und Umsetzung von Webanwendungen', 95, 'Std.'],
  consulting: ['IT-Beratung', 'Beratung und Konzeption', 120, 'Std.'],
  care: ['Wartungspauschale', 'Monatliche Wartung und Support', 250, 'Monat'],
  server: ['Server-Setup', 'Einrichtung und Konfiguration von Servern', 450, 'Pauschale'],
  training: ['Schulung', 'Schulung für Mitarbeiter', 85, 'Std.'],
  design: ['Design-Paket', 'Logo, Farben und Schriften', 1200, 'Pauschale'],
  hosting: ['Webhosting', 'Betrieb einer Website mit Zertifikat und Sicherung', 29, 'Monat'],
};

/**
 * One year of work, oldest first: `client` is the position in DEMO_CLIENTS, `ago` the age in days, `items` are
 * [product, quantity, description]. `paidAfter` = days until the full payment, `part` = part payment [amount, days].
 * Exactly one invoice is overdue; the texts of the project page and the dunning page rely on it.
 */
const DEMO_INVOICES = [
  { client: 0, ago: 345, paidAfter: 8, items: [['web', 32, 'Kundenbereich: Anmeldung und Rechte'], ['consulting', 4, 'Planung mit dem Einkauf']] },
  { client: 1, ago: 310, paidAfter: 9, items: [['care', 3, 'Wartung für drei Monate'], ['server', 1, 'Dateiserver einrichten']] },
  { client: 3, ago: 281, paidAfter: 16, items: [['web', 22, 'Website mit Filialen und Öffnungszeiten']] },
  { client: 4, ago: 252, paidAfter: 14, items: [['consulting', 16, 'Vergleich von drei Kundenportalen']] },
  { client: 0, ago: 236, paidAfter: 11, items: [['web', 30, 'Kundenbereich: Bestellungen nachverfolgen']] },
  { client: 1, ago: 219, paidAfter: 8, items: [['care', 3, 'Wartung für drei Monate'], ['training', 6, 'Schulung Datensicherung']] },
  { client: 2, ago: 195, paidAfter: 13, items: [['web', 24, 'Website für Ausstellungen'], ['hosting', 12, 'Webhosting für ein Jahr']] },
  { client: 4, ago: 171, paidAfter: 15, items: [['web', 36, 'Kundenportal: Zählerstände melden']] },
  { client: 3, ago: 148, paidAfter: 18, items: [['hosting', 12, 'Webhosting für ein Jahr'], ['design', 1, 'Neues Logo und Speisekarten']] },
  { client: 1, ago: 128, paidAfter: 7, items: [['care', 3, 'Wartung für drei Monate']] },
  { client: 0, ago: 104, paidAfter: 12, items: [['web', 28, 'Kundenbereich: Rechnungen herunterladen'], ['consulting', 5, 'Abnahme und Übergabe']] },
  { client: 2, ago: 82, paidAfter: 10, items: [['web', 18, 'Anmeldung für Kurse']] },
  { client: 4, ago: 63, paidAfter: 14, items: [['web', 34, 'Kundenportal: Verträge anzeigen']] },
  { client: 3, ago: 45, items: [['training', 8, 'Einweisung in die neue Website']] },
  { client: 1, ago: 37, paidAfter: 9, items: [['care', 3, 'Wartung für drei Monate'], ['server', 1, 'Zweiten Standort anbinden']] },
  { client: 0, ago: 12, part: [1500, 8], items: [['web', 26, 'Kundenbereich: Suche'], ['consulting', 3, 'Planung für das nächste Jahr']] },
  { client: 4, ago: 8, items: [['web', 20, 'Kundenportal: Mitteilungen']] },
  { client: 2, ago: 4, items: [['web', 9, 'Bildergalerie erweitern']] },
  { client: 0, ago: 0, draft: true, items: [['training', 4, 'Schulung für neue Mitarbeiter']] },
];

/** Expenses every month: [vendor, category, gross amount, tax rate, what for, day offset, receipt].
 * @type {Array<[string, string, number, number, string, number, boolean]>} */
const MONTHLY_EXPENSES = [
  ['Musterhost GmbH', 'Software/Abos', 49.9, 19, 'Server und Domains', 10, true],
  ['Muster Telefon GmbH', 'Telefon/Internet', 59.5, 19, 'Telefon und Internet', 14, true],
  // Rent under a contract: there is no invoice every month
  ['Bürogemeinschaft Musterhof', 'Miete', 297.5, 19, 'Arbeitsplatz im Gemeinschaftsbüro', 20, false],
];

/** Single expenses: [vendor, category, gross amount, tax rate, what for, age in days, receipt].
 * @type {Array<[string, string, number, number, string, number, boolean]>} */
const SINGLE_EXPENSES = [
  ['Fachbuchhandlung Muster', 'Weiterbildung', 74.9, 7, 'Zwei Fachbücher', 322, true],
  ['Musterbahn AG', 'Reisekosten', 118, 7, 'Fahrt zum Kunden nach Hamburg', 305, true],
  ['Bürobedarf Meyer', 'Bürobedarf', 124.5, 19, 'Papier, Ordner, Toner', 262, true],
  ['Muster Versicherung AG', 'Versicherungen/Beiträge', 286, 0, 'Berufshaftpflicht für ein Jahr', 240, true],
  ['Grafikbüro Beispiel', 'Fremdleistungen', 595, 19, 'Logo und Speisekarten für einen Kunden', 156, true],
  ['Hardware Grosshandel GmbH', 'Material', 345.1, 19, 'Bildschirm', 118, true],
  ['Musterbahn AG', 'Reisekosten', 139, 7, 'Fahrt zum Kunden nach Freiburg', 66, true],
  ['Gasthaus zum Beispiel', 'Bewirtung', 96.4, 19, 'Arbeitsessen mit einem Kunden', 27, true],
  ['Bürobedarf Meyer', 'Bürobedarf', 38.6, 19, 'Versandtaschen und Etiketten', 3, false],
];

/** VAT contained in a gross amount. */
const includedTax = (gross, rate) => round((gross * rate) / (100 + rate));

/** Expenses of the last twelve months in the order in which they arose. */
function demoExpenses() {
  const rows = SINGLE_EXPENSES.map(([vendor, category, gross, rate, purpose, ago, receipt]) => ({ vendor, category, gross, rate, purpose, ago, receipt, contract: false }));
  for (const [vendor, category, gross, rate, purpose, offset, receipt] of MONTHLY_EXPENSES) {
    for (let month = 0; month < 12; month++) {
      rows.push({ vendor, category, gross, rate, purpose, ago: offset + month * 30, receipt, contract: !receipt });
    }
  }
  return rows.sort((a, b) => b.ago - a.ago);
}

/** Small PDF as the receipt of an expense, marked as invented. @returns {Promise<Buffer>} */
function receiptPdf({ vendor, purpose, gross, tax, rate, date, number }) {
  return new Promise((resolve, reject) => {
    const euro = (n) => `${n.toFixed(2).replace('.', ',')} EUR`;
    const pdf = new PDFDocument({ size: 'A5', margin: 40 });
    /** @type {Buffer[]} */
    const parts = [];
    pdf.on('data', (part) => parts.push(part));
    pdf.on('end', () => resolve(Buffer.concat(parts)));
    pdf.on('error', reject);
    pdf.fontSize(15).text(vendor).moveDown(1.5);
    pdf.fontSize(10).text(`Rechnung ${number}`).text(`Datum: ${date.split('-').reverse().join('.')}`).moveDown();
    pdf.text(purpose).moveDown();
    pdf.text(`Netto: ${euro(round(gross - tax))}`);
    pdf.text(rate ? `Umsatzsteuer ${rate} %: ${euro(tax)}` : 'Ohne Umsatzsteuer');
    pdf.fontSize(12).text(`Gesamt: ${euro(gross)}`).moveDown(2);
    pdf.fontSize(8).text('Erfundener Beleg aus den Demo-Daten von Belegbaum.');
    pdf.end();
  });
}

/**
 * Demo data exists only outside production: the demo account has a publicly known password
 * (demo@example.org / demo1234). Returns the reason for the refusal or null.
 * @param {NodeJS.ProcessEnv} env
 */
function productionRefusal(env = process.env) {
  return env.NODE_ENV === 'production'
    ? 'In Produktion (NODE_ENV=production) legt der Seed keine Demo-Daten an und setzt nichts zurück: Das Demo-Konto hat ein öffentlich bekanntes Passwort.'
    : null;
}

/**
 * May `--force` reset the database? The reset empties all tables including the hash chain and the WORM archive. It is
 * therefore only allowed outside production and only while the database contains nothing but the demo: exactly one
 * account
 * (the demo account) and no company of another account. Returns the reason for the refusal or null.
 * @param {{ env?: NodeJS.ProcessEnv, otherUsers: number, otherCompanies: number }} lage
 */
function forceResetRefusal({ env = process.env, otherUsers, otherCompanies }) {
  const prod = productionRefusal(env);
  if (prod) return prod;
  if (otherUsers > 0 || otherCompanies > 0) {
    return `Die Datenbank enthält außer der Demo noch ${otherUsers} Konto/Konten und ${otherCompanies} Firma/Firmen. ` +
      '--force leert nur eine reine Demo-Datenbank; für einen frischen Stand eine neue, leere Datenbank anlegen.';
  }
  return null;
}

async function run() {
  // Before any database access: in production there is neither a demo account nor a reset.
  const prod = productionRefusal();
  if (prod) throw new Error(prod);
  await db.init();

  const existing = await db.get('SELECT id FROM users WHERE email=?', DEMO_EMAIL);
  if (existing && !process.argv.includes('--force')) {
    console.log('The demo user already exists. Use "node src/seed.js --force" to start over.');
    return;
  }
  if (existing) {
    const counts = await db.get(
      `SELECT (SELECT count(*) FROM users WHERE id<>?)::int AS other_users,
              (SELECT count(*) FROM companies WHERE user_id<>?)::int AS other_companies`,
      existing.id,
      existing.id
    );
    const refusal = forceResetRefusal({ otherUsers: counts.other_users, otherCompanies: counts.other_companies });
    if (refusal) throw new Error(refusal);
    // Complete reset including the auto-increment sequences.
    // The WORM triggers are briefly disabled for the controlled reset.
    await db.exec(
      `ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain;
       ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;
       ALTER TABLE cash_entries DISABLE TRIGGER belegbaum_worm_cash_entries;`
    );
    await db.exec(
      `TRUNCATE users, companies, clients, products, invoices, invoice_items, quotes, quote_items,
       payments, expenses, activity_log, audit_chain, archive_documents, cash_entries, login_throttle, sync_tombstones RESTART IDENTITY CASCADE`
    );
    await require('./sync').markReset('seed_force');
    await db.exec(
      `ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain;
       ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;
       ALTER TABLE cash_entries ENABLE TRIGGER belegbaum_worm_cash_entries;`
    );
  }

  await createDemoCompany(await register(DEMO_EMAIL, DEMO_PASSWORD, 'Max Mustermann'));

  console.log('\n  Demo data created!');
  console.log('  ─────────────────────────────');
  console.log(`  Email:    ${DEMO_EMAIL}`);
  console.log(`  Password: ${DEMO_PASSWORD}\n`);
}

/**
 * Fills the company of a freshly registered account with the sample business: one year of documents. Also used by the demo mode
 * (src/demoMode.js), whose account has no password.
 * @param {{ id: number }} user
 */
async function createDemoCompany(user) {
  await db.run(
    `UPDATE companies SET name=?, email=?, phone=?, website=?, address1=?, city=?, postal_code=?, country=?,
      vat_number=?, currency=?, invoice_terms=?, invoice_footer=?, tax_number=?, bank_details=?, zugferd=true, dunning_enabled=true WHERE user_id=?`,
    'Mustermann IT-Services',
    'rechnung@mustermann-it.example',
    // Number range that the Federal Network Agency reserves for films and examples
    '+49 30 23125042',
    'www.mustermann-it.example',
    'Musterstraße 12',
    'Berlin',
    '10115',
    'Deutschland',
    'DE123456789',
    'EUR',
    'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
    'Vielen Dank für Ihren Auftrag! Wir freuen uns auf die Zusammenarbeit.',
    '30/123/45678',
    // Example IBAN (valid check digits) – IBAN/BIC are taken over into the XRechnung
    'Musterbank Berlin · IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX',
    user.id
  );
  const company = await db.get('SELECT * FROM companies WHERE user_id=?', user.id);

  const clientIds = [];
  for (const c of DEMO_CLIENTS) {
    const info = await db.run(
      `INSERT INTO clients (company_id, name, contact_name, email, city, postal_code, address1, country, vat_number, tax_mode)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      company.id,
      c.name,
      c.contact,
      c.email,
      c.city,
      c.postcode,
      c.address,
      c.country,
      c.vat,
      c.taxMode || 'standard'
    );
    clientIds.push(info.lastInsertRowid);
  }
  // Buyer reference for the XRechnung (the Leitweg-ID for public authorities)
  await db.run('UPDATE clients SET buyer_reference=? WHERE id=?', 'TS-EINKAUF', clientIds[0]);

  /** @type {Record<string, number>} */
  const productIds = {};
  for (const [key, [name, description, price, unit]] of Object.entries(DEMO_PRODUCTS)) {
    const info = await db.run(
      'INSERT INTO products (company_id, name, description, price, unit, tax_rate) VALUES (?,?,?,?,?,?)',
      company.id,
      name,
      description,
      price,
      unit,
      19
    );
    productIds[key] = info.lastInsertRowid;
  }
  const lineItems = (items) => items.map(([key, quantity, description]) => ({
    product_id: productIds[key],
    description,
    quantity,
    unit_price: DEMO_PRODUCTS[key][2],
    tax_rate: 19,
    discount: 0,
  }));

  // Log entry and archive version as in the routes: otherwise the pages "Archiv & GoBD" and the activity would be empty
  const logCreated = (entity, doc, message) => log(company.id, user.id, entity, doc.id, 'created', message);
  const store = (entity, doc) => archive.archiveDocument(company, entity, doc, user.id);

  // ---- Invoices and payments ----
  for (const def of DEMO_INVOICES) {
    const date = def.draft ? businessToday() : workdayFromNow(-def.ago);
    const inv = await docs.createInvoice(company, {
      client_id: clientIds[def.client],
      number: numberInYear(await nextNumber(company, 'invoice'), date),
      invoice_date: date,
      due_date: addDays(date, 14),
      // Maintenance covers a quarter, everything else was done in the week before
      service_from: addDays(date, def.items.some(([product]) => product === 'care') ? -91 : -7),
      service_to: addDays(date, -1),
      status: def.draft ? 'draft' : 'sent',
      items: lineItems(def.items),
    });
    await logCreated('invoice', inv, `Rechnung ${inv.number} erstellt`);

    const [amount, after] = def.part || [def.paidAfter ? inv.total : 0, def.paidAfter];
    // Every version renders a PDF. Older invoices get only the paid one, otherwise the seed takes twice as long
    if (!amount || def.ago < 60) await store('invoice', inv);
    if (!amount) continue;
    const paid = workdayFromNow(-def.ago + after);
    await db.tx(async (t) => {
      const payment = await docs.insertPayment(company, t, {
        client_id: clientIds[def.client],
        invoice_id: inv.id,
        date: paid,
        amount,
        method: 'bank_transfer',
        transaction_reference: `${def.part ? 'Teilzahlung' : 'Überweisung'} ${inv.number}`,
        notes: '',
        user_id: user.id,
      });
      await t.run('UPDATE payments SET number=? WHERE id=?', numberInYear(payment.number, paid), payment.id);
      await log(company.id, user.id, 'payment', payment.id, 'created', `Zahlung über ${amount} EUR erfasst`, t);
    });
    await store('invoice', await docs.getInvoice(company.id, inv.id));
  }

  // ---- Quotes ----
  for (const def of [
    { client: 1, ago: 21, status: 'approved', items: [['server', 2, 'Server und Reservegerät einrichten']] },
    { client: 3, ago: 6, status: 'sent', items: [['web', 38, 'Vorbestellung für Brot und Kuchen'], ['training', 3, 'Einweisung für die Filialen']] },
  ]) {
    const date = workdayFromNow(-def.ago);
    const quote = await docs.createQuote(company, {
      client_id: clientIds[def.client],
      number: numberInYear(await nextNumber(company, 'quote'), date),
      quote_date: date,
      valid_until: addDays(date, 30),
      status: def.status,
      items: lineItems(def.items),
    });
    await logCreated('quote', quote, `Angebot ${quote.number} erstellt`);
    await store('quote', quote);
  }

  // ---- Expenses ----
  for (const [index, e] of demoExpenses().entries()) {
    const date = workdayFromNow(-e.ago);
    const number = e.contract ? '' : `${date.slice(0, 4)}-${1000 + ((index * 1337) % 8999)}`;
    const tax = includedTax(e.gross, e.rate);
    const file = e.receipt ? await receiptPdf({ ...e, tax, date, number }) : null;
    await db.tx(async (t) => {
      const id = await createExpense(t, company, user.id, {
        vendor: e.vendor,
        category: e.category,
        amount: e.gross,
        tax_amount: tax,
        expense_date: date,
        payment_date: date,
        notes: e.purpose,
        document_number: number,
        no_receipt: e.contract,
      });
      if (file) await expenseReceipts.add(t, company, user.id, id, { buffer: file, originalname: `Rechnung ${number}.pdf` });
    });
  }

  // ---- Project + tasks + time tracking ----
  const projInfo = await db.run(
    `INSERT INTO projects (company_id, client_id, name, description, budget, hourly_rate, start_date, status)
     VALUES (?,?,?,?,?,?,?,?)`,
    company.id,
    clientIds[4],
    'Kundenportal',
    'Portal für Mitglieder: Zählerstände, Verträge und Mitteilungen.',
    12000,
    95,
    workdayFromNow(-185),
    'active'
  );
  const projId = projInfo.lastInsertRowid;
  const taskInfo = await db.run(
    `INSERT INTO tasks (company_id, project_id, description, billable, hourly_rate, status) VALUES (?,?,?,?,?,?)`,
    company.id,
    projId,
    'Abrechnungen herunterladen',
    true,
    95,
    'open'
  );
  for (const [days, min, desc] of [
    [-6, 150, 'Ablauf mit der Buchhaltung geklärt'],
    [-3, 285, 'Liste der Abrechnungen gebaut'],
    [-1, 210, 'Download als PDF gebaut und getestet'],
  ]) {
    await db.run(
      `INSERT INTO time_entries (company_id, project_id, task_id, user_id, entry_date, minutes, description, billable, hourly_rate)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      company.id,
      projId,
      taskInfo.lastInsertRowid,
      user.id,
      workdayFromNow(days),
      min,
      desc,
      true,
      95
    );
  }

  // ---- Vendor + purchase order ----
  const vInfo = await db.run(
    `INSERT INTO vendors (company_id, name, email, city, country, iban) VALUES (?,?,?,?,?,?)`,
    company.id,
    'Hardware Grosshandel GmbH',
    'verkauf@hardware-gh.example',
    'Köln',
    'Deutschland',
    // Valid check digits, but no bank has this bank code
    'DE19999999990000123456'
  );
  const poDate = workdayFromNow(-15);
  const order = calculateTotals([{ description: 'Server mit zwei Festplatten', quantity: 2, unit_price: 640, tax_rate: 19 }]);
  const poInfo = await db.run(
    `INSERT INTO purchase_orders (company_id, vendor_id, number, po_date, status, subtotal, tax_total, total)
     VALUES (?,?,?,?,?,?,?,?)`,
    company.id,
    vInfo.lastInsertRowid,
    `BE-${poDate.slice(0, 4)}-0001`,
    poDate,
    'sent',
    order.subtotal,
    order.tax_total,
    order.total
  );
  for (const [position, item] of order.items.entries()) {
    await db.run(
      `INSERT INTO purchase_order_items (purchase_order_id, description, quantity, unit_price, tax_rate, line_total, sort_order)
       VALUES (?,?,?,?,?,?,?)`,
      poInfo.lastInsertRowid,
      item.description,
      item.quantity,
      item.unit_price,
      item.tax_rate,
      item.line_total,
      position
    );
  }

  // ---- Recurring invoice: continues the quarterly maintenance from DEMO_INVOICES ----
  await recurring.createRecurring(company, {
    client_id: clientIds[1],
    frequency: 'quarterly',
    start_date: daysFromNow(54),
    due_days: 14,
    items: lineItems([['care', 3, 'Wartung für drei Monate']]),
  });
  return company;
}

if (require.main === module) {
  run()
    .then(() => db.pool.end())
    .catch((e) => {
      console.error('Seed failed:', e.message);
      process.exit(1);
    });
}

module.exports = { createDemoCompany, productionRefusal, forceResetRefusal, daysFromNow, workdayFromNow, numberInYear, demoExpenses, DEMO_CLIENTS, DEMO_PRODUCTS, DEMO_INVOICES };
