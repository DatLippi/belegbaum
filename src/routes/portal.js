'use strict';

const express = require('express');
const { setCookie, clearCookie } = require('../sessionCookies');
const db = require('../db');
const { SUMS, UNASSIGNED, PAYABLE, WITHOUT_RATE } = require('../invoiceAmounts');
const QRCode = require('qrcode');
const { requirePortalAuth, revokePortalSession, signPortalToken, bumpTokenVersion, sealTotpSecret, consumePortalTotp, COOKIE } = require('../portalAuth');
const totp = require('../totp');
const { publicCompany, customerDocument } = require('../redact');
const { generateInvoicePdf, generateQuotePdf } = require('../pdfService');
const { deriveInvoiceStatus, openAmount, round, log } = require('../utils');
const { discountOffer } = require('../cashDiscount');
const { acceptQuote, getInvoiceForEinvoice } = require('../documents');
const payments = require('../payments');
const onlinePayments = require('../onlinePayments');
const webhooks = require('../webhooks');
const { throttle, portalThrottle, linkThrottle, recordLoginFailure, clearLoginFailure, checkSecondFactor } = require('../security');
const { rateLimit, contentDisposition, limitKeyIp } = require('../http');
const portalLogin = require('../portalLogin');
const { weakPassword, hashPassword, verifyPassword } = require('../auth');
const router = express.Router();

const PORTAL_COOKIE_AGE = 7 * 24 * 60 * 60 * 1000;

/** Uniform message for an unknown email, inactive access and a wrong password (no account enumeration). */
const LOGIN_FAILED = 'Email or password is incorrect.';
/** Uniform message for wrong, expired, used or invalidated one-time links. */
const LINK_INVALID = 'The link is invalid or has expired.';
const MAGIC_LINK_SENT = 'If this email address has portal access, we have sent you a sign-in link.';
const MIN_PASSWORD = 8;

// Comparison hash, so that unknown emails take just as long as a wrong password.
let dummyHash = null;
const timingDummy = async () => (dummyHash = dummyHash || (await hashPassword('belegbaum-portal-dummy')));

// Sign-in links: limit per IP and per (normalised) email in addition to the global portal limit.
const MAGIC_WINDOW = 15 * 60 * 1000;
const magicLimitIp = rateLimit({ windowMs: MAGIC_WINDOW, max: Number(process.env.BELEGBAUM_MAGIC_LINK_IP_MAX || 10), prefix: 'portal-magic-ip' });
const magicLimitEmail = rateLimit({
  windowMs: MAGIC_WINDOW,
  max: Number(process.env.BELEGBAUM_MAGIC_LINK_EMAIL_MAX || 3),
  prefix: 'portal-magic-mail',
  // Per address AND sender: third parties should not be able to block the client's link request with a 429
  // (the waiting time per client in portalLogin protects against floods of mail)
  keyFn: (req) => `${portalLogin.normalizeEmail(req.body && req.body.email)}|${limitKeyIp(req)}`,
});

/** Start a portal session (cookie as with the password login). */
async function startSession(res, client) {
  await db.run('UPDATE clients SET portal_last_login=now() WHERE id=?', client.id);
  setCookie(res, COOKIE, signPortalToken(client), PORTAL_COOKIE_AGE);
  return { client: { id: client.id, name: client.name, email: client.email } };
}

/**
 * Second factor with 2FA enabled (login, sign-in link, invitation). Without `code` the
 * endpoint answers with `{ totp_required: true }` (without a cookie); a wrong or already used code
 * counts as a failed attempt.
 * @returns {Promise<boolean>} true if the sign-in may continue (otherwise the response has been sent).
 */
async function secondFactorOk(req, res, client, code) {
  if (!client.portal_totp_enabled) return true;
  if (!code) {
    res.json({ totp_required: true });
    return false;
  }
  const ok = await checkSecondFactor(res, `client:${client.id}`, () => consumePortalTotp(client, code));
  if (ok === null) return false;
  if (!ok) {
    recordLoginFailure(req);
    res.status(401).json({ error: 'Invalid two-factor code.', totp_required: true });
    return false;
  }
  return true;
}

