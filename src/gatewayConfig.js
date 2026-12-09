'use strict';

/** BELEGBAUM_SANDBOX_ONLY: 1/true/yes/on (fail-closed gegenüber Schreibvarianten). */
function sandboxOnly() {
  return ['1', 'true', 'yes', 'on', 'ja'].includes(String(process.env.BELEGBAUM_SANDBOX_ONLY || '').trim().toLowerCase());
}

/**
 * Konfiguration der Zahlungsanbieter je Firma.
 *
 * - Zugangsdaten liegen verschlüsselt in `company_gateways.config` (`src/secretBox.js`).
 * - Ausgaben (`view`) enthalten nie Secrets, nur `set` + die letzten vier Zeichen.
 * - Rückfall: Firmen mit Stripe-Keys in den alten Spalten `companies.stripe_*` funktionieren
 *   unverändert weiter; beim ersten Speichern wandern die Keys verschlüsselt in `company_gateways`.
 */
const crypto = require('crypto');
const db = require('./db');
const gateways = require('./integrations');
const { seal, open, openText } = require('./secretBox');
const { round } = require('./utils');

const { httpError } = require('./errorHandler');
const toBool = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';
const toAmount = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : round(v));

function driverFor(id) {
  const d = gateways.get(id);
  if (!d || !gateways.allowed(id)) throw httpError(404, 'Unbekannter Zahlungsanbieter');
  return d;
}

function legacyStripe(company) {
  // Alt-Felder können verschlüsselt (v1:) oder als Klartext (Altbestand) vorliegen – vor der Präfix-Prüfung entschlüsseln
  const secretKey = company ? openText(company.stripe_secret) : '';
  if (!secretKey) return null;
  if (sandboxOnly() && !secretKey.startsWith('sk_test_')) return null;
  return {
    id: null,
    gateway: 'stripe',
    enabled: true,
    test_mode: secretKey.startsWith('sk_test'),
    config: {
      secret_key: secretKey,
      publishable_key: company.stripe_publishable || '',
      webhook_secret: openText(company.stripe_webhook_secret),
    },
    config_error: '',
    methods: ['credit_card'],
    min_amount: null,
    max_amount: null,
    sort_order: 0,
    webhook_key: null,
    legacy: true,
  };
}

function defaults(driver) {
  return {
    id: null,
    gateway: driver.id,
    enabled: driver.id === 'bank_transfer', // Überweisung war schon immer verfügbar
    test_mode: false,
    config: {},
    config_error: '',
    methods: [...driver.defaultMethods],
    min_amount: null,
    max_amount: null,
    sort_order: 100,
    webhook_key: null,
    legacy: false,
  };
}

function fromRow(row) {
  let config = {};
  let configError = '';
  try {
    config = open(row.config);
  } catch (_) {
    configError = 'Zugangsdaten nicht lesbar (BELEGBAUM_SECRET geändert?) – bitte neu eintragen.';
  }
  return {
    id: row.id,
    company_id: row.company_id,
    gateway: row.gateway,
    enabled: row.enabled,
    test_mode: row.test_mode,
    config,
    config_error: configError,
    methods: Array.isArray(row.methods) ? row.methods : [],
    min_amount: row.min_amount,
    max_amount: row.max_amount,
    sort_order: row.sort_order,
    webhook_key: row.webhook_key,
    legacy: false,
  };
}

/** Alle registrierten Anbieter mit der Konfiguration dieser Firma (gespeichert, Altspalten oder Standard). */
async function load(company) {
  const rows = await db.all('SELECT * FROM company_gateways WHERE company_id=?', company.id);
  const stored = new Map(rows.map((r) => [r.gateway, fromRow(r)]));
  return gateways
    .list()
    .map((d) => stored.get(d.id) || (d.id === 'stripe' && legacyStripe(company)) || defaults(d))
    .sort((a, b) => a.sort_order - b.sort_order);
}

async function get(company, gatewayId) {
  driverFor(gatewayId);
  return (await load(company)).find((e) => e.gateway === gatewayId);
}

/** Aktiv und mit allen Pflicht-Zugangsdaten? */
function isReady(entry) {
  const d = gateways.get(entry.gateway);
  if (sandboxOnly() && ['stripe', 'paypal'].includes(entry.gateway)) {
    if (!entry.test_mode) return false;
    if (entry.gateway === 'stripe' &&
        (!String(entry.config.secret_key || '').startsWith('sk_test_') || !entry.config.webhook_secret)) return false;
    if (entry.gateway === 'paypal' && !entry.config.webhook_id) return false;
  }
  return !!(d && entry.enabled && !entry.config_error && d.isConfigured(entry.config));
}

/** Ausgabe für die Verwaltung – ohne Secrets. */
function view(entry, baseUrl, showWebhook = false) {
  const d = driverFor(entry.gateway);
  const config = {};
  const secrets = {};
  for (const f of d.configFields) {
    const v = entry.config[f.key];
    if (f.secret) secrets[f.key] = { set: !!v, hint: v ? `••••${String(v).slice(-4)}` : '' };
    else config[f.key] = v || '';
  }
  return {
    gateway: entry.gateway,
    label: d.label,
    enabled: entry.enabled,
    test_mode: entry.test_mode,
    methods: entry.methods,
    supported_methods: d.methods,
    min_amount: entry.min_amount,
    max_amount: entry.max_amount,
    sort_order: entry.sort_order,
    fields: d.configFields,
    config,
    secrets,
    configured: isReady(entry),
    config_error: entry.config_error,
    legacy: entry.legacy,
    webhook_url: showWebhook && entry.id && d.parseWebhook ? `${baseUrl}/api/pay/webhook/${entry.id}/${entry.webhook_key}` : null,
  };
}

