'use strict';

/**
 * SQL-Profil einzelner Endpunkte: startet die App auf einem freien Port, ruft jeden Pfad einmal zum Aufwärmen und
 * einmal gemessen auf und listet die fünf langsamsten SQL-Abfragen. Nur gegen Test-/Perf-Datenbanken verwenden.
 * Aufruf: PGDATABASE=belegbaum_perf node scripts/sql-profile.js /api/dashboard /api/projects …
 */
process.env.BELEGBAUM_SCHEDULER = '0';
process.env.BELEGBAUM_RATELIMIT_MAX = '100000';
const db = require('../src/db');
const times = [];
const orig = db.pool.query.bind(db.pool);
db.pool.query = async (sql, params) => { const t = performance.now(); try { return await orig(sql, params); } finally { times.push([performance.now() - t, String(sql.text || sql).replace(/\s+/g, ' ').slice(0, 170)]); } };
const { app } = require('../src/server');
(async () => {
  await db.init();
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const { token } = await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'demo@example.org', password: 'demo1234' }) })).json();
  const h = { Authorization: 'Bearer ' + token };
  for (const path of process.argv.slice(2)) {
    await fetch(base + path, { headers: h }); // Aufwärmen
    times.length = 0;
    const t = performance.now();
    await (await fetch(base + path, { headers: h })).arrayBuffer();
    console.log(`\n${path}: ${(performance.now() - t).toFixed(0)} ms gesamt, SQL-Top 5:`);
    times.sort((a, b) => b[0] - a[0]).slice(0, 5).forEach(([ms, q]) => console.log(`  ${ms.toFixed(0).padStart(5)} ms  ${q}`));
  }
  srv.close(); await db.pool.end();
})();