/** Company fields for the portal branding (logo, brand colour, greeting) – only public fields. */
const brandingOf = (company) => ({ ...publicCompany(company), portal_welcome: company.portal_welcome || '' });

/**
 * Limit failed attempts per client in account actions of signed-in clients (switch 2FA off, change password) –
 * the same lock as for the login. Returns the key or null (429 response sent).
 */
function accountThrottle(req, res) {
  const key = `portal-account:${req.portalClient.id}`;
  if (throttle.isLocked(key)) {
    res.setHeader('Retry-After', String(throttle.retryAfter(key)));
    res.status(429).json({ error: 'Too many failed attempts. Please try again later.' });
    return null;
  }
  return key;
}

/** After a change of the token version, continue the own session with a new cookie. */
function renewSession(res, client) {
  setCookie(res, COOKIE, signPortalToken(client), PORTAL_COOKIE_AGE);
}

/**
 * The same email can be stored as a client at several companies (or several times in one company).
 * All clients with active portal access are checked; if the password matches several, the client
 * selects the company and signs in again with `client_id` (the password is checked again).
 */
router.post('/login', portalThrottle, async (req, res) => {
  const { email, password, client_id: clientId, code } = req.body || {};
  // With a company selected (client_id) check only this one candidate; otherwise at most 10 (one bcrypt comparison
  // each)
  const candidates = await db.all(
    `SELECT c.*, co.name AS company_name FROM clients c JOIN companies co ON co.id = c.company_id
     WHERE lower(c.email)=lower(?) AND c.portal_enabled AND c.portal_password_hash IS NOT NULL ${clientId ? 'AND c.id=?' : ''}
     ORDER BY co.name, c.id LIMIT 10`,
    ...[String(email || '').trim(), ...(clientId ? [Number(clientId) || 0] : [])]
  );
  if (!candidates.length) {
    await verifyPassword(String(password || ''), await timingDummy());
    recordLoginFailure(req);
    return res.status(401).json({ error: LOGIN_FAILED });
  }
  const matches = [];
  for (const c of candidates) {
    if (await verifyPassword(String(password || ''), c.portal_password_hash)) matches.push(c);
  }
  const client = clientId ? matches.find((c) => c.id === Number(clientId)) : matches.length === 1 ? matches[0] : null;
  if (!matches.length || (clientId && !client)) {
    recordLoginFailure(req);
    return res.status(401).json({ error: LOGIN_FAILED });
  }
  if (!client) {
    // Selecting a company is not a sign-in yet: failed attempts (also of the second factor) stay counted
    return res.json({ choose: matches.map((c) => ({ client_id: c.id, client_name: c.name, company_name: c.company_name })) });
  }
  if (!(await secondFactorOk(req, res, client, code))) return;
  clearLoginFailure(req);
  res.json(await startSession(res, client));
});

/**
 * Request a sign-in link by email. Always answers the same (also for an unknown email or
 * inactive access); lookup and sending run only after the response.
 */
router.post('/magic-link/request', magicLimitIp, magicLimitEmail, (req, res) => {
  portalLogin.requestMagicLink((req.body || {}).email);
  res.json({ ok: true, message: MAGIC_LINK_SENT });
});

/** Check a one-time link without redeeming it (display of company and recipient before the sign-in). */
router.post('/link-info', async (req, res) => {
  const { token, purpose } = req.body || {};
  const found = await portalLogin.findToken(token, purpose === 'invite' ? 'invite' : 'magic');
  if (!found) return res.status(400).json({ error: LINK_INVALID });
  const company = await db.get('SELECT * FROM companies WHERE id=?', found.client.company_id);
  const brand = brandingOf(company);
  res.json({
    data: {
      purpose: found.purpose,
      client: { name: found.client.name, email: found.client.email },
      company: { name: brand.name, locale: brand.locale, logo: brand.logo, brand_color: brand.brand_color, portal_welcome: brand.portal_welcome },
      totp_required: !!found.client.portal_totp_enabled,
    },
  });
});

