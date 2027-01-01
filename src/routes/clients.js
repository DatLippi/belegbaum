'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const db = require('../db');
const { INV_SIGN, invMoney, ISSUED, SUMS, UNASSIGNED, WITHOUT_RATE } = require('../invoiceAmounts');
const { INVOICE_NO_RATE } = require('../companyCurrency');
const { round, log, isIsoDate } = require('../utils');
const { TAX_MODES, defaultTaxMode } = require('../taxMode');
const { parsePagination, fetchPage } = require('../pagination');
const { buildStatementBuffer } = require('../statements');
const { assertOwned } = require('../ownership');
const { clientWithoutSecrets } = require('../redact');
const portalLogin = require('../portalLogin');
const { MIN_PASSWORD, weakPassword, hashPassword, denyApiToken } = require('../auth');
const { assertCan, forbidden, requireModule } = require('../permissions');
const { assertPriceChangeAllowed } = require('../pricing');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { versionClause, resolveStaleUpdate, assertVersion } = require('../concurrency');

const FIELDS = [
  'name', 'contact_name', 'email', 'phone', 'website', 'address1', 'address2',
  'city', 'state', 'postal_code', 'country', 'vat_number', 'currency', 'notes', 'tax_mode', 'custom', 'group_id',
  'buyer_reference',
];
/** `small_business` is a setting of the company, never of a client. */
const badTaxMode = (b) => !!b.tax_mode && !TAX_MODES.includes(b.tax_mode);
const val = (f, b) => (f === 'custom' ? JSON.stringify(b[f] || {}) : f === 'group_id' ? b[f] || null : b[f]);

/**
 * Managing portal access means being able to act on behalf of the client (see documents, accept quotes):
 * only with the administration right or the write right for invoices AND quotes – the client module alone is not
 * enough.
 */
function assertPortalAdmin(req) {
  if (req.can('admin', 'write') || (req.can('invoices', 'write') && req.can('quotes', 'write'))) return;
  throw forbidden('admin', 'write');
}

