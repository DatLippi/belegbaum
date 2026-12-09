'use strict';

const path = require('path');
// Verbindungen des Servers tragen einen Namen: die Update-Prozedur erkennt daran, dass er noch läuft (src/wartung.js)
if (!process.env.PGAPPNAME) process.env.PGAPPNAME = 'belegbaum-server';
// Offline-Betrieb (BELEGBAUM_OFFLINE): ausgehende Aufrufe sperren, bevor ein Modul sie nutzen kann
require('./offline').install();
const express = require('express'); // Express 5: abgelehnte Promises aus Handlern gehen direkt an den Fehlerhandler
const cookieParser = require('cookie-parser');
const { requireAuth, attachRole } = require('./auth');
const { requireModule, requireModuleWrite } = require('./permissions');
const { requestId, requestLogger, rateLimit } = require('./http');
const { assertProductionSecret } = require('./utils');
const { createErrorHandler } = require('./errorHandler');
const { securityHeaders, sameOriginGuard, contentTypeGuard, apiDocsPublic } = require('./securityHeaders');
const maintenance = require('./maintenance');
const monitoring = require('./monitoring');
const db = require('./db');

const app = express();
// Reverse-Proxy: 1 = genau ein Proxy davor (nginx/Caddy), der X-Forwarded-For korrekt setzt.
// Ohne Konfiguration wird X-Forwarded-For ignoriert – keine Umgehung von Rate-Limit/Throttle.
const trustProxy = process.env.BELEGBAUM_TRUST_PROXY;
app.set('trust proxy', !trustProxy || trustProxy === 'false' ? false : trustProxy === '1' || trustProxy === 'true' ? 1 : trustProxy);
const PORT = process.env.PORT || 3000;
let server = null;

// Sicherheits-Header (CSP, Clickjacking, nosniff, HSTS in Produktion) für alle Antworten
app.disable('x-powered-by');
app.use(securityHeaders());

