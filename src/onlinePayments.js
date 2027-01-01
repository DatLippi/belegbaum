'use strict';

/**
 * Online payment in the customer portal.
 *
 * Flow: `startCheckout` creates a payment attempt (`payment_attempts`) and redirects to the provider.
 * The return (`handleReturn`) and webhooks (`handleWebhook`) ask the provider and call `settle` – there
 * the booking happens exactly once under a row lock, no matter how often and in which order return and
 * webhook arrive. Pending SEPA direct debits stay with the attempt; `payments` contains only money that
 * has actually arrived.
 */
const crypto = require('crypto');
const db = require('./db');
const gateways = require('./integrations');
const gatewayConfig = require('./gatewayConfig');
const { METHOD_LABEL } = require('./payments');
const { recalcInvoicePayment, getInvoice } = require('./documents');
const { nextNumber, round, openAmount, log, assertPeriodOpen, businessToday } = require('./utils');
const archive = require('./archive');
const webhooks = require('./webhooks');
const push = require('./push');

const { httpError } = require('./errorHandler');
const { translateError } = require('./errorMessages');
const RESULT_STATES = ['succeeded', 'pending', 'failed', 'cancelled'];

/** The configured public address or ''; in production a missing or unusable one is an error. */
function configuredBaseUrl() {
  const configured = String(process.env.BELEGBAUM_PUBLIC_URL || '').replace(/\/+$/, '');
  if (process.env.NODE_ENV === 'production') {
    if (!configured) throw httpError(503, 'BELEGBAUM_PUBLIC_URL is required for online payments in production.');
    let url;
    try {
      url = new URL(configured);
    } catch (_) {
      throw httpError(503, 'BELEGBAUM_PUBLIC_URL must be a valid HTTPS URL.');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw httpError(503, 'BELEGBAUM_PUBLIC_URL must be a valid HTTPS URL without credentials.');
    }
  }
  return configured;
}

/** Public base URL for return and webhook addresses (set a fixed one in production). */
function baseUrl(req) {
  const configured = configuredBaseUrl();
  if (configured) return configured;
  // Without BELEGBAUM_PUBLIC_URL (only outside production): use the Host header only for local addresses –
  // otherwise a forged host could direct return/sign-in links to a foreign domain (for the same reason never use
  // Origin).
  const host = String(req.get('host') || '');
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i.test(host)) return `${req.protocol}://${host}`;
  return `http://localhost:${Number(process.env.PORT) || 3000}`;
}

const invoiceCurrency = (company, invoice) => String(invoice.currency || company.currency || 'EUR').toUpperCase();

/** Payment methods for this invoice: [{ method, gateway, label }] – per method the first provider wins. */
async function availableMethods(company, invoice) {
  const balance = round(invoice.balance != null ? invoice.balance : openAmount(invoice));
  const currency = invoiceCurrency(company, invoice);
  const out = [];
  for (const entry of await gatewayConfig.load(company)) {
    if (!gatewayConfig.isReady(entry)) continue;
    if (entry.min_amount != null && balance < Number(entry.min_amount)) continue;
    if (entry.max_amount != null && balance > Number(entry.max_amount)) continue;
    const driver = gateways.get(entry.gateway);
    for (const method of entry.methods) {
      if (!driver.methods.includes(method) || out.some((o) => o.method === method)) continue;
      const currencies = driver.currencies && driver.currencies[method];
      if (currencies && !currencies.includes(currency)) continue;
      out.push({ method, gateway: entry.gateway, label: METHOD_LABEL[method] || method });
    }
  }
  return out;
}

/** Pending attempts (e.g. SEPA being collected) per invoice. */
async function pendingByInvoice(companyId, invoiceIds) {
  const ids = invoiceIds.map(Number).filter(Boolean);
  if (!ids.length) return new Map();
  const rows = await db.all(
    `SELECT id, invoice_id, gateway, method, amount, currency, created_at FROM payment_attempts
     WHERE company_id=? AND status='pending' AND invoice_id = ANY(?::int[]) ORDER BY id`,
    companyId,
    ids
  );
  return new Map(rows.map((r) => [r.invoice_id, r]));
}