router.get('/', async (req, res) => {
  const { q = '', archived = '0', sort = 'name', dir = 'asc', group_id } = req.query;
  const allowedSort = ['name', 'created_at', 'city', 'email'];
  const s = allowedSort.includes(sort) ? sort : 'name';
  const d = dir === 'desc' ? 'DESC' : 'ASC';
  const params = [req.company.id];
  let where = 'company_id = ?';
  if (group_id === 'none') where += ' AND group_id IS NULL';
  else if (group_id) {
    where += ' AND group_id = ?';
    params.push(Number(group_id) || 0);
  }
  if (archived === '0' || archived === 'false') where += ' AND archived = false';
  if (archived === 'only') where += ' AND archived = true';
  if (q) {
    where += ' AND (name ILIKE ? OR email ILIKE ? OR contact_name ILIKE ? OR city ILIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const since = await updatedSince(req, 'updated_at');
  where += since.sql;
  params.push(...since.params);
  const pagination = parsePagination(req.query);
  const base = `SELECT * FROM clients WHERE ${where} ORDER BY ${s} ${d}`;
  const count = `SELECT COUNT(*) AS n FROM clients WHERE ${where}`;
  const { rows: clients, total, limit, offset } = await fetchPage(base, count, params, pagination);
  // Open balances are invoice data → only with a read right for invoices
  if (clients.length && req.can('invoices', 'read')) {
    const sums = await db.all(
      `SELECT i.client_id, COALESCE(ROUND(SUM(${invMoney('balance')}),2),0) AS open, COUNT(*) AS cnt,
              COUNT(*) FILTER (WHERE ${INVOICE_NO_RATE} AND i.balance <> 0) AS no_rate FROM invoices i
       WHERE i.company_id = ? AND i.client_id = ANY(?) AND ${ISSUED} GROUP BY i.client_id`,
      req.company.id,
      clients.map((c) => c.id)
    );
    const byClient = new Map(sums.map((r) => [r.client_id, r]));
    for (const c of clients) {
      const b = byClient.get(c.id);
      c.open_balance = b ? b.open : 0;
      c.invoice_count = b ? Number(b.cnt) : 0;
      c.open_without_rate = b ? Number(b.no_rate) : 0;
    }
  }
  res.json({ data: clients.map(clientWithoutSecrets), total, limit, offset, ...serverTimeField(since) });
});

/** Tax mode that a new document for the client gets on `date` (date of supply, otherwise of the document). */
router.get('/:id/tax-mode', async (req, res) => {
  const client = await db.get('SELECT tax_mode, country, vat_number FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!client) return res.status(404).json({ error: 'Client not found' });
  const date = String(req.query.date || '');
  if (date && !isIsoDate(date)) return res.status(400).json({ error: 'Invalid date (format: YYYY-MM-DD).' });
  res.json({ data: { tax_mode: defaultTaxMode(req.company, client, date) } });
});

router.get('/:id', async (req, res) => {
  const client = await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!client) return res.status(404).json({ error: 'Client not found' });
  // Documents and totals only per read right of the respective module (the client module alone shows no documents)
  if (req.can('invoices', 'read')) {
    client.invoices = await db.all(
      `SELECT id, number, invoice_date, due_date, status, total, balance, currency, invoice_type, is_legacy FROM invoices
       WHERE client_id=? AND company_id=? ORDER BY invoice_date DESC, id DESC`,
      client.id,
      req.company.id
    );
    const agg = await db.get(
      `SELECT ROUND(balance,2) AS open_balance, ROUND(total,2) AS total_invoiced, ROUND(paid,2) AS total_paid
       FROM (SELECT ${SUMS} FROM invoices i WHERE i.client_id=? AND i.company_id=? AND i.status NOT IN ('draft','cancelled')) s`,
      client.id,
      req.company.id
    );
    // Not contained in the totals above, each currency on its own
    client.without_rate = await db.all(WITHOUT_RATE, client.id, req.company.id);
    // Payments of their own, not part of an invoice: they need the read right for payments
    const { paid } = req.can('payments', 'read') ? await db.get(UNASSIGNED, client.id, req.company.id) : { paid: 0 };
    Object.assign(client, agg, { total_paid: round(Number(agg.total_paid) + Number(paid)) });
  }
  if (req.can('quotes', 'read')) {
    client.quotes = await db.all(
      `SELECT id, number, quote_date, status, total FROM quotes WHERE client_id=? AND company_id=? ORDER BY quote_date DESC, id DESC`,
      client.id,
      req.company.id
    );
  }
  if (req.can('payments', 'read')) {
    client.payments = await db.all(`SELECT p.*, COALESCE(i.currency, '') AS currency FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
       WHERE p.client_id=? AND p.company_id=? ORDER BY p.payment_date DESC, p.id DESC`, client.id, req.company.id);
  }
  res.json({ data: clientWithoutSecrets(client) });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Name is required' });
  if (badTaxMode(b)) return res.status(400).json({ error: 'Invalid tax mode' });
  await assertOwned(req.company.id, { group: b.group_id });
  assertPriceChangeAllowed(req, !!b.group_id);
  const cols = FIELDS.filter((f) => b[f] !== undefined);
  const values = cols.map((f) => val(f, b));
  const info = await db.run(
    `INSERT INTO clients (company_id, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})`,
    req.company.id,
    ...values
  );
  await log(req.company.id, req.user.id, 'client', info.lastInsertRowid, 'created', `Kunde ${b.name} erstellt`);
  res.status(201).json({ data: clientWithoutSecrets(await db.get('SELECT * FROM clients WHERE id=?', info.lastInsertRowid)) });
});

router.put('/:id', async (req, res) => {
  const existing = await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!existing) return res.status(404).json({ error: 'Client not found' });
  const b = req.body || {};
  if (badTaxMode(b)) return res.status(400).json({ error: 'Invalid tax mode' });
  await assertOwned(req.company.id, { group: b.group_id });
  const norm = (e) => String(e || '').trim().toLowerCase();
  // With an active portal the email is the sign-in address (sign-in links go there) → change it only with the
  // portal administration right; running portal sessions and open links are ended.
  const emailChanged = b.email !== undefined && norm(b.email) !== norm(existing.email);
  // The client group determines discount/group prices → with a price lock only by the administration
  assertPriceChangeAllowed(req, b.group_id !== undefined && (Number(b.group_id) || null) !== (existing.group_id || null));
  if (emailChanged && existing.portal_enabled) {
    assertPortalAdmin(req);
    // New sign-in address = new portal access: as with the portal password, not via an API token
    if (req.viaApiToken) return denyApiToken(req, res, () => {});
  }
  const cols = FIELDS.filter((f) => b[f] !== undefined);
  if (b.archived !== undefined) cols.push('archived');
  const values = cols.map((f) => (f === 'archived' ? !!b[f] : val(f, b)));
  // Conflict check (If-Match / expected_updated_at): update only if the state still matches (ADR-0011)
  const ver = versionClause(req);
  const currentClient = async () => clientWithoutSecrets(await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id));
  if (cols.length) {
    const result = await db.run(
      `UPDATE clients SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND company_id=?${ver.sql}`,
      ...values,
      req.params.id,
      req.company.id,
      ...ver.params
    );
    if (!result.changes) await resolveStaleUpdate(currentClient, 'Client not found');
  } else {
    assertVersion(req, existing, () => clientWithoutSecrets(existing));
  }
  if (emailChanged && existing.portal_enabled) {
    await db.run('UPDATE clients SET portal_token_version=portal_token_version+1 WHERE id=?', existing.id);
    await portalLogin.revokeTokens(existing.id);
  }
  await log(req.company.id, req.user.id, 'client', existing.id, 'updated', `Kunde ${b.name || existing.name} aktualisiert`);
  res.json({ data: clientWithoutSecrets(await db.get('SELECT * FROM clients WHERE id=?', existing.id)) });
});