// Rohkörper für Webhook-Signaturprüfungen (Stripe/PayPal) aufbewahren
const keepRaw = (req, _res, buf) => {
  req.rawBody = buf;
};
// Körper werden erst gelesen, wenn feststeht, wer fragt:
// - Anonym erreichbare Bereiche (Anmeldung, Portal, öffentliche Links): nur kleine, unkomprimierte Körper (64 KB);
//   sie werden vor Rate-Limit und Anmeldung geparst.
// - Angemeldete API (Logos, Importe als JSON) und Zahlungs-Webhooks (große Anbieter-Ereignisse): 2 MB, aber erst nach
//   Rate-Limit bzw. Anmeldung (siehe `/api/pay` und den Router `api`). So kostet ein anonymer 2-MB-Körper keine
//   Rechenzeit mehr vor der 401.
// Einzelne Surrogate/NUL entfernt `sanitize` direkt nach dem Parsen (PostgreSQL lehnt sie ab; Protokoll/Archiv würden scheitern).
const sanitize = require('./http').sanitizeBody();
const jsonSmall = express.json({ limit: '64kb', inflate: false, verify: keepRaw });
const jsonLarge = express.json({ limit: '2mb', verify: keepRaw });
/** Parser und Bereinigung als eine Middleware. */
const withBody = (parser) => (req, res, next) => parser(req, res, (err) => (err ? next(err) : sanitize(req, res, next)));
const parseSmall = withBody(jsonSmall);
const parseLarge = withBody(jsonLarge);
const ANON_PREFIXES = ['/api/auth', '/api/portal', '/api/public'];
app.use((req, res, next) => {
  const p = req.path.toLowerCase();
  return ANON_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`)) ? parseSmall(req, res, next) : next();
});
app.use(cookieParser());
// API-Antworten (Belege, PDFs, Exporte) nie in Browser- oder Proxy-Caches ablegen
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(requestId());
app.use(requestLogger());
app.use(monitoring.metricsMiddleware());
// Wartungsmodus (Restore): 503 für die API, nur /api/health bleibt erreichbar
// Fehlermeldungen in der Sprache der Oberfläche (vor allen Routen und Guards, damit jede JSON-Antwort erfasst wird)
app.use('/api', require('./errorMessages').localizeErrors);
app.use('/api', maintenance.middleware());
// CSRF-Schutz: schreibende Cookie-Anfragen von fremden Websites ablehnen
app.use('/api', sameOriginGuard());
// Schreibende API-Anfragen nur mit JSON-/Multipart-Körper (415 für Formular-Kodierungen)
app.use('/api', contentTypeGuard());

// --- Betriebs-Endpunkte (öffentlich, nicht limitiert) ---
app.get('/api/health', (req, res) =>
  // Öffentlich: keine Version/Laufzeit (erleichtert gezielte Angriffe); Details unter /api/metrics
  res.json({ status: 'ok', now: new Date().toISOString() })
);
// Öffentlich: Hinweiszeile, Offline-Betrieb und offene Registrierung für die Oberfläche
// (BELEGBAUM_HINWEIS, BELEGBAUM_OFFLINE, BELEGBAUM_REGISTRATION, BELEGBAUM_SMTP_HOST); `demo`: Demo-Konto aus `npm run seed` vorhanden
app.get('/api/instance', async (req, res, next) => {
  try {
    const offline = require('./offline');
    const auth = require('./auth');
    res.json({
      notice: offline.notice(),
      offline: offline.isOffline(),
      blocked_text: offline.blockedText(),
      registration: auth.registrationOpen(),
      setup: await auth.setupPending(),
      demo: await auth.demoAccountExists(),
      feedback: require('./feedback').target(),
      // „Passwort vergessen“ nur mit Mailserver der Instanz (BELEGBAUM_SMTP_HOST); sonst blendet die Anmeldung den Link aus
      password_reset: require('./passwordReset').enabled(),
    });
  } catch (e) {
    next(e);
  }
});
app.get('/api/ready', rateLimit({ windowMs: 60000, max: 120, prefix: 'ready' }), async (req, res) => {
  try {
    await db.get('SELECT 1 AS ok');
    res.json({ status: 'ready', db: 'up' });
  } catch (_) {
    res.status(503).json({ status: 'unavailable', db: 'down' });
  }
});
// Prometheus-Metriken: nur mit Bearer BELEGBAUM_METRICS_TOKEN; ohne Token deaktiviert (404)
app.get('/api/metrics', (req, res) => {
  if (!process.env.BELEGBAUM_METRICS_TOKEN) {
    return res.status(404).json({ error: 'Metriken sind deaktiviert (BELEGBAUM_METRICS_TOKEN nicht gesetzt).' });
  }
  if (!monitoring.checkMetricsToken(req.headers.authorization)) {
    return res.status(401).json({ error: 'Ungültiges oder fehlendes Metrik-Token.' });
  }
  res.type('text/plain; version=0.0.4; charset=utf-8').send(monitoring.renderPrometheus());
});

// --- Öffentliche API (mit strengerem Rate-Limit) ---
const RL_WINDOW = Number(process.env.BELEGBAUM_RATELIMIT_WINDOW_MS || 60000);
const RL_MAX = Number(process.env.BELEGBAUM_RATELIMIT_MAX || 600);
const AUTH_MAX = Number(process.env.BELEGBAUM_RATELIMIT_AUTH_MAX || 30);
const PUBLIC_MAX = Number(process.env.BELEGBAUM_RATELIMIT_PUBLIC_MAX || 120);

// Öffentliche Beleglinks erzeugen PDFs – eigenes Limit. Das Zähl-Pixel ist ausgenommen: Es hat ein eigenes Limit
// und muss immer das GIF liefern.
const publicLimit = rateLimit({ windowMs: RL_WINDOW, max: PUBLIC_MAX, prefix: 'public' });
app.use('/api/public', (req, res, next) => (req.path.startsWith('/track/') ? next() : publicLimit(req, res, next)));
app.use('/api/public', require('./routes/public'));
app.use('/api/portal', rateLimit({ windowMs: RL_WINDOW, max: AUTH_MAX, prefix: 'portal' }));
app.use('/api/portal', require('./routes/portal'));
// Die enge Bremse gilt für Anmelde- und Kontovorgänge (POST); Lesezugriffe wie /me bei jedem Seitenaufruf zählen wie
// die übrige API – sonst landen Nutzer hinter einer gemeinsamen IP (Büro, NAT) nach wenigen Aufrufen auf der Anmeldung
const authLimit = rateLimit({ windowMs: RL_WINDOW, max: AUTH_MAX, prefix: 'auth' });
const authReadLimit = rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'auth-read' });
app.use('/api/auth', (req, res, next) => (req.method === 'GET' ? authReadLimit : authLimit)(req, res, next));
app.use('/api/auth', require('./routes/auth'));
// Zahlungsabläufe (Rückkehr/Abbruch vom Anbieter, Webhooks) – öffentlich, Token im Pfad
app.use('/api/pay', rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'pay' }));
app.use('/api/pay', parseLarge, require('./routes/pay'));

// --- API-Dokumentation (öffentlich) ---
// Spezifikation in Produktion nur für Angemeldete (BELEGBAUM_PUBLIC_API_DOCS); der Viewer /docs bleibt erreichbar
app.get('/api/openapi.json', (req, res, next) => (apiDocsPublic() ? next() : requireAuth(req, res, next)), (req, res) =>
  res.json(require('./openapi'))
);
// `root` getrennt übergeben: sonst liefert Express 5 404, sobald der Installationspfad einen Punkt-Ordner enthält (~/.local …)
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
app.get('/docs', (req, res) => res.sendFile('docs.html', { root: PUBLIC_DIR }));

// --- Geschützte API ---
const api = express.Router();
api.use(rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'api' }));
api.use(requireAuth);
api.use(parseLarge); // große Körper erst nach Rate-Limit und Anmeldung
api.use(attachRole);
api.use('/dashboard', require('./routes/dashboard')); // ohne Sperre: Kennzahlen je Leserecht gefiltert
api.use('/clients', requireModule('clients'), require('./routes/clients'));
api.use('/client-groups', requireModule('clients'), require('./routes/clientGroups'));
api.use('/products', requireModule('products'), require('./routes/products'));
api.use('/invoices', requireModule('invoices'), require('./routes/invoices'));
api.use('/quotes', requireModule('quotes'), require('./routes/quotes'));
api.use('/payments', requireModule('payments'), require('./routes/payments'));
api.use('/gateways', requireModule('admin'), require('./routes/gateways'));
api.use('/einvoice-inbox', requireModule('admin'), require('./routes/einvoiceInbox'));
api.use('/expenses', requireModule('expenses'), require('./routes/expenses'));
// Report-Builder: „Ausführen“ ist per POST erreichbar, aber eine reine Lesefunktion → nur Leserecht
const reportsRead = requireModule('reports', 'read');
const reportsAccess = requireModule('reports');
api.use('/reports', (req, res, next) => (req.method === 'POST' && /^\/(builder\/run|saved\/\d+\/run)\/?$/.test(req.path) ? reportsRead : reportsAccess)(req, res, next), require('./routes/reports'));
api.use('/settings', require('./routes/settings')); // PUT /company + run-jobs: Modul „admin“; Profil/Passwort: jeder
api.use('/onboard', require('./routes/onboard')); // Onboarding: Status jeder Angemeldete, Beispieldaten nur Eigentümer/Admin (im Router)
api.use('/companies', require('./routes/companies'));
api.use('/dunning', requireModule('invoices'), require('./routes/dunning'));
api.use('/recurring', requireModule('invoices'), require('./routes/recurring'));
api.use('/vendors', requireModule('expenses'), require('./routes/vendors'));
api.use('/attachments', require('./routes/attachments')); // Recht nach Modul der verknüpften Entität
api.use('/custom-fields', requireModuleWrite('admin'), require('./routes/customFields'));
api.use('/email', require('./routes/email')); // Modul „admin“; Mail-Protokoll eines Belegs nach dessen Modul (siehe Router)
api.use('/api-tokens', requireModule('admin'), require('./routes/apiTokens'));
api.use('/webhooks', requireModule('admin'), require('./routes/webhooks'));
api.use('/exports', requireModule('exports'), require('./routes/exports'));
api.use('/2fa', require('./routes/twofa'));
api.use('/banks', requireModule('payments'), require('./routes/banks'));
api.use('/import', requireModule('exports'), require('./routes/import'));
api.use('/recurring-expenses', requireModule('expenses'), require('./routes/recurringExpenses'));
api.use('/recurring-quotes', requireModule('quotes'), require('./routes/recurringQuotes'));
api.use('/exchange-rates', requireModuleWrite('invoices'), require('./routes/exchangeRates'));
api.use('/audit', requireModule('audit'), require('./routes/audit'));
api.use('/search', require('./routes/search')); // nur Gruppen mit Leserecht
api.use('/sync', require('./routes/sync')); // Löschvermerke für die App, je Art nach Leserecht des Moduls
api.use('/devices', require('./routes/devices')); // Push-Geräte der App (nur App-Sitzung, nie API-Token)
api.use('/backups', require('./routes/backups'));
api.use('/monitoring', require('./routes/monitoring'));
// Feedback-Knopf: jeder Angemeldete, höchstens 20 je Benutzer und Stunde (siehe src/feedback.js)
const feedbackLimiter = new (require('./http').RateLimiter)({ windowMs: 60 * 60 * 1000, max: 20 });
api.post('/feedback', async (req, res) => {
  const fb = require('./feedback');
  if (fb.target().mode !== 'intern') return res.status(404).json({ error: 'Feedback geht auf dieser Installation nicht über die App.' });
  if (!feedbackLimiter.check(`feedback:${req.user.id}`).allowed) return res.status(429).json({ error: 'Zu viele Rückmeldungen – bitte später erneut.' });
  const b = req.body || {};
  const row = await fb.save({
    companyId: req.company.id,
    userId: req.user.id,
    kind: b.kind,
    message: b.message,
    page: b.page,
    userAgent: req.get('user-agent'),
    appVersion: require('../package.json').version,
  });
  res.status(201).json({ data: row });
});
api.use('/', require('./routes/projects')); // /projects, /tasks, /time – Modul „projects“ im Router
app.use('/api', api);

// --- Statisches Frontend ---
app.use(express.static(PUBLIC_DIR));

// SPA-Fallback
app.get(/^(?!\/api\/).*/, (req, res) => {
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

// Fehlerhandler
app.use(createErrorHandler({ capture: monitoring.captureError }));

async function start() {
  assertProductionSecret();
  // Ausstehende Migrationen nur über die geprüfte Update-Prozedur (Vorprüfung, Sicherung, Nachweis), sonst kein Start
  await require('./wartung').beimStart();
  await db.init();
  // Login-Sperren aus der Datenbank laden (überstehen Neustarts und Absturzschleifen)
  await require('./security').throttle.restore();
  await require('./securityChecks').logStartupWarnings();
  server = app.listen(PORT, () => {
    const host = process.env.PGHOST || '127.0.0.1';
    const name = process.env.PGDATABASE || 'belegbaum';
    // Im Container ist PORT der innere Port; von außen gilt das Port-Mapping (BELEGBAUM_HOST_PORT)
    console.log(`\n  Belegbaum läuft auf Port ${PORT}\n`);
    console.log(`  Datenbank: PostgreSQL (${name} @ ${host})\n`);
    require('./scheduler').start();
  });
  return server;
}

/** Fährt Scheduler, HTTP-Server und DB-Pool geordnet herunter. */
async function shutdown(signal, exitCode = 0) {
  console.log(`\n  ${signal} empfangen – fahre herunter …`);
  try {
    require('./scheduler').stop();
  } catch (_) {
    /* Scheduler optional */
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    await require('./security').throttle.flush();
    await db.pool.end();
  } catch (_) {
    /* Pool ggf. bereits geschlossen */
  }
  process.exit(exitCode);
}

if (require.main === module) {
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => shutdown(sig));
  process.on('unhandledRejection', (reason) => {
    monitoring.captureError(reason, { source: 'unhandledRejection' });
  });
  process.on('uncaughtException', (err) => {
    // Zustand ist danach undefiniert: erfassen und geordnet beenden (Supervisor startet neu)
    // Spätestens nach 10 s hart beenden, damit der Supervisor neu startet (hängendes Herunterfahren)
    setTimeout(() => process.exit(1), 10000).unref();
    monitoring.captureError(err, { source: 'uncaughtException' }).finally(() => shutdown('uncaughtException', 1));
  });
  start().catch((e) => {
    console.error('Start fehlgeschlagen:', e.message);
    process.exit(1);
  });
}

module.exports = { app, start, shutdown };
