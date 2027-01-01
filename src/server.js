'use strict';

const path = require('path');
// The server's connections carry a name: the update procedure uses it to see that it is still running (src/updateProcedure.js)
if (!process.env.PGAPPNAME) process.env.PGAPPNAME = 'belegbaum-server';
// Offline mode (BELEGBAUM_OFFLINE): block outgoing calls before a module can use them
require('./offline').install();
const express = require('express'); // Express 5: rejected promises from handlers go directly to the error handler
const cookieParser = require('cookie-parser');
const { requireAuth, attachRole } = require('./auth');
const { requireModule, requireModuleWrite } = require('./permissions');
const { requestId, requestLogger, rateLimit } = require('./http');
const { assertProductionSecret } = require('./utils');
const { createErrorHandler } = require('./errorHandler');
const { securityHeaders, sameOriginGuard, contentTypeGuard, apiDocsPublic } = require('./securityHeaders');
const maintenance = require('./maintenance');
const demoMode = require('./demoMode');
const monitoring = require('./monitoring');
const db = require('./db');

const app = express();
// Reverse proxy: 1 = exactly one proxy in front (nginx/Caddy) that sets X-Forwarded-For correctly.
// Without configuration X-Forwarded-For is ignored – no way around the rate limit/throttle.
const trustProxy = process.env.BELEGBAUM_TRUST_PROXY;
app.set('trust proxy', !trustProxy || trustProxy === 'false' ? false : trustProxy === '1' || trustProxy === 'true' ? 1 : trustProxy);
const PORT = process.env.PORT || 3000;
let server = null;

// Security headers (CSP, clickjacking, nosniff, HSTS in production) for all responses
app.disable('x-powered-by');
app.use(securityHeaders());
const DEMO = demoMode.enabled();
if (DEMO) app.use(demoMode.noIndex());

