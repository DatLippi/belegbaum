'use strict';

const express = require('express');
const { setCookie, clearCookie } = require('../sessionCookies');
const db = require('../db');
const QRCode = require('qrcode');
const { requirePortalAuth, revokePortalSession, signPortalToken, bumpTokenVersion, sealTotpSecret, consumePortalTotp, COOKIE } = require('../portalAuth');
const totp = require('../totp');
const { publicCompany, customerDocument } = require('../redact');
const { generateInvoicePdf, generateQuotePdf } = require('../pdfService');
const { deriveInvoiceStatus, round, log } = require('../utils');
const { acceptQuote, getInvoiceForEinvoice } = require('../documents');
const payments = require('../payments');
const onlinePayments = require('../onlinePayments');
const webhooks = require('../webhooks');
const { throttle, loginThrottle, recordLoginFailure, clearLoginFailure } = require('../security');
const { rateLimit, contentDisposition, limitKeyIp } = require('../http');
const portalLogin = require('../portalLogin');
const { weakPassword, hashPassword, verifyPassword } = require('../auth');
const router = express.Router();

const PORTAL_COOKIE_AGE = 7 * 24 * 60 * 60 * 1000;

/** Einheitliche Meldung für unbekannte E-Mail, inaktiven Zugang und falsches Passwort (keine Konto-Enumeration). */
const LOGIN_FAILED = 'E-Mail oder Passwort ist falsch.';
/** Einheitliche Meldung für falsche, abgelaufene, verbrauchte oder entwertete Einmal-Links. */
const LINK_INVALID = 'Der Link ist ungültig oder abgelaufen.';
const MAGIC_LINK_SENT = 'Falls für diese E-Mail-Adresse ein Portalzugang besteht, haben wir Ihnen einen Anmeldelink gesendet.';
const MIN_PASSWORD = 8;

// Vergleichs-Hash, damit unbekannte E-Mails genauso lange brauchen wie ein falsches Passwort.
let dummyHash = null;
const timingDummy = async () => (dummyHash = dummyHash || (await hashPassword('belegbaum-portal-dummy')));

// Anmeldelinks: zusätzlich zum globalen Portal-Limit je IP und je (normalisierter) E-Mail begrenzen.
const MAGIC_WINDOW = 15 * 60 * 1000;
const magicLimitIp = rateLimit({ windowMs: MAGIC_WINDOW, max: Number(process.env.BELEGBAUM_MAGIC_LINK_IP_MAX || 10), prefix: 'portal-magic-ip' });
const magicLimitEmail = rateLimit({
  windowMs: MAGIC_WINDOW,
  max: Number(process.env.BELEGBAUM_MAGIC_LINK_EMAIL_MAX || 3),
  prefix: 'portal-magic-mail',
  // Je Adresse UND Absender: Dritte sollen die Link-Anforderung des Kunden nicht per 429 blockieren können
  // (gegen Mail-Fluten schützt die Wartezeit je Kunde in portalLogin)
  keyFn: (req) => `${portalLogin.normalizeEmail(req.body && req.body.email)}|${limitKeyIp(req)}`,
});

/** Portal-Sitzung starten (Cookie wie beim Passwort-Login). */
async function startSession(res, client) {
  await db.run('UPDATE clients SET portal_last_login=now() WHERE id=?', client.id);
  setCookie(res, COOKIE, signPortalToken(client), PORTAL_COOKIE_AGE);
  return { client: { id: client.id, name: client.name, email: client.email } };
}

/**
 * Zweiter Faktor bei aktivierter 2FA (Login, Anmeldelink, Einladung). Ohne `code` antwortet der
 * Endpunkt mit `{ totp_required: true }` (ohne Cookie); ein falscher oder bereits verwendeter Code
 * zählt als Fehlversuch.
 * @returns {Promise<boolean>} true, wenn die Anmeldung fortgesetzt werden darf (sonst ist die Antwort gesendet).
 */
async function secondFactorOk(req, res, client, code) {
  if (!client.portal_totp_enabled) return true;
  if (!code) {
    res.json({ totp_required: true });
    return false;
  }
  if (!(await consumePortalTotp(client, code))) {
    recordLoginFailure(req);
    res.status(401).json({ error: 'Ungültiger Zwei-Faktor-Code.', totp_required: true });
    return false;
  }
  return true;
}

