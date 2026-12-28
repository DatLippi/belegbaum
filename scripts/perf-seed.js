'use strict';

/**
 * Large amount of data for load and performance tests (throwaway databases only!).
 * Adds thousands of clients and tens of thousands of documents to the demo company (`npm run seed` first) via SQL
 * generate_series.
 *
 * Usage: PGDATABASE=belegbaum_perf node scripts/perf-seed.js [--scale 1]
 * Protection: runs only against databases whose name ends in `_perf`.
 */

const db = require('../src/db');

const scaleArg = process.argv.indexOf('--scale');
const SCALE = scaleArg > -1 ? Math.max(0.01, Number(process.argv[scaleArg + 1]) || 1) : 1;
const n = (base) => Math.max(1, Math.round(base * SCALE));

async function main() {
  const dbName = process.env.PGDATABASE || '';
  if (!/_perf$/.test(dbName)) {
    console.error(`Aborted: PGDATABASE "${dbName}" does not end in _perf – the script writes bulk data.`);
    process.exit(1);
  }
  await db.init();
  const company = await db.get("SELECT c.id FROM companies c JOIN users u ON u.id=c.user_id WHERE u.email='demo@example.org' ORDER BY c.id LIMIT 1");
  if (!company) throw new Error('The demo company is missing – run `npm run seed` first.');
  const cid = company.id;
  const counts = { clients: n(5000), products: n(500), invoices: n(50000), quotes: n(10000), expenses: n(20000), projects: n(200), tasks: n(2000), time: n(30000) };
  const t0 = Date.now();

  await db.exec(`
    INSERT INTO clients (company_id, name, email, city, country)
      SELECT ${cid}, 'Perf-Kunde ' || g, 'perf' || g || '@example.com', (ARRAY['Berlin','Hamburg','München','Köln'])[1 + g % 4], 'DE'
      FROM generate_series(1, ${counts.clients}) g;
    INSERT INTO products (company_id, name, price, tax_rate)
      SELECT ${cid}, 'Perf-Produkt ' || g, 10 + (g % 90), 19 FROM generate_series(1, ${counts.products}) g;
  `);
  const clientIds = `(SELECT array_agg(id ORDER BY id) FROM clients WHERE company_id=${cid} AND name LIKE 'Perf-Kunde %')`;

  // Invoices over three years, mixed statuses; two items per invoice
  await db.exec(`
    WITH cl AS (SELECT ${clientIds} AS ids)
    INSERT INTO invoices (company_id, client_id, number, invoice_date, due_date, status, subtotal, tax_total, total, amount_paid, balance, public_token, currency)
      SELECT ${cid}, cl.ids[1 + (g % array_length(cl.ids, 1))], 'PERF-' || g,
             CURRENT_DATE - (g % 1095), CURRENT_DATE - (g % 1095) + 14,
             (ARRAY['paid','paid','paid','sent','partial','draft','overdue','cancelled'])[1 + g % 8],
             100 + (g % 900), round((100 + (g % 900)) * 0.19, 2), round((100 + (g % 900)) * 1.19, 2),
             CASE WHEN g % 8 < 3 THEN round((100 + (g % 900)) * 1.19, 2) WHEN g % 8 = 4 THEN 50 ELSE 0 END,
             CASE WHEN g % 8 < 3 THEN 0 WHEN g % 8 = 4 THEN round((100 + (g % 900)) * 1.19, 2) - 50 ELSE round((100 + (g % 900)) * 1.19, 2) END,
             md5('perf-inv-' || g), 'EUR'
      FROM generate_series(1, ${counts.invoices}) g, cl;
    INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, tax_rate, line_total, sort_order)
      SELECT i.id, 'Leistung ' || k, 1, i.subtotal / 2, 19, i.subtotal / 2, k
      FROM invoices i CROSS JOIN generate_series(0, 1) k WHERE i.company_id=${cid} AND i.number LIKE 'PERF-%';
    INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method)
      SELECT company_id, client_id, id, 'PERF-Z-' || id, invoice_date + 10, amount_paid, 'bank_transfer'
      FROM invoices WHERE company_id=${cid} AND number LIKE 'PERF-%' AND amount_paid > 0;
  `);
  await db.exec(`
    WITH cl AS (SELECT ${clientIds} AS ids)
    INSERT INTO quotes (company_id, client_id, number, quote_date, valid_until, status, subtotal, tax_total, total, public_token, currency, tax_mode)
      SELECT ${cid}, cl.ids[1 + (g % array_length(cl.ids, 1))], 'PERF-A-' || g, CURRENT_DATE - (g % 1095), CURRENT_DATE - (g % 1095) + 30,
             (ARRAY['sent','approved','draft','converted','expired'])[1 + g % 5], 500, 95, 595, md5('perf-q-' || g), 'EUR', 'standard'
      FROM generate_series(1, ${counts.quotes}) g, cl;
    INSERT INTO quote_items (quote_id, description, quantity, unit_price, tax_rate, line_total, sort_order)
      SELECT id, 'Leistung', 1, 500, 19, 500, 0 FROM quotes WHERE company_id=${cid} AND number LIKE 'PERF-A-%';
    INSERT INTO expenses (company_id, vendor, category, amount, tax_amount, expense_date, currency)
      SELECT ${cid}, 'Lieferant ' || (g % 300), (ARRAY['Büro','Reise','Software','Miete'])[1 + g % 4], 10 + (g % 500), round((10 + (g % 500)) * 0.16, 2), CURRENT_DATE - (g % 1095), 'EUR'
      FROM generate_series(1, ${counts.expenses}) g;
    WITH cl AS (SELECT ${clientIds} AS ids)
    INSERT INTO projects (company_id, client_id, name, hourly_rate, status)
      SELECT ${cid}, cl.ids[1 + (g % array_length(cl.ids, 1))], 'Perf-Projekt ' || g, 90, 'active' FROM generate_series(1, ${counts.projects}) g, cl;
    INSERT INTO tasks (company_id, project_id, description, hourly_rate, status, sort_order)
      SELECT ${cid}, p.id, 'Aufgabe ' || k, 90, (ARRAY['open','in_progress','done'])[1 + k % 3], k
      FROM projects p CROSS JOIN generate_series(1, ${Math.max(1, Math.round(counts.tasks / counts.projects))}) k WHERE p.company_id=${cid} AND p.name LIKE 'Perf-Projekt %';
    INSERT INTO time_entries (company_id, project_id, user_id, entry_date, minutes, description, billable, hourly_rate)
      SELECT ${cid}, p.ids[1 + (g % array_length(p.ids, 1))], (SELECT user_id FROM companies WHERE id=${cid}), CURRENT_DATE - (g % 365), 15 + (g % 240), 'Arbeit', g % 5 <> 0, 90
      FROM generate_series(1, ${counts.time}) g, (SELECT array_agg(id) AS ids FROM projects WHERE company_id=${cid} AND name LIKE 'Perf-Projekt %') p;
    ANALYZE;
  `);
  console.log(`Performance data created in ${((Date.now() - t0) / 1000).toFixed(1)} s:`, counts);
  await db.pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