// Keep the raw body for checking webhook signatures (Stripe/PayPal)
const keepRaw = (req, _res, buf) => {
  req.rawBody = buf;
};
// Bodies are only read once it is clear who is asking:
// - Areas reachable anonymously (sign-in, portal, public links): only small, uncompressed bodies (64 KB);
//   they are parsed before rate limit and sign-in.
// - Signed-in API (logos, imports as JSON) and payment webhooks (large provider events): 2 MB, but only after the
//   rate limit or sign-in (see `/api/pay` and the router `api`). This way an anonymous 2 MB body no longer costs
//   computing time before the 401.
// `sanitize` removes single surrogates/NUL right after parsing (PostgreSQL rejects them; log/archive would fail).
const sanitize = require('./http').sanitizeBody();
const jsonSmall = express.json({ limit: '64kb', inflate: false, verify: keepRaw });
const jsonLarge = express.json({ limit: '2mb', verify: keepRaw });
// CAMT needs about 1.5 KB per booking, so a statement with the 5000 transactions of an import is larger than 2 MB
const jsonStatement = express.json({ limit: '8mb' });
/** Parser and clean-up as one middleware. */
const withBody = (parser) => (req, res, next) => parser(req, res, (err) => (err ? next(err) : sanitize(req, res, next)));
const parseSmall = withBody(jsonSmall);
const parseLarge = withBody(jsonLarge);
const parseStatement = withBody(jsonStatement);
const ANON_PREFIXES = ['/api/auth', '/api/portal', '/api/public'];
// Error messages in the language of the interface: before parsers, guards and routes, so that every JSON response is
// covered – including 413/415 of the parser below
app.use('/api', require('./errorMessages').localizeErrors);
// Demo mode: nothing that writes gets any further, not even to the body parser
if (DEMO) app.use('/api', demoMode.guard(), demoMode.expensiveLimit());
app.use((req, res, next) => {
  const p = req.path.toLowerCase();
  return ANON_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`)) ? parseSmall(req, res, next) : next();
});
app.use(cookieParser());
// Never store API responses (documents, PDFs, exports) in browser or proxy caches
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(requestId());
app.use(requestLogger());
app.use(monitoring.metricsMiddleware());
// Maintenance mode (restore): 503 for the API, only /api/health stays reachable
app.use('/api', maintenance.middleware());
// CSRF protection: reject writing cookie requests from foreign websites
app.use('/api', sameOriginGuard());
// Writing API requests only with a JSON/multipart body (415 for form encodings)
app.use('/api', contentTypeGuard());

// --- Operating endpoints (public, not limited) ---
app.get('/api/health', (req, res) =>
  // Public: no version/uptime (would make targeted attacks easier); details under /api/metrics
  res.json({ status: 'ok', now: new Date().toISOString() })
);
const RL_WINDOW = Number(process.env.BELEGBAUM_RATELIMIT_WINDOW_MS || 60000);
const RL_MAX = Number(process.env.BELEGBAUM_RATELIMIT_MAX || 600);

// Public: notice line, offline mode and open registration for the interface
// (BELEGBAUM_NOTICE, BELEGBAUM_OFFLINE, BELEGBAUM_REGISTRATION, BELEGBAUM_SMTP_HOST); `demo`: demo account from `npm
// run seed` exists
app.get('/api/instance', rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'instance' }), async (req, res, next) => {
  try {
    const offline = require('./offline');
    const auth = require('./auth');
    res.json({
      notice: offline.notice(),
      offline: offline.isOffline(),
      blocked_text: offline.blockedText(),
      registration: auth.registrationOpen(),
      setup: await auth.setupPending(),
      // Empty and open for registration: the sign-in page starts with creating the account
      first_account: await auth.awaitsFirstAccount(),
      demo: await auth.demoAccountExists(),
      // Public demo without sign-in (BELEGBAUM_DEMO_MODE): the interface leaves out everything that needs an account of one's own
      demo_mode: DEMO,
      demo_links: DEMO ? demoMode.links() : undefined,
      feedback: require('./feedback').target(),
      // "Forgot password" only with a mail server of the instance (BELEGBAUM_SMTP_HOST); otherwise the sign-in hides
      // the link
      password_reset: require('./passwordReset').enabled(),
      // Address for signing in with a passkey; empty without a fixed HTTPS address or as long as nobody has a passkey
      passkey_origin: await require('./passkeys').signInOrigin(),
      // Session cookies are `Secure`: over plain HTTP the browser drops them, except on this computer (localhost)
      https_required: require('./sessionCookies').sessionCookieOptions(0).secure,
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
// Prometheus metrics: only with bearer BELEGBAUM_METRICS_TOKEN; disabled without a token (404)
app.get('/api/metrics', (req, res) => {
  if (!process.env.BELEGBAUM_METRICS_TOKEN) {
    return res.status(404).json({ error: 'Metrics are disabled (BELEGBAUM_METRICS_TOKEN not set).' });
  }
  if (!monitoring.checkMetricsToken(req.headers.authorization)) {
    return res.status(401).json({ error: 'Invalid or missing metrics token.' });
  }
  res.type('text/plain; version=0.0.4; charset=utf-8').send(monitoring.renderPrometheus());
});
// For monitoring from outside (docs/betrieb.md): 503 as soon as a fault is open. Separate from /api/health, by which containers are restarted:
// a full disk is no reason for that. Same token as the metrics.
app.get('/api/health/alerts', rateLimit({ windowMs: 60000, max: 60, prefix: 'alerts' }), async (req, res) => {
  if (!process.env.BELEGBAUM_METRICS_TOKEN) {
    return res.status(404).json({ error: 'Metrics are disabled (BELEGBAUM_METRICS_TOKEN not set).' });
  }
  if (!monitoring.checkMetricsToken(req.headers.authorization)) {
    return res.status(401).json({ error: 'Invalid or missing metrics token.' });
  }
  try {
    const { active, stale, last_check_at, checks } = await require('./failureAlerts').overview();
    const faults = checks.filter((c) => c.status === 'fault').map((c) => c.kind);
    const status = !active ? 'off' : faults.length ? 'fault' : stale ? 'stale' : 'ok';
    res.status(status === 'ok' ? 200 : 503).json({ status, faults, last_check_at });
  } catch (_) {
    res.status(503).json({ status: 'unavailable', faults: [], last_check_at: null });
  }
});

// --- Public API (with a stricter rate limit) ---
const AUTH_MAX = Number(process.env.BELEGBAUM_RATELIMIT_AUTH_MAX || 30);
const PUBLIC_MAX = Number(process.env.BELEGBAUM_RATELIMIT_PUBLIC_MAX || 120);

// Public document links generate PDFs – a limit of their own. The tracking pixel is exempt: it has its own limit
// and must always return the GIF.
const publicLimit = rateLimit({ windowMs: RL_WINDOW, max: PUBLIC_MAX, prefix: 'public' });
app.use('/api/public', (req, res, next) => (req.path.startsWith('/track/') ? next() : publicLimit(req, res, next)));
app.use('/api/public', require('./routes/public'));
app.use('/api/portal', rateLimit({ windowMs: RL_WINDOW, max: AUTH_MAX, prefix: 'portal' }));
app.use('/api/portal', require('./routes/portal'));
// The tight brake applies to sign-in and account operations (POST); reads such as /me on every page view count like the
// rest of the API – otherwise users behind a shared IP (office, NAT) end up at the sign-in after a few calls
const authLimit = rateLimit({ windowMs: RL_WINDOW, max: AUTH_MAX, prefix: 'auth' });
const authReadLimit = rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'auth-read' });
app.use('/api/auth', (req, res, next) => (req.method === 'GET' ? authReadLimit : authLimit)(req, res, next));
app.use('/api/auth', require('./routes/auth'));
// Payment flows (return/cancellation from the provider, webhooks) – public, token in the path
app.use('/api/pay', rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'pay' }));
app.use('/api/pay', parseLarge, require('./routes/pay'));

// --- API documentation (public) ---
// In production the specification is only for signed-in users (BELEGBAUM_PUBLIC_API_DOCS); the viewer /docs stays
// reachable
app.use('/api/openapi.json', rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'openapi' }));
app.get('/api/openapi.json', (req, res, next) => (apiDocsPublic() ? next() : requireAuth(req, res, next)), (req, res) =>
  res.json(require('./openapi'))
);
// pass `root` separately: otherwise Express 5 returns 404 as soon as the installation path contains a dot folder
// (~/.local …)
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
app.get('/docs', (req, res) => res.sendFile('docs.html', { root: PUBLIC_DIR }));