/** Firmenfelder fürs Portal-Branding (Logo, Markenfarbe, Begrüßung) – nur öffentliche Felder. */
const brandingOf = (company) => ({ ...publicCompany(company), portal_welcome: company.portal_welcome || '' });

/**
 * Fehlversuche bei Konto-Aktionen angemeldeter Kunden (2FA ausschalten, Passwort ändern) je Kunde
 * begrenzen – dieselbe Sperre wie beim Login. Liefert den Schlüssel oder null (Antwort 429 gesendet).
 */
function accountThrottle(req, res) {
  const key = `portal-account:${req.portalClient.id}`;
  if (throttle.isLocked(key)) {
    res.setHeader('Retry-After', String(throttle.retryAfter(key)));
    res.status(429).json({ error: 'Zu viele Fehlversuche. Bitte später erneut versuchen.' });
    return null;
  }
  return key;
}

/** Nach Änderung der Token-Version die eigene Sitzung mit neuem Cookie fortführen. */
function renewSession(res, client) {
  setCookie(res, COOKIE, signPortalToken(client), PORTAL_COOKIE_AGE);
}

/**
 * Dieselbe E-Mail kann bei mehreren Firmen (oder mehrfach in einer Firma) als Kunde hinterlegt sein.
 * Geprüft werden alle Kunden mit aktivem Portalzugang; passt das Passwort bei mehreren, wählt der
 * Kunde die Firma aus und meldet sich mit `client_id` erneut an (Passwort wird erneut geprüft).
 */
router.post('/login', loginThrottle, async (req, res) => {
  const { email, password, client_id: clientId, code } = req.body || {};
  // Mit Firmenauswahl (client_id) nur diesen einen Kandidaten prüfen; sonst höchstens 10 (je ein bcrypt-Vergleich)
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
    // Firmenauswahl ist noch keine Anmeldung: Fehlversuche (auch des zweiten Faktors) bleiben gezählt
    return res.json({ choose: matches.map((c) => ({ client_id: c.id, client_name: c.name, company_name: c.company_name })) });
  }
  if (!(await secondFactorOk(req, res, client, code))) return;
  clearLoginFailure(req);
  res.json(await startSession(res, client));
});

/**
 * Anmeldelink per E-Mail anfordern. Antwortet immer gleich (auch bei unbekannter E-Mail oder
 * inaktivem Zugang); Suche und Versand laufen erst nach der Antwort.
 */
router.post('/magic-link/request', magicLimitIp, magicLimitEmail, (req, res) => {
  portalLogin.requestMagicLink((req.body || {}).email);
  res.json({ ok: true, message: MAGIC_LINK_SENT });
});

/** Einmal-Link prüfen, ohne ihn einzulösen (Anzeige von Firma und Empfänger vor der Anmeldung). */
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
 * Anmeldelink einlösen – nur per POST: Die Frontend-Route `#/portal/magic/<token>` zeigt erst einen
 * Button, damit Link-Scanner in Mail-Programmen den Einmal-Link nicht verbrauchen.
 */
router.post('/magic-link/consume', loginThrottle, async (req, res) => {
  const { token, code } = req.body || {};
  const found = await portalLogin.findToken(token, 'magic');
  if (!found) return res.status(400).json({ error: LINK_INVALID });
  if (!(await secondFactorOk(req, res, found.client, code))) return;
  if (!(await portalLogin.consumeToken(found.tokenId))) return res.status(400).json({ error: LINK_INVALID });
  clearLoginFailure(req);
  res.json(await startSession(res, found.client));
});