/**
 * Redeem a sign-in link – only via POST: the frontend route `#/portal/magic/<token>` shows a button first,
 * so that link scanners in mail programs do not use up the one-time link.
 */
router.post('/magic-link/consume', linkThrottle, async (req, res) => {
  const { token, code } = req.body || {};
  const found = await portalLogin.findToken(token, 'magic');
  if (!found) return res.status(400).json({ error: LINK_INVALID });
  if (!(await secondFactorOk(req, res, found.client, code))) return;
  if (!(await portalLogin.consumeToken(found.tokenId))) return res.status(400).json({ error: LINK_INVALID });
  clearLoginFailure(req);
  res.json(await startSession(res, found.client));
});

/** Accept an invitation: set a password, use up the token and sign in. */
router.post('/invite/accept', linkThrottle, async (req, res) => {
  const { token, password, code } = req.body || {};
  if (String(password || '').length < MIN_PASSWORD) {
    return res.status(400).json({ error: `The password must have at least ${MIN_PASSWORD} characters.` });
  }
  const found = await portalLogin.findToken(token, 'invite');
  if (!found) return res.status(400).json({ error: LINK_INVALID });
  const weak = weakPassword(password, { email: found.client.email });
  if (weak) return res.status(400).json({ error: weak });
  if (!(await secondFactorOk(req, res, found.client, code))) return;
  if (!(await portalLogin.consumeToken(found.tokenId))) return res.status(400).json({ error: LINK_INVALID });
  clearLoginFailure(req);
  // A new password ends all previous sessions (token version)
  const client = await db.get(
    'UPDATE clients SET portal_password_hash=?, portal_token_version=portal_token_version+1 WHERE id=? RETURNING *',
    await hashPassword(String(password)),
    found.client.id
  );
  await portalLogin.revokeTokens(client.id);
  await log(client.company_id, null, 'client', client.id, 'portal_invite_accepted', `Portal-Einladung angenommen von ${client.name}`);
  res.json(await startSession(res, client));
});

router.post('/logout', async (req, res) => {
  await revokePortalSession(req);
  clearCookie(res, COOKIE);
  res.json({ ok: true });
});

router.get('/me', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  const company = req.portalCompany;
  res.json({
    client: {
      id: c.id, name: c.name, email: c.email, contact_name: c.contact_name, phone: c.phone, address1: c.address1, postal_code: c.postal_code,
      city: c.city, country: c.country, vat_number: c.vat_number,
      totp_enabled: !!c.portal_totp_enabled, password_set: !!c.portal_password_hash,
    },
    company: brandingOf(company),
  });
});

/** End all portal sessions of this client (including the current one). */
router.post('/logout-all', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  await bumpTokenVersion(c.id);
  await log(c.company_id, null, 'client', c.id, 'portal_logout_all', `Kundenportal: alle Sitzungen von ${c.name} beendet`);
  clearCookie(res, COOKIE);
  res.json({ ok: true });
});

/** Change the password or set it for the first time (access only by invitation/sign-in link). Ends other sessions. */
router.post('/password', requirePortalAuth, async (req, res) => {
  const key = accountThrottle(req, res);
  if (!key) return;
  const c = req.portalClient;
  const { current, new: next } = req.body || {};
  if (String(next || '').length < MIN_PASSWORD) {
    return res.status(400).json({ error: `The password must have at least ${MIN_PASSWORD} characters.` });
  }
  const weak = weakPassword(next, { email: c.email });
  if (weak) return res.status(400).json({ error: weak });
  if (c.portal_password_hash && !(await verifyPassword(String(current || ''), c.portal_password_hash))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'The current password is incorrect.' });
  }
  // With active 2FA also a code: otherwise a captured session (sign-in link, without a password) makes itself permanent
  // with a new password and thereby switches the 2FA off
  if (c.portal_totp_enabled && !(await consumePortalTotp(c, (req.body || {}).code))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Please enter the current two-factor code.' });
  }
  throttle.reset(key);
  const updated = await db.get(
    'UPDATE clients SET portal_password_hash=?, portal_token_version=portal_token_version+1 WHERE id=? RETURNING *',
    await hashPassword(String(next)),
    c.id
  );
  await portalLogin.revokeTokens(c.id);
  await log(c.company_id, null, 'client', c.id, 'portal_password', `Kundenportal: Passwort von ${c.name} geändert`);
  renewSession(res, updated);
  res.json({ ok: true });
});