// --- Protected API ---
const api = express.Router();
api.use(rateLimit({ windowMs: RL_WINDOW, max: RL_MAX, prefix: 'api' }));
api.use(requireAuth);
// Large bodies only after rate limit and sign-in
api.use((req, res, next) => (/^\/banks\/import\/?$/i.test(req.path) ? parseStatement : parseLarge)(req, res, next));
api.use(attachRole);
if (DEMO) api.post('/demo/preferences', demoMode.preferences);
api.use('/dashboard', require('./routes/dashboard')); // without a lock: key figures filtered by read right
api.use('/clients', requireModule('clients'), require('./routes/clients'));
api.use('/client-groups', requireModule('clients'), require('./routes/clientGroups'));
api.use('/products', requireModule('products'), require('./routes/products'));
api.use('/invoices', requireModule('invoices'), require('./routes/invoices'));
api.use('/quotes', requireModule('quotes'), require('./routes/quotes'));
api.use('/order-confirmations', requireModule('quotes'), require('./routes/orderConfirmations'));
api.use('/delivery-notes', requireModule('invoices'), require('./routes/deliveryNotes'));
api.use('/payments', requireModule('payments'), require('./routes/payments'));
api.use('/cash-book', requireModule('payments'), require('./routes/cashBook'));
api.use('/assets', requireModule('expenses'), require('./routes/assets'));
api.use('/gateways', requireModule('admin'), require('./routes/gateways'));
api.use('/einvoice-inbox', requireModule('admin'), require('./routes/einvoiceInbox'));
api.use('/expenses', requireModule('expenses'), require('./routes/expenses'));
// Report builder: "run" is reached by POST but is a purely reading function → read right only
const reportsRead = requireModule('reports', 'read');
const reportsAccess = requireModule('reports');
api.use('/reports', (req, res, next) => (req.method === 'POST' && /^\/(builder\/run|saved\/\d+\/run)\/?$/.test(req.path) ? reportsRead : reportsAccess)(req, res, next), require('./routes/reports'));
api.use('/settings', require('./routes/settings')); // PUT /company + run-jobs: module "admin"; profile/password: everyone
api.use('/onboard', require('./routes/onboard')); // Onboarding: state for everyone signed in, sample data only for owner/admin (in the router)
api.use('/companies', require('./routes/companies'));
api.use('/dunning', requireModule('invoices'), require('./routes/dunning'));
api.use('/mail-failures', requireModule('invoices'), require('./routes/mailFailures'));
api.use('/recurring', requireModule('invoices'), require('./routes/recurring'));
api.use('/vendors', requireModule('expenses'), require('./routes/vendors'));
api.use('/attachments', require('./routes/attachments')); // right according to the module of the linked entity
api.use('/custom-fields', requireModuleWrite('admin'), require('./routes/customFields'));
api.use('/text-snippets', requireModuleWrite('admin'), require('./routes/textSnippets'));
api.use('/email', require('./routes/email')); // module "admin"; mail log of a document according to its module (see the router)
api.use('/api-tokens', requireModule('admin'), require('./routes/apiTokens'));
api.use('/webhooks', requireModule('admin'), require('./routes/webhooks'));
api.use('/exports', requireModule('exports'), require('./routes/exports'));
api.use('/2fa', require('./routes/twofa'));
api.use('/passkeys', require('./routes/passkeys')); // own account only, never an API token (in the router)
api.use('/banks', requireModule('payments'), require('./routes/banks'));
api.use('/import', requireModule('exports'), require('./routes/import'));
api.use('/recurring-expenses', requireModule('expenses'), require('./routes/recurringExpenses'));
api.use('/recurring-quotes', requireModule('quotes'), require('./routes/recurringQuotes'));
api.use('/exchange-rates', requireModuleWrite('invoices'), require('./routes/exchangeRates'));
api.use('/audit', requireModule('audit'), require('./routes/audit'));
api.use('/search', require('./routes/search')); // only groups with a read right
api.use('/sync', require('./routes/sync')); // Deletion notes for the app, each kind according to the read right of its module
api.use('/devices', require('./routes/devices')); // Push devices of the app (app session only, never an API token)
api.use('/backups', require('./routes/backups'));
api.use('/monitoring', require('./routes/monitoring'));
// Feedback button: everyone signed in, at most 20 per user and hour (see src/feedback.js)
const feedbackLimiter = new (require('./http').RateLimiter)({ windowMs: 60 * 60 * 1000, max: 20 });
api.post('/feedback', async (req, res) => {
  const fb = require('./feedback');
  if (fb.target().mode !== 'intern') return res.status(404).json({ error: 'On this installation, feedback is not sent through the app.' });
  if (!feedbackLimiter.check(`feedback:${req.user.id}`).allowed) return res.status(429).json({ error: 'Too much feedback – please try again later.' });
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
api.use('/', require('./routes/projects')); // /projects, /tasks, /time – module "projects" in the router
app.use('/api', api);

// --- Static frontend ---
if (DEMO) app.use(demoMode.entrance());
app.use(express.static(PUBLIC_DIR));

// SPA fallback
app.get(/^(?!\/api\/).*/, (req, res) => {
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

// error handler
app.use(createErrorHandler({ capture: monitoring.captureError }));

async function start() {
  assertProductionSecret();
  // Pending migrations only via the checked update procedure (pre-check, backup, proof), otherwise no start
  await require('./updateProcedure').onStart();
  await db.init();
  // Demo mode: create the sample company, or refuse a database with other data
  await demoMode.prepare();
  // Load login locks from the database (they survive restarts and crash loops)
  await require('./security').throttle.restore();
  await require('./securityChecks').logStartupWarnings();
  server = app.listen(PORT, () => {
    const host = process.env.PGHOST || '127.0.0.1';
    const name = process.env.PGDATABASE || 'belegbaum';
    // In the container PORT is the inner port; from outside the port mapping applies (BELEGBAUM_HOST_PORT)
    console.log(`\n  Belegbaum is running on port ${PORT}\n`);
    console.log(`  Database: PostgreSQL (${name} @ ${host})\n`);
    require('./scheduler').start();
  });
  return server;
}

/** Shuts down scheduler, HTTP server and database pool in an orderly way. */
async function shutdown(signal, exitCode = 0) {
  console.log(`\n  ${signal} received – shutting down …`);
  try {
    require('./scheduler').stop();
  } catch (_) {
    /* the scheduler is optional */
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    await require('./security').throttle.flush();
    await db.pool.end();
  } catch (_) {
    /* the pool may already be closed */
  }
  process.exit(exitCode);
}

if (require.main === module) {
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => shutdown(sig));
  process.on('unhandledRejection', (reason) => {
    monitoring.captureError(reason, { source: 'unhandledRejection' });
  });
  process.on('uncaughtException', (err) => {
    // The state is undefined after this: capture and exit in an orderly way (the supervisor restarts)
    // Exit hard after 10 s at the latest, so that the supervisor restarts (hanging shutdown)
    setTimeout(() => process.exit(1), 10000).unref();
    monitoring.captureError(err, { source: 'uncaughtException' }).finally(() => shutdown('uncaughtException', 1));
  });
  start().catch((e) => {
    console.error('Start failed:', e.message);
    process.exit(1);
  });
}

module.exports = { app, start, shutdown };