/** Einladung annehmen: Passwort festlegen, Token verbrauchen und anmelden. */
router.post('/invite/accept', loginThrottle, async (req, res) => {
  const { token, password, code } = req.body || {};
  if (String(password || '').length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Das Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben.` });
  }
  const found = await portalLogin.findToken(token, 'invite');
  if (!found) return res.status(400).json({ error: LINK_INVALID });
  const weak = weakPassword(password, { email: found.client.email });
  if (weak) return res.status(400).json({ error: weak });
  if (!(await secondFactorOk(req, res, found.client, code))) return;
  if (!(await portalLogin.consumeToken(found.tokenId))) return res.status(400).json({ error: LINK_INVALID });
  clearLoginFailure(req);
  // Neues Passwort beendet alle bisherigen Sitzungen (Token-Version)
  const client = await db.get(
    'UPDATE clients SET portal_password_hash=?, portal_token_version=portal_token_version+1 WHERE id=? RETURNING *',
    await hashPassword(String(password)),
    found.client.id
  );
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

/** Alle Portal-Sitzungen dieses Kunden beenden (auch die aktuelle). */
router.post('/logout-all', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  await bumpTokenVersion(c.id);
  await log(c.company_id, null, 'client', c.id, 'portal_logout_all', `Kundenportal: alle Sitzungen von ${c.name} beendet`);
  clearCookie(res, COOKIE);
  res.json({ ok: true });
});

/** Passwort ändern bzw. erstmals festlegen (Zugang nur per Einladung/Anmeldelink). Beendet andere Sitzungen. */
router.post('/password', requirePortalAuth, async (req, res) => {
  const key = accountThrottle(req, res);
  if (!key) return;
  const c = req.portalClient;
  const { current, new: next } = req.body || {};
  if (String(next || '').length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Das Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben.` });
  }
  const weak = weakPassword(next, { email: c.email });
  if (weak) return res.status(400).json({ error: weak });
  if (c.portal_password_hash && !(await verifyPassword(String(current || ''), c.portal_password_hash))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Das aktuelle Passwort ist falsch.' });
  }
  // Mit aktiver 2FA zusätzlich ein Code: sonst macht eine übernommene Sitzung (Anmeldelink, ohne Passwort) sich per
  // neuem Passwort dauerhaft und schaltet damit die 2FA ab
  if (c.portal_totp_enabled && !(await consumePortalTotp(c, (req.body || {}).code))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Bitte den aktuellen Code der Zwei-Faktor-Anmeldung angeben.' });
  }
  throttle.reset(key);
  const updated = await db.get(
    'UPDATE clients SET portal_password_hash=?, portal_token_version=portal_token_version+1 WHERE id=? RETURNING *',
    await hashPassword(String(next)),
    c.id
  );
  await log(c.company_id, null, 'client', c.id, 'portal_password', `Kundenportal: Passwort von ${c.name} geändert`);
  renewSession(res, updated);
  res.json({ ok: true });
});

/** 2FA einrichten: neues Secret (verschlüsselt gespeichert, noch nicht aktiv) + QR-Code. */
router.post('/2fa/setup', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  if (c.portal_totp_enabled) return res.status(400).json({ error: 'Die Zwei-Faktor-Anmeldung ist bereits aktiv.' });
  const secret = totp.generateSecret();
  const url = totp.otpauthUrl(secret, c.email || c.name, req.portalCompany.name || 'Belegbaum');
  // Neues Secret → verbrauchte Zeitschritte des alten Secrets vergessen
  await db.run('UPDATE clients SET portal_totp_secret=?, portal_totp_last_step=NULL WHERE id=?', sealTotpSecret(secret), c.id);
  res.json({ data: { secret, otpauth_url: url, qr: await QRCode.toDataURL(url) } });
});

/** 2FA aktivieren (Code aus der App bestätigt das Secret). Beendet andere Sitzungen. */
router.post('/2fa/enable', requirePortalAuth, async (req, res) => {
  const c = req.portalClient;
  if (c.portal_totp_enabled) return res.status(400).json({ error: 'Die Zwei-Faktor-Anmeldung ist bereits aktiv.' });
  if (!c.portal_totp_secret) return res.status(400).json({ error: 'Bitte zuerst die Einrichtung starten.' });
  // Mit gesetztem Passwort dieses bestätigen (gekaperte Sitzung soll den Kunden nicht aussperren)
  if (c.portal_password_hash && !(await verifyPassword(String((req.body || {}).password || ''), c.portal_password_hash))) {
    return res.status(400).json({ error: 'Bitte zur Bestätigung Ihr Passwort eingeben.' });
  }
  if (!(await consumePortalTotp(c, (req.body || {}).code))) return res.status(400).json({ error: 'Der Code ist ungültig.' });
  const updated = await db.get(
    'UPDATE clients SET portal_totp_enabled=true, portal_token_version=portal_token_version+1 WHERE id=? RETURNING *',
    c.id
  );
  await log(c.company_id, null, 'client', c.id, 'portal_2fa_enabled', `Kundenportal: Zwei-Faktor-Anmeldung für ${c.name} aktiviert`);
  renewSession(res, updated);
  res.json({ ok: true });
});