/** Set up 2FA: new secret (stored encrypted, not active yet) + QR code. */
router.post('/2fa/setup', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  if (c.portal_totp_enabled) return res.status(400).json({ error: 'Two-factor sign-in is already active.' });
  const secret = totp.generateSecret();
  const url = totp.otpauthUrl(secret, c.email || c.name, req.portalCompany.name || 'Belegbaum');
  // new secret → forget the time steps used up with the old secret
  await db.run('UPDATE clients SET portal_totp_secret=?, portal_totp_last_step=NULL WHERE id=?', sealTotpSecret(secret), c.id);
  res.json({ data: { secret, otpauth_url: url, qr: await QRCode.toDataURL(url) } });
});

/** Enable 2FA (a code from the app confirms the secret). Ends other sessions. */
router.post('/2fa/enable', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  if (c.portal_totp_enabled) return res.status(400).json({ error: 'Two-factor sign-in is already active.' });
  if (!c.portal_totp_secret) return res.status(400).json({ error: 'Please start the setup first.' });
  const key = accountThrottle(req, res);
  if (!key) return;
  // If a password is set, confirm it (a hijacked session should not lock the client out)
  if (c.portal_password_hash && !(await verifyPassword(String((req.body || {}).password || ''), c.portal_password_hash))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Please enter your password to confirm.' });
  }
  if (!(await consumePortalTotp(c, (req.body || {}).code))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'The code is invalid.' });
  }
  throttle.reset(key);
  const updated = await db.get(
    'UPDATE clients SET portal_totp_enabled=true, portal_token_version=portal_token_version+1 WHERE id=? RETURNING *',
    c.id
  );
  await log(c.company_id, null, 'client', c.id, 'portal_2fa_enabled', `Kundenportal: Zwei-Faktor-Anmeldung für ${c.name} aktiviert`);
  renewSession(res, updated);
  res.json({ ok: true });
});

/** Switch 2FA off – with a current code or the password. Ends other sessions. */
router.post('/2fa/disable', requirePortalAuth, async (req, res) => {
  const key = accountThrottle(req, res);
  if (!key) return;
  const c = req.portalClient;
  if (!c.portal_totp_enabled) return res.status(400).json({ error: 'Two-factor sign-in is not active.' });
  const { code, password } = req.body || {};
  const ok =
    (code && (await consumePortalTotp(c, code))) ||
    (password && c.portal_password_hash && (await verifyPassword(String(password), c.portal_password_hash)));
  if (!ok) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Code or password is invalid.' });
  }
  throttle.reset(key);
  const updated = await db.get(
    'UPDATE clients SET portal_totp_enabled=false, portal_totp_secret=NULL, portal_token_version=portal_token_version+1 WHERE id=? RETURNING *',
    c.id
  );
  await log(c.company_id, null, 'client', c.id, 'portal_2fa_disabled', `Kundenportal: Zwei-Faktor-Anmeldung für ${c.name} deaktiviert`);
  renewSession(res, updated);
  res.json({ ok: true });
});

router.get('/summary', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  const cur = req.portalCompany.currency;
  const sums = await db.get(
    `SELECT ${SUMS} FROM invoices i WHERE i.client_id=? AND i.status NOT IN ('draft','cancelled')`,
    c.id
  );
  const unassigned = await db.get(UNASSIGNED, c.id, c.company_id);
  const counts = await db.get(
    `SELECT COUNT(*) AS invoices FROM invoices WHERE client_id=? AND status NOT IN ('draft','cancelled')`,
    c.id
  );
  res.json({ data: { open: round(sums.balance), total: round(sums.total), paid: round(Number(sums.paid) + Number(unassigned.paid)), invoice_count: counts.invoices, currency: cur, without_rate: await db.all(WITHOUT_RATE, c.id, c.company_id) } });
});

