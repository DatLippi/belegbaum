'use strict';

const db = require('./db');
const { register } = require('./auth');
const docs = require('./documents');
const { nextNumber, round, businessToday, addDays } = require('./utils');

const DEMO_EMAIL = 'demo@example.org';
const DEMO_PASSWORD = 'demo1234';

/** Geschäftsdatum (Zeitzone der Instanz, wie überall in Belegbaum) plus `n` Tage. */
function daysFromNow(n) {
  return addDays(businessToday(), n);
}

/**
 * Demo-Daten gibt es nur außerhalb der Produktion: Das Demo-Konto hat ein öffentlich bekanntes Passwort
 * (demo@example.org / demo1234). Liefert den Grund der Ablehnung oder null.
 * @param {NodeJS.ProcessEnv} env
 */
function productionRefusal(env = process.env) {
  return env.NODE_ENV === 'production'
    ? 'In Produktion (NODE_ENV=production) legt der Seed keine Demo-Daten an und setzt nichts zurück: Das Demo-Konto hat ein öffentlich bekanntes Passwort.'
    : null;
}

/**
 * Darf `--force` die Datenbank zurücksetzen? Der Reset leert alle Tabellen samt Hash-Kette und WORM-Archiv. Erlaubt ist
 * er deshalb nur außerhalb der Produktion und nur, solange die Datenbank nichts als die Demo enthält: genau ein Konto
 * (das Demo-Konto) und keine Firma eines anderen Kontos. Liefert den Grund der Ablehnung oder null.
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
  // Vor jedem Datenbankzugriff: In Produktion entsteht weder das Demo-Konto noch ein Reset.
  const prod = productionRefusal();
  if (prod) throw new Error(prod);
  await db.init();

  const existing = await db.get('SELECT id FROM users WHERE email=?', DEMO_EMAIL);
  if (existing && !process.argv.includes('--force')) {
    console.log('Demo-Benutzer existiert bereits. Nutze "node src/seed.js --force" zum Zurücksetzen.');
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
    // Kompletter Reset inkl. Zurücksetzen der Auto-Increment-Sequenzen.
    // Die WORM-Trigger werden für den kontrollierten Reset kurz deaktiviert.
    await db.exec(
      `ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain;
       ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;`
    );
    await db.exec(
      `TRUNCATE users, companies, clients, products, invoices, invoice_items, quotes, quote_items,
       payments, expenses, activity_log, audit_chain, archive_documents, login_throttle, sync_tombstones RESTART IDENTITY CASCADE`
    );
    await require('./sync').markReset('seed_force');
    await db.exec(
      `ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain;
       ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;`
    );
  }

  const user = await register(DEMO_EMAIL, DEMO_PASSWORD, 'Max Mustermann');
  await db.run(
    `UPDATE companies SET name=?, email=?, phone=?, website=?, address1=?, city=?, postal_code=?, country=?,
      vat_number=?, currency=?, invoice_terms=?, invoice_footer=?, tax_number=?, bank_details=?, zugferd=true, dunning_enabled=true WHERE user_id=?`,
    'Mustermann IT-Services',
    'rechnung@mustermann-it.example',
    '+49 30 1234567',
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
    // Beispiel-IBAN (Prüfziffer gültig) – IBAN/BIC werden in die XRechnung übernommen
    'Musterbank Berlin · IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX',
    user.id
  );
  const company = await db.get('SELECT * FROM companies WHERE user_id=?', user.id);

  const clients = [
    ['TechSolutions GmbH', 'Frau Anna Schmidt', 'buchhaltung@techsolutions.example', 'Berlin', '10117', 'Musterweg 3', 'Deutschland', 'DE987654321'],
    ['Handel & Partner KG', 'Herr Thomas Handel', 'info@handel-partner.example', 'Hamburg', '20095', 'Kaufmannsgasse 8', 'Deutschland', 'DE555444333'],
    ['Atelier Gestaltung AG', 'Frau Lena Kreativ', 'rechnungen@atelier-gestaltung.example', 'Zürich', '8001', 'Bahnhofstrasse 100', 'Schweiz', 'CHE-123.456.789'],
    ['Bäckerei Sonnenschein', 'Herr Peter Brot', 'peter@baeckerei-sonnenschein.example', 'München', '80331', 'Marienplatz 2', 'Deutschland', ''],
    ['Grüne Energie eG', 'Frau Sarah Öko', 'buchhaltung@gruene-energie.example', 'Freiburg', '79098', 'Solarweg 7', 'Deutschland', 'DE111222333'],
  ];
  const clientIds = [];
  for (const c of clients) {
    const info = await db.run(
      `INSERT INTO clients (company_id, name, contact_name, email, city, postal_code, address1, country, vat_number)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      company.id,
      c[0],
      c[1],
      c[2],
      c[3],
      c[4],
      c[5],
      c[6],
      c[7]
    );
    clientIds.push(info.lastInsertRowid);
  }
  // Käuferreferenz für die XRechnung (bei Behörden die Leitweg-ID)
  await db.run('UPDATE clients SET buyer_reference=? WHERE id=?', 'TS-EINKAUF-2026', clientIds[0]);

  const products = [
    ['Webentwicklung', 'Entwicklung und Umsetzung von Webanwendungen', 95, 'Std.', 19],
    ['IT-Beratung', 'Strategische Beratung und Konzeption', 120, 'Std.', 19],
    ['Wartungspauschale', 'Monatliche Wartung und Support', 250, 'Monat', 19],
    ['Server-Setup', 'Einrichtung und Konfiguration von Servern', 450, 'Pauschale', 19],
    ['Schulung', 'Individuelle Mitarbeiterschulung', 85, 'Std.', 19],
    ['Design-Paket', 'Erstellung von Corporate Design', 1200, 'Pauschale', 19],
    ['Reverse Charge Leistung', 'Dienstleistung an Unternehmer im EU-Ausland', 600, 'Pauschale', 0],
  ];
  const productIds = [];
  for (const p of products) {
    const info = await db.run(
      'INSERT INTO products (company_id, name, description, price, unit, tax_rate) VALUES (?,?,?,?,?,?)',
      company.id,
      p[0],
      p[1],
      p[2],
      p[3],
      p[4]
    );
    productIds.push(info.lastInsertRowid);
  }

  // ---- Rechnungen ----
  const invoiceDefs = [
    { client: 0, items: [[0, 24], [1, 6]], status: 'paid', daysAgo: 70, paid: true },
    { client: 1, items: [[2, 3], [3, 1]], status: 'paid', daysAgo: 45, paid: true },
    { client: 2, items: [[5, 1], [1, 4]], status: 'partial', daysAgo: 25, partial: 800 },
    { client: 3, items: [[4, 8]], status: 'sent', daysAgo: 10 },
    { client: 4, items: [[0, 40], [1, 10], [2, 6]], status: 'sent', daysAgo: 20 },
    { client: 0, items: [[6, 1]], status: 'sent', daysAgo: 5 },
    { client: 1, items: [[2, 1]], status: 'draft', daysAgo: 0 },
    { client: 2, items: [[0, 12]], status: 'overdue', daysAgo: 50 },
  ];

  for (const def of invoiceDefs) {
    const items = def.items.map(([pi, qty]) => ({
      product_id: productIds[pi],
      description: products[pi][0] + ' – ' + products[pi][1],
      quantity: qty,
      unit_price: products[pi][2],
      tax_rate: products[pi][4],
      discount: 0,
    }));
    const date = daysFromNow(-def.daysAgo);
    const due = daysFromNow(-def.daysAgo + 14);
    const inv = await docs.createInvoice(company, {
      client_id: clientIds[def.client],
      invoice_date: date,
      due_date: due,
      status: def.status === 'draft' ? 'draft' : 'sent',
      notes: 'Vielen Dank für die angenehme Zusammenarbeit.',
      items,
    });
    if (def.paid) {
      const number = await nextNumber(company, 'payment');
      await db.run(
        `INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method, transaction_reference)
         VALUES (?,?,?,?,?,?,?,?)`,
        company.id,
        clientIds[def.client],
        inv.id,
        number,
        daysFromNow(-def.daysAgo + 12),
        inv.total,
        'bank_transfer',
        `Ueberweisung ${inv.number}`
      );
      await docs.recalcInvoicePayment(inv.id);
      await db.run(`UPDATE invoices SET status='paid' WHERE id=?`, inv.id);
    } else if (def.partial) {
      const number = await nextNumber(company, 'payment');
      await db.run(
        `INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method, transaction_reference)
         VALUES (?,?,?,?,?,?,?,?)`,
        company.id,
        clientIds[def.client],
        inv.id,
        number,
        daysFromNow(-def.daysAgo + 10),
        def.partial,
        'bank_transfer',
        `Teilzahlung ${inv.number}`
      );
      await docs.recalcInvoicePayment(inv.id);
    }
  }

  // ---- Angebote ----
  await docs.createQuote(company, {
    client_id: clientIds[4],
    quote_date: daysFromNow(-8),
    valid_until: daysFromNow(22),
    status: 'sent',
    items: [
      { product_id: productIds[0], description: 'Webentwicklung – Kundenportal', quantity: 60, unit_price: 95, tax_rate: 19 },
      { product_id: productIds[5], description: 'Design-Paket – Corporate Design', quantity: 1, unit_price: 1200, tax_rate: 19 },
    ],
  });
  await docs.createQuote(company, {
    client_id: clientIds[1],
    quote_date: daysFromNow(-3),
    valid_until: daysFromNow(27),
    status: 'approved',
    items: [{ product_id: productIds[3], description: 'Server-Setup – Cluster', quantity: 2, unit_price: 450, tax_rate: 19 }],
  });

  // ---- Ausgaben ----
  const expenses = [
    ['Strato AG', 'Software/Abos', 49.9, 7.97, -40],
    ['Bürobedarf Meyer', 'Bürobedarf', 124.5, 19.9, -35],
    ['DB Bahn', 'Reisekosten', 189.0, 0, -20],
    ['Werbung Online GmbH', 'Sonstiges', 350.0, 55.9, -15],
    ['Telekom', 'Telefon/Internet', 79.99, 12.77, -10],
    ['Restaurant Adria', 'Bewirtung', 96.4, 7.72, -5],
  ];
  for (const [vendor, cat, amount, tax, days] of expenses) {
    await db.run(
      `INSERT INTO expenses (company_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      company.id,
      vendor,
      cat,
      amount,
      tax,
      daysFromNow(days),
      'EUR',
      '',
      false
    );
  }

  // ---- Projekt + Aufgaben + Zeiterfassung ----
  const projInfo = await db.run(
    `INSERT INTO projects (company_id, client_id, name, description, budget, hourly_rate, start_date, status)
     VALUES (?,?,?,?,?,?,?,?)`,
    company.id,
    clientIds[4],
    'Kundenportal Relaunch',
    'Neuauflage des Kundenportals inkl. Design und Umsetzung.',
    12000,
    95,
    daysFromNow(-30),
    'active'
  );
  const projId = projInfo.lastInsertRowid;
  const taskInfo = await db.run(
    `INSERT INTO tasks (company_id, project_id, description, billable, hourly_rate, status) VALUES (?,?,?,?,?,?)`,
    company.id,
    projId,
    'Konzeption & Design',
    true,
    95,
    'open'
  );
  for (const [days, min, desc] of [
    [-12, 240, 'Workshop & Konzeption'],
    [-8, 180, 'Wireframes erstellen'],
    [-4, 300, 'Umsetzung Frontend'],
  ]) {
    await db.run(
      `INSERT INTO time_entries (company_id, project_id, task_id, user_id, entry_date, minutes, description, billable, hourly_rate)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      company.id,
      projId,
      taskInfo.lastInsertRowid,
      user.id,
      daysFromNow(days),
      min,
      desc,
      true,
      95
    );
  }

  // ---- Lieferant + Bestellung ----
  const vInfo = await db.run(
    `INSERT INTO vendors (company_id, name, email, city, country, iban) VALUES (?,?,?,?,?,?)`,
    company.id,
    'Hardware Grosshandel GmbH',
    'verkauf@hardware-gh.example',
    'Köln',
    'Deutschland',
    'DE89370400440532013000'
  );
  const poInfo = await db.run(
    `INSERT INTO purchase_orders (company_id, vendor_id, number, po_date, status, subtotal, tax_total, total)
     VALUES (?,?,?,?,?,?,?,?)`,
    company.id,
    vInfo.lastInsertRowid,
    'BE-2026-0001',
    daysFromNow(-15),
    'sent',
    2000,
    380,
    2380
  );
  await db.run(
    `INSERT INTO purchase_order_items (purchase_order_id, description, quantity, unit_price, tax_rate, line_total, sort_order)
     VALUES (?,?,?,?,?,?,?)`,
    poInfo.lastInsertRowid,
    'Server-Hardware',
    2,
    1000,
    19,
    2000,
    0
  );

  // ---- Wiederkehrende Rechnung ----
  const recInfo = await db.run(
    `INSERT INTO recurring_invoices (company_id, client_id, frequency, interval_count, start_date, next_run_date, due_days, auto_send, status, currency, generated_count)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    company.id,
    clientIds[0],
    'monthly',
    1,
    daysFromNow(3),
    daysFromNow(3),
    14,
    false,
    'active',
    'EUR',
    0
  );
  await db.run(
    `INSERT INTO recurring_invoice_items (recurring_invoice_id, description, quantity, unit_price, tax_rate, discount, sort_order)
     VALUES (?,?,?,?,?,?,?)`,
    recInfo.lastInsertRowid,
    'Wartungspauschale – monatlicher Support',
    1,
    250,
    19,
    0,
    0
  );

  console.log('\n  Demo-Daten wurden angelegt!');
  console.log('  ─────────────────────────────');
  console.log(`  E-Mail:   ${DEMO_EMAIL}`);
  console.log(`  Passwort: ${DEMO_PASSWORD}\n`);
  void round;
}

if (require.main === module) {
  run()
    .then(() => db.pool.end())
    .catch((e) => {
      console.error('Seed fehlgeschlagen:', e.message);
      process.exit(1);
    });
}

module.exports = { productionRefusal, forceResetRefusal, daysFromNow };