/** 2FA ausschalten – mit aktuellem Code oder Passwort. Beendet andere Sitzungen. */
router.post('/2fa/disable', requirePortalAuth, async (req, res) => {
  const key = accountThrottle(req, res);
  if (!key) return;
  const c = req.portalClient;
  if (!c.portal_totp_enabled) return res.status(400).json({ error: 'Die Zwei-Faktor-Anmeldung ist nicht aktiv.' });
  const { code, password } = req.body || {};
  const ok =
    (code && (await consumePortalTotp(c, code))) ||
    (password && c.portal_password_hash && (await verifyPassword(String(password), c.portal_password_hash)));
  if (!ok) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Code oder Passwort ist ungültig.' });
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
  const open = round((await db.get(
    `SELECT COALESCE(SUM(balance),0) v FROM invoices WHERE client_id=? AND status NOT IN ('draft','cancelled','paid')`,
    c.id
  )).v);
  const total = round((await db.get(`SELECT COALESCE(SUM(total),0) v FROM invoices WHERE client_id=? AND status NOT IN ('draft','cancelled')`, c.id)).v);
  const paid = round((await db.get(`SELECT COALESCE(SUM(amount_paid),0) v FROM invoices WHERE client_id=? AND status NOT IN ('draft','cancelled')`, c.id)).v);
  const counts = await db.get(
    `SELECT COUNT(*) AS invoices FROM invoices WHERE client_id=? AND status NOT IN ('draft','cancelled')`,
    c.id
  );
  res.json({ data: { open, total, paid, invoice_count: counts.invoices, currency: cur } });
});

router.get('/invoices', requirePortalAuth, async (req, res) => {
  const rows = await db.all(
    `SELECT id, number, invoice_date, due_date, status, total, amount_paid, balance, currency, invoice_type
     FROM invoices WHERE client_id=? AND status NOT IN ('draft','cancelled') ORDER BY invoice_date DESC`,
    req.portalClient.id
  );
  const pending = await onlinePayments.pendingByInvoice(req.portalCompany.id, rows.map((r) => r.id));
  for (const r of rows) {
    r.effective_status = deriveInvoiceStatus(r);
    r.payment_pending = pending.has(r.id);
  }
  res.json({ data: rows });
});

async function ownInvoice(req, id) {
  // Entwürfe und Stornos zeigt die Liste nicht – per ID ebenso wenig (auch nicht zum Bezahlen)
  const inv = await db.get("SELECT * FROM invoices WHERE id=? AND client_id=? AND status NOT IN ('draft','cancelled')", id, req.portalClient.id);
  if (!inv) return null;
  inv.items = await db.all('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort_order', inv.id);
  inv.balance = round(inv.total - inv.amount_paid);
  inv.effective_status = deriveInvoiceStatus(inv);
  return inv;
}

router.get('/invoices/:id', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  inv.payments = await db.all('SELECT number, payment_date, amount, method FROM payments WHERE invoice_id=? AND company_id=? ORDER BY payment_date', inv.id, inv.company_id);
  inv.payment_pending = (await onlinePayments.pendingByInvoice(inv.company_id, [inv.id])).has(inv.id);
  res.json({ data: customerDocument(inv) });
});

router.get('/invoices/:id/pdf', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  // Vollständig laden (Anzahlungen, Ursprungsrechnung) – bei eingeschaltetem ZUGFeRD wird die E-Rechnung eingebettet
  const full = await getInvoiceForEinvoice(inv.company_id, inv.id);
  const buffer = await generateInvoicePdf(full, req.portalCompany, { einvoice: true });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `${inv.number}.pdf`));
  res.send(buffer);
});

/**
 * Bezahlen. Ohne `method`: verfügbare Zahlungsarten (+ Überweisungsdaten). Mit `method`:
 * `bank_transfer` → Überweisungsdaten, sonst Weiterleitung zum Anbieter (`redirect_url`).
 */