router.get('/invoices', requirePortalAuth, async (req, res) => {
  const rows = await db.all(
    `SELECT id, number, invoice_date, service_from, service_to, due_date, status, total, amount_paid, cash_discount_taken, balance, currency, invoice_type, is_legacy, ${PAYABLE} AS payable
     FROM invoices i WHERE client_id=? AND status NOT IN ('draft','cancelled') ORDER BY invoice_date DESC, id DESC`,
    req.portalClient.id
  );
  const pending = await onlinePayments.pendingByInvoice(req.portalCompany.id, rows.map((r) => r.id));
  for (const r of rows) {
    r.effective_status = deriveInvoiceStatus(r);
    // Nothing left to pay (credit note, or an invoice covered by one): not overdue
    if (r.effective_status === 'overdue' && r.payable <= 0) r.effective_status = 'sent';
    r.payment_pending = pending.has(r.id);
  }
  res.json({ data: rows });
});

async function ownInvoice(req, id) {
  // The list does not show drafts and cancellations – nor are they available by ID (not for paying either)
  const inv = await db.get(`SELECT i.*, ${PAYABLE} AS payable FROM invoices i WHERE id=? AND client_id=? AND status NOT IN ('draft','cancelled')`, id, req.portalClient.id);
  if (!inv) return null;
  inv.items = await db.all('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort_order', inv.id);
  inv.balance = openAmount(inv);
  inv.cash_discount = discountOffer(inv);
  inv.effective_status = deriveInvoiceStatus(inv);
  return inv;
}

router.get('/invoices/:id', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  inv.payments = await db.all('SELECT number, payment_date, amount, cash_discount, method FROM payments WHERE invoice_id=? AND company_id=? ORDER BY payment_date, id', inv.id, inv.company_id);
  inv.payment_pending = (await onlinePayments.pendingByInvoice(inv.company_id, [inv.id])).has(inv.id);
  res.json({ data: customerDocument(inv) });
});

router.get('/invoices/:id/pdf', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  // Load completely (deposits, original invoice) – with ZUGFeRD switched on the e-invoice is embedded
  const full = await getInvoiceForEinvoice(inv.company_id, inv.id);
  const buffer = await generateInvoicePdf(full, req.portalCompany, { einvoice: true });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `${inv.number}.pdf`));
  res.send(buffer);
});

/**
 * Pay. Without `method`: available payment methods (+ transfer details). With `method`:
 * `bank_transfer` → transfer details, otherwise a redirect to the provider (`redirect_url`).
 */
router.post('/invoices/:id/pay', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  if (inv.balance <= 0) return res.status(400).json({ error: 'This invoice has already been paid.' });
  // Pro forma invoices and credit notes are not payable
  if ((inv.invoice_type || 'invoice') !== 'invoice') return res.status(400).json({ error: 'This invoice cannot be paid online.' });
  if (inv.payable <= 0) return res.status(400).json({ error: 'A credit note already covers this invoice.' });
  // The client pays what is left after credit notes
  inv.balance = inv.payable;
  const company = req.portalCompany;
  const methods = await onlinePayments.availableMethods(company, inv);
  const bank = methods.some((m) => m.method === 'bank_transfer') ? payments.bankInstructions(company, inv) : null;
  const method = (req.body || {}).method;
  if (!method) {
    const pending = (await onlinePayments.pendingByInvoice(company.id, [inv.id])).has(inv.id);
    return res.json({ data: { methods, gateways: methods, pending, bank_transfer: bank } });
  }
  if (method === 'bank_transfer') {
    if (!bank) return res.status(400).json({ error: 'This payment method is not available.' });
    return res.json({ data: bank });
  }
  const checkout = await onlinePayments.startCheckout({ company, client: req.portalClient, invoice: inv, method, base: onlinePayments.baseUrl(req) });
  res.json({ data: { provider: methods.find((m) => m.method === method).gateway, method, ...checkout } });
});