/** Start a payment attempt → { redirect_url, attempt }. */
async function startCheckout({ company, client, invoice, method, base }) {
  const choice = (await availableMethods(company, invoice)).find((m) => m.method === method);
  if (!choice || choice.gateway === 'bank_transfer') throw httpError(400, 'This payment method is not available.');
  if ((await pendingByInvoice(company.id, [invoice.id])).size) {
    throw httpError(409, 'A payment for this invoice is already being processed.');
  }
  const entry = await gatewayConfig.get(company, choice.gateway);
  const driver = gateways.get(choice.gateway);
  const token = crypto.randomBytes(24).toString('hex');
  const attempt = { token, amount: round(invoice.balance), currency: invoiceCurrency(company, invoice) };
  const info = await db.run(
    `INSERT INTO payment_attempts (company_id, client_id, invoice_id, gateway, method, token, amount, currency)
     VALUES (?,?,?,?,?,?,?,?)`,
    company.id,
    invoice.client_id,
    invoice.id,
    choice.gateway,
    method,
    token,
    attempt.amount,
    attempt.currency
  );
  attempt.id = info.lastInsertRowid;
  try {
    const r = await driver.createCheckout({
      cfg: entry.config,
      testMode: entry.test_mode,
      company,
      client,
      invoice,
      attempt,
      method,
      returnUrl: `${base}/api/pay/return/${token}`,
      cancelUrl: `${base}/api/pay/cancel/${token}`,
    });
    await db.run('UPDATE payment_attempts SET provider_ref=?, updated_at=now() WHERE id=?', r.providerRef, attempt.id);
    return { redirect_url: r.redirectUrl, attempt: token };
  } catch (e) {
    await db.run(`UPDATE payment_attempts SET status='failed', failure_reason=?, updated_at=now() WHERE id=?`, String(e.message).slice(0, 500), attempt.id);
    throw e.status ? e : httpError(502, e.message);
  }
}

/**
 * Take over the provider's result. Under `FOR UPDATE` on the attempt: success books exactly one payment
 * (number range, invoice state), `pending`/`failed`/`cancelled` only change the status.
 * A success is final; only a success message reopens failed/cancelled attempts.
 */