router.post('/invoices/:id/pay', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  if (inv.balance <= 0) return res.status(400).json({ error: 'Diese Rechnung ist bereits bezahlt.' });
  // Proforma-Rechnungen und Gutschriften sind nicht zu bezahlen
  if ((inv.invoice_type || 'invoice') !== 'invoice') return res.status(400).json({ error: 'Diese Rechnung kann nicht online bezahlt werden.' });
  const company = req.portalCompany;
  const methods = await onlinePayments.availableMethods(company, inv);
  const bank = methods.some((m) => m.method === 'bank_transfer') ? payments.bankInstructions(company, inv) : null;
  const method = (req.body || {}).method;
  if (!method) {
    const pending = (await onlinePayments.pendingByInvoice(company.id, [inv.id])).has(inv.id);
    return res.json({ data: { methods, gateways: methods, pending, bank_transfer: bank } });
  }
  if (method === 'bank_transfer') {
    if (!bank) return res.status(400).json({ error: 'Diese Zahlungsart ist nicht verfügbar.' });
    return res.json({ data: bank });
  }
  const checkout = await onlinePayments.startCheckout({ company, client: req.portalClient, invoice: inv, method, base: onlinePayments.baseUrl(req) });
  res.json({ data: { provider: methods.find((m) => m.method === method).gateway, method, ...checkout } });
});

/** Kompatibilität: Rückkehr aus Stripe-Sessions, die vor den Zahlungsvorgängen gestartet wurden. */
router.post('/invoices/:id/confirm', requirePortalAuth, async (req, res) => {
  const inv = await ownInvoice(req, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  const r = await onlinePayments.confirmLegacyStripe(req.portalCompany, inv, (req.body || {}).session_id);
  if (r.status !== 'succeeded' && r.status !== 'pending') return res.status(400).json({ error: 'Zahlung noch nicht abgeschlossen.' });
  res.json({ ok: true, status: r.status });
});

router.get('/quotes', requirePortalAuth, async (req, res) => {
  const rows = await db.all(
    `SELECT id, number, quote_date, valid_until, status, total, currency FROM quotes
     WHERE client_id=? AND status NOT IN ('converted','draft') ORDER BY quote_date DESC`,
    req.portalClient.id
  );
  res.json({ data: rows });
});

router.get('/quotes/:id', requirePortalAuth, async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE id=? AND client_id=? AND status <> 'draft'", req.params.id, req.portalClient.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  q.items = await db.all('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort_order', q.id);
  q.signature = await db.get(
    `SELECT signer_name, created_at FROM signatures WHERE entity='quote' AND entity_id=? ORDER BY id DESC LIMIT 1`,
    q.id
  );
  res.json({ data: customerDocument(q) });
});

router.get('/quotes/:id/pdf', requirePortalAuth, async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE id=? AND client_id=? AND status <> 'draft'", req.params.id, req.portalClient.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  q.items = await db.all('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort_order', q.id);
  q.client = req.portalClient;
  const buffer = await generateQuotePdf(q, req.portalCompany);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `${q.number}.pdf`));
  res.send(buffer);
});

/** Angebot mit E-Signatur annehmen. */
router.post('/quotes/:id/accept', requirePortalAuth, async (req, res) => {
  const q = await db.get("SELECT * FROM quotes WHERE id=? AND client_id=? AND status <> 'draft'", req.params.id, req.portalClient.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  const b = req.body || {};
  if (!b.signer_name || !b.signature_data) return res.status(400).json({ error: 'Name und Unterschrift sind erforderlich.' });
  // Nur offene, nicht abgelaufene Angebote, genau einmal; mit Protokoll und Archiv-Snapshot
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
  // Nur kurze Texte (landen in Belegen/PDFs der Firma)
  if (cols.some((c) => b[c] !== null && (typeof b[c] !== 'string' || b[c].length > 200))) {
    return res.status(400).json({ error: 'Ungültige Angaben' });
  }
  if (cols.length) {
    await db.run(`UPDATE clients SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => b[c]), req.portalClient.id);
    await log(req.portalClient.company_id, null, 'client', req.portalClient.id, 'portal_profile', `Kundenportal: Kontaktdaten geändert (${cols.join(', ')})`);
  }
  res.json({ ok: true });
});

router.get('/payments', requirePortalAuth, async (req, res) => {
  const rows = await db.all(
    `SELECT p.number, p.payment_date, p.amount, p.method, i.number AS invoice_number
     FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id WHERE p.client_id=? ORDER BY p.payment_date DESC`,
    req.portalClient.id
  );
  res.json({ data: rows });
});

module.exports = router;