router.delete('/:id', async (req, res) => {
  const existing = await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!existing) return res.status(404).json({ error: 'Client not found' });
  // Never delete documents (GoBD) along with the client – clients with documents are archived
  const used = await db.get(
    `SELECT EXISTS (SELECT 1 FROM invoices WHERE client_id=? AND company_id=?)
         OR EXISTS (SELECT 1 FROM quotes WHERE client_id=? AND company_id=?)
         OR EXISTS (SELECT 1 FROM payments WHERE client_id=? AND company_id=?)
         OR EXISTS (SELECT 1 FROM order_documents WHERE client_id=? AND company_id=?) AS used`,
    ...[1, 2, 3, 4].flatMap(() => [existing.id, req.company.id])
  );
  if (used.used) {
    return res.status(409).json({ error: 'The client has documents and cannot be deleted – please archive it instead.' });
  }
  await db.run('DELETE FROM clients WHERE id=? AND company_id=?', existing.id, req.company.id);
  await log(req.company.id, req.user.id, 'client', existing.id, 'deleted', `Kunde ${existing.name} gelöscht`);
  res.json({ ok: true });
});

/** Enable/disable portal access + set a password. */
router.post('/:id/portal', async (req, res) => {
  const b = req.body || {};
  // Anyone with the client right may switch it off; switching it on or setting a password only with the portal
  // administration right and never via an API token (the client's password = signing in on their behalf)
  if (b.enabled !== false) {
    assertPortalAdmin(req);
    if (b.password && req.viaApiToken) return denyApiToken(req, res, () => {});
  }
  const c = await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!c) return res.status(404).json({ error: 'Client not found' });
  const enabled = b.enabled !== false;
  if (b.password && String(b.password).length < MIN_PASSWORD) {
    return res.status(400).json({ error: `The portal password must have at least ${MIN_PASSWORD} characters.` });
  }
  const weak = b.password ? weakPassword(b.password, { email: c.email }) : null;
  if (weak) return res.status(400).json({ error: weak });
  const hash = b.password ? await hashPassword(String(b.password)) : c.portal_password_hash;
  // Without a password only if access is already active (by invitation) – sign-in then by invitation/sign-in link.
  if (enabled && !hash && !c.portal_enabled) return res.status(400).json({ error: 'Portal access requires a password – or send an invitation.' });
  // A new password or disabling ends all running portal sessions (token version) and open links
  const revoke = !enabled || !!b.password;
  await db.run(
    'UPDATE clients SET portal_enabled=?, portal_password_hash=?, portal_token_version=portal_token_version+? WHERE id=?',
    enabled,
    enabled ? hash : null,
    revoke ? 1 : 0,
    c.id
  );
  if (revoke) await portalLogin.revokeTokens(c.id);
  await log(req.company.id, req.user.id, 'client', c.id, 'portal', `Portalzugang ${enabled ? 'aktiviert' : 'deaktiviert'} für ${c.name}`);
  res.json({ ok: true, portal_enabled: enabled });
});

/**
 * Invitation to the customer portal by email: enables access if needed and sends a one-time link valid for
 * 7 days for setting the password. `mail_status` = sent | partial | simulated (no SMTP) | failed.
 */
