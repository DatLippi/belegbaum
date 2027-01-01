'use strict';

const express = require('express');
const db = require('../db');
const mailer = require('../mailer');
const { log } = require('../utils');
const netGuard = require('../netGuard');
const { SELECTOR, domainOf, checkSender } = require('../senderCheck');
const { passwordForHost } = require('../secretBox');
const { requireModule, actionFor } = require('../permissions');
const router = express.Router();

/** Mail log of a document → module of the document; everything else (SMTP, templates, complete log) → "admin". */
const LOG_ENTITY_MODULE = { invoice: 'invoices', quote: 'quotes', client: 'clients', payment: 'payments' };
router.use((req, res, next) => {
  const mod = req.method === 'GET' && req.path === '/log' && LOG_ENTITY_MODULE[String(req.query.entity || '')];
  return requireModule(mod || 'admin', mod ? 'read' : actionFor(req.method))(req, res, next);
});

const SMTP_FIELDS = ['mail_from', 'mail_from_name', 'smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_secure', 'track_email_opens'];
const BOOL_FIELDS = ['smtp_secure', 'track_email_opens'];
const isTrue = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';

router.get('/settings', (req, res) => {
  const c = req.company;
  res.json({
    data: {
      mail_from: c.mail_from,
      mail_from_name: c.mail_from_name,
      smtp_host: c.smtp_host,
      smtp_port: c.smtp_port,
      smtp_user: c.smtp_user,
      smtp_secure: c.smtp_secure,
      smtp_pass_set: !!c.smtp_pass,
      track_email_opens: !!c.track_email_opens,
      tracking_available: !!mailer.trackingBaseUrl(),
    },
  });
});

router.put('/settings', async (req, res) => {
  const b = req.body || {};
  const cols = [];
  const vals = [];
  for (const f of SMTP_FIELDS) {
    if (b[f] === undefined) continue;
    if (f === 'smtp_pass') continue; // see below
    if (f === 'smtp_port' && b[f] !== '' && b[f] !== null && !(Number.isInteger(Number(b[f])) && Number(b[f]) >= 1 && Number(b[f]) <= 65535)) {
      return res.status(400).json({ error: 'Invalid SMTP port' });
    }
    cols.push(`${f}=?`);
    vals.push(BOOL_FIELDS.includes(f) ? isTrue(b[f]) : f === 'smtp_port' ? Number(b[f]) || 587 : b[f]);
  }
  await db.tx(async (t) => {
    const stored = await t.get('SELECT smtp_host AS host, smtp_pass AS password FROM companies WHERE id=? FOR UPDATE', req.company.id);
    const pass = passwordForHost(stored, { host: b.smtp_host === undefined ? stored.host : b.smtp_host, password: b.smtp_pass });
    await t.run(`UPDATE companies SET ${[...cols, 'smtp_pass=?'].join(',')} WHERE id=?`, ...vals, pass, req.company.id);
  });
  res.json({ ok: true });
});

router.get('/templates', async (req, res) => {
  const rows = await db.all('SELECT * FROM email_templates WHERE company_id=? ORDER BY kind, id', req.company.id);
  // Default templates in the company language (as they would be sent without a custom template)
  const en = mailer.mailLocale(req.company.locale) === 'en';
  const builtin = Object.entries(mailer.DEFAULT_TEMPLATES).map(([kind, t]) => ({
    id: null, kind, name: kind, ...((en && mailer.DEFAULT_TEMPLATES_EN[kind]) || t), builtin: true,
  }));
  res.json({ data: rows, defaults: builtin });
});

/**
 * Decides within the transaction whether a template is the default of its kind, and takes the mark from the previous one.
 * Without a statement in the request, a template becomes the default when its kind has none yet.
 */
async function claimDefault(t, companyId, kind, wanted, ownId = 0) {
  await t.query('SELECT id FROM companies WHERE id=? FOR UPDATE', [companyId]); // one change at a time
  const { rows } = await t.query('SELECT id FROM email_templates WHERE company_id=? AND kind=? AND is_default AND id<>?', [companyId, kind, ownId]);
  const isDefault = wanted === undefined ? !rows.length : isTrue(wanted);
  if (isDefault && rows.length) await t.query('UPDATE email_templates SET is_default=false WHERE id=? AND company_id=?', [rows[0].id, companyId]);
  return isDefault;
}

router.post('/templates', async (req, res) => {
  const b = req.body || {};
  const kind = b.kind || 'invoice';
  const row = await db.tx(async (t) => {
    const isDefault = await claimDefault(t, req.company.id, kind, b.is_default);
    const { rows } = await t.query(
      `INSERT INTO email_templates (company_id, kind, name, subject, body, is_default) VALUES (?,?,?,?,?,?) RETURNING *`,
      [req.company.id, kind, b.name || '', b.subject || '', b.body || '', isDefault]
    );
    return rows[0];
  });
  res.status(201).json({ data: row });
});