/** Speichern: leere Secret-Felder bleiben unverändert; Altspalten werden übernommen und geleert. */
async function save(company, gatewayId, input = {}) {
  const d = driverFor(gatewayId);
  const current = await get(company, gatewayId);
  const config = { ...current.config };
  const given = input.config || {};
  for (const f of d.configFields) {
    if (given[f.key] === undefined) continue;
    // Leer oder die angezeigte Maske („••••1234“) zurückgeschickt: gespeichertes Secret behalten
    if (f.secret && (given[f.key] === '' || String(given[f.key]).startsWith('••••'))) continue;
    config[f.key] = String(given[f.key]).trim();
  }
  const methods = input.methods !== undefined ? [...new Set([].concat(input.methods))].filter((m) => d.methods.includes(m)) : current.methods;
  if (!methods.length) throw httpError(400, 'Mindestens eine Zahlungsart auswählen');
  const min = input.min_amount !== undefined ? toAmount(input.min_amount) : current.min_amount;
  const max = input.max_amount !== undefined ? toAmount(input.max_amount) : current.max_amount;
  if (min != null && max != null && Number(min) > Number(max)) throw httpError(400, 'Mindestbetrag ist größer als der Höchstbetrag');
  const enabled = input.enabled !== undefined ? toBool(input.enabled) : current.enabled;
  const testMode = input.test_mode !== undefined ? toBool(input.test_mode) : current.test_mode;
  if (sandboxOnly() && ['stripe', 'paypal'].includes(gatewayId)) {
    if (!testMode) throw httpError(400, 'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) sind nur Sandbox-Zahlungen erlaubt (Testmodus einschalten).');
    if (gatewayId === 'stripe' && config.secret_key && !config.secret_key.startsWith('sk_test_')) {
      throw httpError(400, 'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) nur Stripe-Testschlüssel (sk_test_…) verwenden.');
    }
    if (enabled && gatewayId === 'stripe' && !config.webhook_secret) {
      throw httpError(400, 'Zum Aktivieren das Stripe-Webhook-Secret (whsec_…) hinterlegen.');
    }
    if (enabled && gatewayId === 'paypal' && !config.webhook_id) {
      throw httpError(400, 'Zum Aktivieren die PayPal-Sandbox-Webhook-ID hinterlegen.');
    }
  }
  if (enabled && !d.isConfigured(config)) throw httpError(400, 'Zum Aktivieren fehlen Zugangsdaten');

  await db.run(
    `INSERT INTO company_gateways (company_id, gateway, enabled, test_mode, config, methods, min_amount, max_amount, sort_order, webhook_key)
     VALUES (?,?,?,?,?,?::jsonb,?,?,?,?)
     ON CONFLICT (company_id, gateway) DO UPDATE SET enabled=EXCLUDED.enabled, test_mode=EXCLUDED.test_mode,
       config=EXCLUDED.config, methods=EXCLUDED.methods, min_amount=EXCLUDED.min_amount,
       max_amount=EXCLUDED.max_amount, sort_order=EXCLUDED.sort_order, updated_at=now()`,
    company.id,
    gatewayId,
    enabled,
    testMode,
    seal(config),
    JSON.stringify(methods),
    min,
    max,
    input.sort_order !== undefined ? Number(input.sort_order) || 0 : current.sort_order,
    crypto.randomBytes(24).toString('hex')
  );
  if (current.legacy) {
    await db.run(`UPDATE companies SET stripe_secret='', stripe_publishable='', stripe_webhook_secret='' WHERE id=?`, company.id);
  }
  const rows = await db.all('SELECT * FROM company_gateways WHERE company_id=? AND gateway=?', company.id, gatewayId);
  return fromRow(rows[0]);
}

/**
 * Geheimen Schlüssel der Webhook-URL erneuern (z. B. nach Weitergabe/Leck): die alte URL ist sofort ungültig, die neue
 * muss beim Anbieter hinterlegt werden. Liefert den aktualisierten Eintrag oder null (Anbieter nicht eingerichtet).
 */
async function rotateWebhookKey(company, gatewayId) {
  const row = await db.get(
    'UPDATE company_gateways SET webhook_key=?, updated_at=now() WHERE company_id=? AND gateway=? RETURNING *',
    crypto.randomBytes(24).toString('hex'),
    company.id,
    gatewayId
  );
  return row ? fromRow(row) : null;
}

/** Webhook-Empfänger: Anbieter-Datensatz über ID + geheimen Schlüssel finden. */
async function findForWebhook(id, key) {
  const row = await db.get('SELECT * FROM company_gateways WHERE id=?', Number(id) || 0);
  if (!row || !key) return null;
  const a = Buffer.from(String(row.webhook_key));
  const b = Buffer.from(String(key));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return fromRow(row);
}

module.exports = { sandboxOnly, load, get, save, view, isReady, findForWebhook, rotateWebhookKey };
