// Lasttest ohne zusätzliche Abhängigkeiten: misst Durchsatz und Latenzen der wichtigsten Endpunkte.
// Voraussetzung: laufender Server mit Demo-Daten, für aussagekräftige Werte mit `scripts/perf-seed.js` gefüllt
// und hohen Rate-Limits (BELEGBAUM_RATELIMIT_MAX). Anleitung: docs/betrieb.md → „Last- und Performancetest“.
//
// Aufruf: node scripts/loadtest.mjs [--url http://localhost:3000] [--seconds 5] [--concurrency 10] [--only dashboard,search]
// Ausgabe: Tabelle je Szenario (Anfragen/s, p50/p95/p99 in ms, Fehler); Exit-Code 1, wenn Anfragen scheitern.

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const BASE = arg('url', process.env.BELEGBAUM_URL || 'http://localhost:3000');
const SECONDS = Number(arg('seconds', 5));
const CONCURRENCY = Number(arg('concurrency', 10));
const ONLY = (arg('only', '') || '').split(',').filter(Boolean);

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: process.env.BELEGBAUM_LOADTEST_EMAIL || 'demo@example.org', password: process.env.BELEGBAUM_LOADTEST_PASSWORD || 'demo1234' }),
});
if (!login.ok) {
  console.error(`Login fehlgeschlagen (${login.status}) – läuft der Server mit Demo-Daten?`);
  process.exit(1);
}
const { token } = await login.json();
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const anyInvoice = (await (await fetch(`${BASE}/api/invoices?limit=1&status=unpaid`, { headers })).json()).data[0];

const year = new Date().getFullYear();
const SCENARIOS = [
  ['dashboard', 'GET', '/api/dashboard'],
  ['invoices', 'GET', '/api/invoices?limit=50'],
  ['invoices-search', 'GET', '/api/invoices?limit=50&q=Kunde%2042'],
  ['invoices-unpaid', 'GET', '/api/invoices?limit=50&status=unpaid'],
  ['invoice-detail', 'GET', `/api/invoices/${anyInvoice ? anyInvoice.id : 1}`],
  ['clients', 'GET', '/api/clients?limit=50'],
  ['quotes', 'GET', '/api/quotes?limit=50'],
  ['payments', 'GET', '/api/payments?limit=50'],
  ['expenses', 'GET', '/api/expenses?limit=50'],
  ['search', 'GET', '/api/search?q=Perf-Kunde%2012'],
  ['aged-receivables', 'GET', '/api/reports/aged-receivables'],
  ['profit-loss', 'GET', `/api/reports/profit-loss?year=${year}`],
  ['tax-summary', 'GET', `/api/reports/tax-summary?from=${year}-01-01&to=${year}-12-31`],
  ['sales-by-client', 'GET', '/api/reports/sales-by-client'],
  ['report-builder', 'POST', '/api/reports/builder/run', { definition: { entity: 'invoices', group_by: [{ field: 'invoice_date', period: 'month' }], metrics: [{ fn: 'sum', field: 'total' }] } }],
  ['projects', 'GET', '/api/projects'],
  ['tasks-board', 'GET', '/api/tasks?assigned=none'],
  ['time', 'GET', '/api/time?limit=50'],
].filter(([name]) => !ONLY.length || ONLY.includes(name));

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN);

async function run([name, method, path, body]) {
  const lat = [];
  let errors = 0;
  let firstError = '';
  const deadline = Date.now() + SECONDS * 1000;
  const worker = async () => {
    while (Date.now() < deadline) {
      const t = performance.now();
      try {
        const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
        await res.arrayBuffer();
        if (!res.ok) {
          errors++;
          firstError ||= `HTTP ${res.status}`;
        }
      } catch (e) {
        errors++;
        firstError ||= e.message;
      }
      lat.push(performance.now() - t);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  lat.sort((a, b) => a - b);
  return { name, rps: lat.length / SECONDS, p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), n: lat.length, errors, firstError };
}

console.log(`Lasttest gegen ${BASE}: ${SECONDS} s je Szenario, ${CONCURRENCY} parallele Verbindungen\n`);
console.log('Szenario'.padEnd(18), 'Anfr./s'.padStart(8), 'p50 ms'.padStart(8), 'p95 ms'.padStart(8), 'p99 ms'.padStart(8), 'Fehler'.padStart(7));
let failed = 0;
for (const s of SCENARIOS) {
  const r = await run(s);
  failed += r.errors;
  const f = (v) => (Number.isFinite(v) ? v.toFixed(0) : '–').padStart(8);
  console.log(r.name.padEnd(18), r.rps.toFixed(1).padStart(8), f(r.p50), f(r.p95), f(r.p99), String(r.errors).padStart(7), r.firstError ? ` (${r.firstError})` : '');
}
process.exit(failed ? 1 : 0);