async function settle(attemptId, result) {
  if (!result || !RESULT_STATES.includes(result.status)) return { changed: false };
  const outcome = await db.tx(async (t) => {
    const a = await t.get('SELECT * FROM payment_attempts WHERE id=? FOR UPDATE', attemptId);
    if (!a || a.status === 'succeeded' || a.status === result.status) return { attempt: a, changed: false };
    if (['failed', 'cancelled'].includes(a.status) && result.status !== 'succeeded') return { attempt: a, changed: false };
    const company = await t.get('SELECT * FROM companies WHERE id=?', a.company_id);
    const invoice = a.invoice_id ? await t.get('SELECT * FROM invoices WHERE id=? AND company_id=?', a.invoice_id, a.company_id) : null;

    if (result.status !== 'succeeded') {
      await t.run('UPDATE payment_attempts SET status=?, failure_reason=?, updated_at=now() WHERE id=?', result.status, String(result.reason || '').slice(0, 500), a.id);
      return { attempt: { ...a, status: result.status }, changed: true, company, invoice };
    }

    // If the provider reports a currency other than at the start of the attempt, do not book it as a payment in the
    // document currency (amounts would be wrong) – the attempt stays open for review and ends up in error monitoring
    if (result.currency && a.currency && String(result.currency).toUpperCase() !== String(a.currency).toUpperCase()) {
      await t.run(
        `UPDATE payment_attempts SET status='failed', failure_reason=?, updated_at=now() WHERE id=?`,
        `Currency ${result.currency} instead of ${a.currency} – please check with the payment provider`,
        a.id
      );
      require('./monitoring').captureError(new Error(`Payment attempt ${a.id}: currency ${result.currency} instead of ${a.currency}`), { source: 'payments' });
      return { attempt: { ...a, status: 'failed' }, changed: true, company, invoice };
    }
    const paymentDate = businessToday();
    assertPeriodOpen(company, paymentDate);
    const amount = round(result.amount != null && !Number.isNaN(Number(result.amount)) ? result.amount : a.amount);
    // Without a provider reference a neutral attempt number – never the token (it opens the return URL)
    const reference = String(result.reference || a.provider_ref || `vorgang-${a.id}`);
    const existing = await t.get('SELECT id, number FROM payments WHERE company_id=? AND gateway=? AND transaction_reference=?', a.company_id, a.gateway, reference);
    let payment = existing;
    if (!payment) {
      const clientId = a.client_id || (invoice && invoice.client_id);
      if (!clientId) throw new Error(`Payment attempt ${a.id}: client no longer exists`);
      const number = await nextNumber(company, 'payment', t);
      const label = `${gateways.get(a.gateway).label} – ${METHOD_LABEL[a.method] || a.method}`;
      const info = await t.run(
        `INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method, transaction_reference, notes, gateway)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        a.company_id,
        clientId,
        invoice ? invoice.id : null,
        number,
        paymentDate,
        amount,
        a.method,
        reference,
        `Online-Zahlung (${label})`,
        a.gateway
      );
      payment = { id: info.lastInsertRowid, number };
    }
    if (invoice) await recalcInvoicePayment(invoice.id, t);
    await t.run(`UPDATE payment_attempts SET status='succeeded', payment_id=?, failure_reason='', updated_at=now() WHERE id=?`, payment.id, a.id);
    return { attempt: { ...a, status: 'succeeded' }, changed: true, company, invoice, payment, amount, created: !existing };
  });
  if (outcome.changed) await afterSettle(outcome, result);
  return outcome;
}

/** Log (hash chain), GoBD archive and webhooks after a status change. */
async function afterSettle({ attempt, company, invoice, payment, amount, created }, result) {
  const entity = invoice ? 'invoice' : 'payment';
  const entityId = invoice ? invoice.id : payment ? payment.id : null;
  const what = `${METHOD_LABEL[attempt.method] || attempt.method} über ${gateways.get(attempt.gateway).label}`;
  const docRef = invoice ? `Rechnung ${invoice.number}` : `Zahlungsvorgang ${attempt.id}`;
  if (attempt.status === 'succeeded') {
    if (!created) return;
    await log(company.id, null, entity, entityId, 'paid_online', `Online-Zahlung ${payment.number} über ${amount} ${attempt.currency} für ${docRef} (${what})`);
    if (invoice) {
      const updated = await getInvoice(company.id, invoice.id);
      await archive.archiveDocument(company, 'invoice', updated, null).catch((e) => console.error('GoBD archiving:', e.message));
      webhooks.dispatch(company.id, 'invoice.paid', { invoice_id: invoice.id, number: invoice.number, amount, method: attempt.method }).catch(() => {});
    }
    push.notifyAsync(company.id, 'payment_received', invoice ? { entity: 'invoice', id: invoice.id } : undefined);
  } else if (attempt.status === 'pending') {
    await log(company.id, null, entity, entityId, 'payment_pending', `Zahlung für ${docRef} in Bearbeitung (${what}, ${attempt.amount} ${attempt.currency})`);
  } else if (attempt.status === 'failed') {
    await log(company.id, null, entity, entityId, 'payment_failed', `Online-Zahlung für ${docRef} fehlgeschlagen (${what})${result.reason ? ': ' + translateError(result.reason, 'de') : ''}`);
  }
}

async function attemptByToken(token) {
  return db.get('SELECT * FROM payment_attempts WHERE token=?', String(token || ''));
}

/** Return from the provider: query the status at the provider (never trust the URL) and take it over. */
async function handleReturn(token) {
  const a = await attemptByToken(token);
  if (!a) throw httpError(404, 'Payment transaction not found');
  if (['open', 'pending'].includes(a.status) && a.provider_ref) {
    const company = await db.get('SELECT * FROM companies WHERE id=?', a.company_id);
    const entry = await gatewayConfig.get(company, a.gateway);
    const result = await gateways.get(a.gateway).confirmReturn({ cfg: entry.config, testMode: entry.test_mode, attempt: a });
    await settle(a.id, result);
  }
  const now = await db.get('SELECT status, invoice_id FROM payment_attempts WHERE id=?', a.id);
  return { status: now.status, invoice_id: now.invoice_id };
}

/** Cancellation at the provider: the open attempt is ended. */
async function handleCancel(token) {
  const a = await attemptByToken(token);
  if (!a) throw httpError(404, 'Payment transaction not found');
  if (a.status === 'open') await db.run(`UPDATE payment_attempts SET status='cancelled', updated_at=now() WHERE id=? AND status='open'`, a.id);
  return { status: a.status === 'open' ? 'cancelled' : a.status, invoice_id: a.invoice_id };
}

/** Webhook of a provider: the driver checks the signature, then `settle` per event. */
async function handleWebhook(gatewayRowId, key, { headers, rawBody }) {
  const entry = await gatewayConfig.findForWebhook(gatewayRowId, key);
  const driver = entry && gateways.allowed(entry.gateway) && gateways.get(entry.gateway);
  if (!entry || !driver || !driver.parseWebhook) throw httpError(404, 'Unknown webhook');
  if (entry.config_error) throw httpError(503, entry.config_error);
  const results = await driver.parseWebhook({ cfg: entry.config, testMode: entry.test_mode, headers, rawBody });
  let handled = 0;
  for (const r of results) {
    let a = r.providerRef
      ? await db.get('SELECT * FROM payment_attempts WHERE company_id=? AND gateway=? AND provider_ref=?', entry.company_id, entry.gateway, r.providerRef)
      : null;
    if (!a && r.attemptToken) {
      a = await db.get('SELECT * FROM payment_attempts WHERE company_id=? AND gateway=? AND token=?', entry.company_id, entry.gateway, r.attemptToken);
    }
    if (!a) continue;
    if ((await settle(a.id, r)).changed) handled += 1;
  }
  return { received: results.length, handled };
}

/**
 * Compatibility for Stripe sessions started before payment attempts were introduced
 * (`#/portal?stripe=success&session_id=…`). The session must belong to this invoice.
 */
async function confirmLegacyStripe(company, invoice, sessionId) {
  const entry = await gatewayConfig.get(company, 'stripe');
  if (!sessionId || !gatewayConfig.isReady(entry)) throw httpError(400, 'No valid payment reference.');
  const booked = await db.get('SELECT id FROM payments WHERE company_id=? AND invoice_id=? AND transaction_reference=?', company.id, invoice.id, sessionId);
  if (booked) return { status: 'succeeded' };
  let a = await db.get('SELECT * FROM payment_attempts WHERE company_id=? AND gateway=? AND provider_ref=?', company.id, 'stripe', sessionId);
  if (a && a.invoice_id !== invoice.id) throw httpError(400, 'Payment reference does not belong to this invoice.');
  const result = await gateways.get('stripe').confirmReturn({ cfg: entry.config, attempt: { provider_ref: sessionId } });
  if (!a) {
    if (result.clientReference !== `invoice-${invoice.id}`) throw httpError(400, 'Payment reference does not belong to this invoice.');
    const info = await db.run(
      `INSERT INTO payment_attempts (company_id, client_id, invoice_id, gateway, method, token, provider_ref, amount, currency)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      company.id,
      invoice.client_id,
      invoice.id,
      'stripe',
      'credit_card',
      crypto.randomBytes(24).toString('hex'),
      sessionId,
      round(invoice.balance),
      invoiceCurrency(company, invoice)
    );
    a = { id: info.lastInsertRowid };
  }
  await settle(a.id, result);
  return { status: (await db.get('SELECT status FROM payment_attempts WHERE id=?', a.id)).status };
}

module.exports = {
  baseUrl,
  configuredBaseUrl,
  availableMethods,
  pendingByInvoice,
  startCheckout,
  settle,
  handleReturn,
  handleCancel,
  handleWebhook,
  confirmLegacyStripe,
};