router.post('/:id/portal-invite', denyApiToken, async (req, res) => {
  assertPortalAdmin(req);
  const c = await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!c) return res.status(404).json({ error: 'Client not found' });
  if (!c.email || !/^[^\s@]+@[^\s@]+$/.test(String(c.email).trim())) {
    return res.status(400).json({ error: 'The client needs a valid email address for the invitation.' });
  }
  const mail = await portalLogin.sendInvite(req, req.company, { ...c, email: String(c.email).trim() });
  if (!c.portal_enabled) await db.run('UPDATE clients SET portal_enabled=true WHERE id=?', c.id);
  await log(req.company.id, req.user.id, 'client', c.id, 'portal_invite', `Portal-Einladung an ${c.email} (${mail.status})`);
  res.json({ ok: true, portal_enabled: true, mail_status: mail.status, mail_error: mail.message || undefined, expires_in_days: portalLogin.INVITE_DAYS });
});

/** Reset the two-factor sign-in of a portal client (e.g. phone lost); ends their sessions. */
router.post('/:id/portal-2fa-reset', denyApiToken, async (req, res) => {
  assertPortalAdmin(req);
  const c = await db.get('SELECT id, name FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!c) return res.status(404).json({ error: 'Client not found' });
  await db.run(
    'UPDATE clients SET portal_totp_enabled=false, portal_totp_secret=NULL, portal_token_version=portal_token_version+1 WHERE id=? AND company_id=?',
    c.id,
    req.company.id
  );
  await log(req.company.id, req.user.id, 'client', c.id, 'portal_2fa_reset', `Zwei-Faktor-Anmeldung im Kundenportal für ${c.name} zurückgesetzt`);
  res.json({ ok: true, portal_totp_enabled: false });
});

/** Account statement as a PDF. */
router.get('/:id/statement.pdf', async (req, res) => {
  // Account statement = invoices and payments of the client
  assertCan(req, 'invoices', 'read');
  assertCan(req, 'payments', 'read');
  const c = await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!c) return res.status(404).json({ error: 'Client not found' });
  const invoices = await db.all(
    // Credit notes negative, and a payment on one is a refund to the client. A pro forma invoice only explains its payment
    // and is never an open balance.
    `SELECT i.number, i.invoice_date, i.invoice_type, ${INV_SIGN} * i.total AS total,
            CASE WHEN i.invoice_type='proforma' THEN 0 ELSE ${INV_SIGN} * i.balance END AS balance, i.currency, i.is_legacy, i.legacy_paid, i.legacy_since
     FROM invoices i WHERE i.client_id=? AND i.company_id=? AND i.status NOT IN ('draft','cancelled')
       AND (i.invoice_type IS DISTINCT FROM 'proforma' OR i.amount_paid <> 0) ORDER BY i.invoice_date, i.id`,
    c.id,
    req.company.id
  );
  const payments = await db.all(
    `SELECT p.number, p.payment_date, ${INV_SIGN} * p.amount AS amount, p.cash_discount, p.invoice_id, i.currency FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
     WHERE p.client_id=? AND p.company_id=? ORDER BY p.payment_date, p.id`,
    c.id,
    req.company.id
  );
  const buffer = await buildStatementBuffer({ company: req.company, client: c, invoices, payments });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `kontoauszug-${c.id}.pdf`));
  res.send(buffer);
});

/** Prices for individual clients. */
router.get('/:id/prices', requireModule('products', 'read'), async (req, res) => {
  const rows = await db.all(
    `SELECT cpp.id, cpp.product_id, cpp.price, p.name, p.price AS standard_price
     FROM client_product_prices cpp JOIN products p ON p.id=cpp.product_id
     WHERE cpp.client_id=? AND cpp.company_id=? ORDER BY p.name`,
    req.params.id,
    req.company.id
  );
  res.json({ data: rows });
});

router.post('/:id/prices', async (req, res) => {
  assertPriceChangeAllowed(req);
  const b = req.body || {};
  if (!b.product_id) return res.status(400).json({ error: 'Product is required' });
  if (!(Number.isFinite(Number(b.price)) && Number(b.price) >= 0)) return res.status(400).json({ error: 'The price must be a number of at least 0.' });
  await assertOwned(req.company.id, { client: req.params.id, product: b.product_id });
  await db.run(
    `INSERT INTO client_product_prices (company_id, client_id, product_id, price) VALUES (?,?,?,?)
     ON CONFLICT (client_id, product_id) DO UPDATE SET price=EXCLUDED.price`,
    req.company.id,
    req.params.id,
    b.product_id,
    Number(b.price) || 0
  );
  res.status(201).json({ ok: true });
});

router.delete('/:id/prices/:priceId', async (req, res) => {
  assertPriceChangeAllowed(req);
  await db.run('DELETE FROM client_product_prices WHERE id=? AND company_id=?', req.params.priceId, req.company.id);
  res.json({ ok: true });
});

module.exports = router;