/** Compatibility: return from Stripe sessions that were started before payment attempts existed. */
router.post('/invoices/:id/confirm', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  const r = await onlinePayments.confirmLegacyStripe(req.portalCompany, inv, (req.body || {}).session_id);
  if (r.status !== 'succeeded' && r.status !== 'pending') return res.status(400).json({ error: 'Payment not yet completed.' });
  res.json({ ok: true, status: r.status });
});

router.get('/quotes', requirePortalAuth, async (req, res) => {
  const rows = await db.all(
    `SELECT id, number, quote_date, valid_until, status, total, currency FROM quotes
     WHERE client_id=? AND status NOT IN ('converted','draft') ORDER BY quote_date DESC, id DESC`,
    req.portalClient.id
  );
  res.json({ data: rows });
});

router.get('/quotes/:id', requirePortalAuth, async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE id=? AND client_id=? AND status <> 'draft'", req.params.id, req.portalClient.id);
  if (!q) return res.status(404).json({ error: 'Quote not found' });
  q.items = await db.all('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort_order', q.id);
  q.signature = await db.get(
    `SELECT signer_name, created_at FROM signatures WHERE entity='quote' AND entity_id=? ORDER BY id DESC LIMIT 1`,
    q.id
  );
  res.json({ data: customerDocument(q) });
});

router.get('/quotes/:id/pdf', requirePortalAuth, async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE id=? AND client_id=? AND status <> 'draft'", req.params.id, req.portalClient.id);
  if (!q) return res.status(404).json({ error: 'Quote not found' });
  q.items = await db.all('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort_order', q.id);
  q.client = req.portalClient;
  const buffer = await generateQuotePdf(q, req.portalCompany);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `${q.number}.pdf`));
  res.send(buffer);
});

/** Accept a quote with an e-signature. */
router.post('/quotes/:id/accept', requirePortalAuth, async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE id=? AND client_id=? AND status <> 'draft'", req.params.id, req.portalClient.id);
  if (!q) return res.status(404).json({ error: 'Quote not found' });
  const b = req.body || {};
  if (!b.signer_name || !b.signature_data) return res.status(400).json({ error: 'Name and signature are required.' });
  // Only open quotes that have not expired, exactly once; with log entry and archive snapshot
  await acceptQuote(q, {
    signerName: b.signer_name,
    signerEmail: req.portalClient.email || '',
    signatureData: b.signature_data,
    ip: req.ip || '',
    action: 'signed',
    message: `Angebot ${q.number} elektronisch angenommen von ${b.signer_name}`,
  });
  webhooks.dispatch(q.company_id, 'quote.approved', { quote_id: q.id, number: q.number }).catch(() => {});
  res.json({ ok: true });
});

router.put('/profile', requirePortalAuth, async (req, res) => {
  const b = req.body || {};
  const cols = ['contact_name', 'phone', 'address1', 'address2', 'postal_code', 'city', 'country'].filter((k) => b[k] !== undefined);
  // Only short texts (they end up in documents/PDFs of the company)
  if (cols.some((c) => b[c] !== null && (typeof b[c] !== 'string' || b[c].length > 200))) {
    return res.status(400).json({ error: 'Invalid input' });
  }
  if (cols.length) {
    await db.run(`UPDATE clients SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => b[c]), req.portalClient.id);
    await log(req.portalClient.company_id, null, 'client', req.portalClient.id, 'portal_profile', `Kundenportal: Kontaktdaten geändert (${cols.join(', ')})`);
  }
  res.json({ ok: true });
});

router.get('/payments', requirePortalAuth, async (req, res) => {
  const rows = await db.all(
    `SELECT p.number, p.payment_date, p.amount, p.cash_discount, p.method, i.number AS invoice_number
     FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id WHERE p.client_id=? ORDER BY p.payment_date DESC, p.id DESC`,
    req.portalClient.id
  );
  res.json({ data: rows });
});

module.exports = router;