router.put('/templates/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM email_templates WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Template not found' });
  const b = req.body || {};
  const cols = ['kind', 'name', 'subject', 'body'].filter((k) => b[k] !== undefined);
  const row = await db.tx(async (q) => {
    await q.query('SELECT id FROM companies WHERE id=? FOR UPDATE', [req.company.id]);
    // Read again under the lock: the mark may have moved, or the template may be gone
    const now = (await q.query('SELECT kind, is_default FROM email_templates WHERE id=? AND company_id=?', [t.id, req.company.id])).rows[0];
    if (!now) throw Object.assign(new Error('Template not found'), { status: 404 });
    const kind = b.kind === undefined ? now.kind : b.kind;
    // Moved to another kind, the mark counts anew; otherwise it stays unless the request says something
    const wanted = b.is_default === undefined && kind === now.kind ? now.is_default : b.is_default;
    const isDefault = await claimDefault(q, req.company.id, kind, wanted, t.id);
    const { rows } = await q.query(
      `UPDATE email_templates SET ${[...cols, 'is_default'].map((c) => `${c}=?`).join(',')} WHERE id=? AND company_id=? RETURNING *`,
      [...cols.map((c) => b[c]), isDefault, t.id, req.company.id]
    );
    return rows[0];
  });
  res.json({ data: row });
});

router.delete('/templates/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM email_templates WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Template not found' });
  await db.run('DELETE FROM email_templates WHERE id=?', t.id);
  res.json({ ok: true });
});

/** Sending log; optionally filtered by `entity` and `entity_id`. The tracking token is never delivered. */
router.get('/log', async (req, res) => {
  const where = ['company_id=?'];
  const params = [req.company.id];
  if (req.query.entity) {
    where.push('entity=?');
    params.push(String(req.query.entity));
  }
  if (req.query.entity_id) {
    const entityId = Number(req.query.entity_id);
    if (!Number.isInteger(entityId)) return res.status(400).json({ error: 'entity_id must be a number' });
    where.push('entity_id=?');
    params.push(entityId);
  }
  res.json({
    data: await db.all(
      `SELECT id, company_id, entity, entity_id, to_email, subject, status, error, created_at,
              kind, level, cause, rejected, resolved_at, opened_at, open_count, (tracking_token IS NOT NULL) AS tracked
       FROM email_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 200`,
      ...params
    ),
  });
});

/** Send a test mail. */
// Test mails: at most 10 per company and hour, exactly one recipient (no mail relay)
const testLimiter = new (require('../http').RateLimiter)({ windowMs: 60 * 60 * 1000, max: 10 });
router.post('/test', async (req, res) => {
  require('../offline').assertOnline();
  const to = String((req.body && req.body.to) || req.company.email || '').trim();
  if (!to) return res.status(400).json({ error: 'Recipient address missing' });
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to)) return res.status(400).json({ error: 'Invalid email address' });
  if (!testLimiter.check(`test-mail:${req.company.id}`).allowed) return res.status(429).json({ error: 'Too many test emails – please try again later.' });
  const result = await mailer.sendMail(req.company, {
    to,
    subject: 'Belegbaum Testmail',
    text: 'Diese Testnachricht bestätigt, dass deine SMTP-Konfiguration funktioniert.',
    entity: 'test',
  });
  await log(req.company.id, req.user.id, 'email', null, 'tested', `Testmail an ${to} (${result.status})`);
  res.json({ data: { id: result.id, status: result.status, cause: result.cause, error: result.message, detail: result.error } });
});

/** Checks SPF, DKIM and DMARC of the saved sender address. Only DNS queries, but each can cause several more: limited per company. */
const checkLimiter = new (require('../http').RateLimiter)({ windowMs: 60 * 60 * 1000, max: 30 });
router.post('/sender-check', async (req, res) => {
  require('../offline').assertOnline();
  const address = String(req.company.mail_from || req.company.email || '').trim();
  const selector = String((req.body && req.body.selector) || '').trim().split(/\._domainkey/i, 1)[0];
  if (!domainOf(address)) return res.status(400).json({ error: 'Enter a sender address first and save it.' });
  if (selector && !SELECTOR.test(selector)) return res.status(400).json({ error: 'Invalid DKIM selector' });
  if (!checkLimiter.check(`sender-check:${req.company.id}`).allowed) return res.status(429).json({ error: 'Too many checks – please try again later.' });
  res.json({ data: { address, ...(await checkSender({ address, smtpHost: req.company.smtp_host, selector }, netGuard.dnsQueries())) } });
});

module.exports = router;
