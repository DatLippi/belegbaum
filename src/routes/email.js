'use strict';

const express = require('express');
const db = require('../db');
const mailer = require('../mailer');
const { log } = require('../utils');
const { sealText } = require('../secretBox');
const { requireModule, actionFor } = require('../permissions');
const router = express.Router();

/** Mail-Protokoll eines Belegs → Modul des Belegs; alles andere (SMTP, Vorlagen, Gesamtprotokoll) → „admin“. */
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
    if (f === 'smtp_pass' && b[f] === '') continue; // leeres Passwort nicht überschreiben
    if (f === 'smtp_port' && b[f] !== '' && b[f] !== null && !(Number.isInteger(Number(b[f])) && Number(b[f]) >= 1 && Number(b[f]) <= 65535)) {
      return res.status(400).json({ error: 'Ungültiger SMTP-Port' });
    }
    cols.push(`${f}=?`);
    if (f === 'smtp_pass') vals.push(sealText(b[f])); // nur verschlüsselt speichern
    else vals.push(BOOL_FIELDS.includes(f) ? isTrue(b[f]) : f === 'smtp_port' ? Number(b[f]) || 587 : b[f]);
  }
  if (cols.length) await db.run(`UPDATE companies SET ${cols.join(',')} WHERE id=?`, ...vals, req.company.id);
  res.json({ ok: true });
});

router.get('/templates', async (req, res) => {
  const rows = await db.all('SELECT * FROM email_templates WHERE company_id=? ORDER BY kind, id', req.company.id);
  // Standardvorlagen in der Firmensprache (wie sie ohne eigene Vorlage versendet würden)
  const en = mailer.mailLocale(req.company.locale) === 'en';
  const builtin = Object.entries(mailer.DEFAULT_TEMPLATES).map(([kind, t]) => ({
    id: null, kind, name: kind, ...((en && mailer.DEFAULT_TEMPLATES_EN[kind]) || t), builtin: true,
  }));
  res.json({ data: rows, defaults: builtin });
});

router.post('/templates', async (req, res) => {
  const b = req.body || {};
  const info = await db.run(
    `INSERT INTO email_templates (company_id, kind, name, subject, body) VALUES (?,?,?,?,?)`,
    req.company.id,
    b.kind || 'invoice',
    b.name || '',
    b.subject || '',
    b.body || ''
  );
  res.status(201).json({ data: await db.get('SELECT * FROM email_templates WHERE id=?', info.lastInsertRowid) });
});

router.put('/templates/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM email_templates WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  const b = req.body || {};
  const cols = ['kind', 'name', 'subject', 'body'].filter((k) => b[k] !== undefined);
  if (cols.length) await db.run(`UPDATE email_templates SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => b[c]), t.id);
  res.json({ data: await db.get('SELECT * FROM email_templates WHERE id=?', t.id) });
});

router.delete('/templates/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM email_templates WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Vorlage nicht gefunden' });
  await db.run('DELETE FROM email_templates WHERE id=?', t.id);
  res.json({ ok: true });
});

/** Versandprotokoll; optional gefiltert nach `entity` und `entity_id`. Der Tracking-Token wird nie ausgeliefert. */
router.get('/log', async (req, res) => {
  const where = ['company_id=?'];
  const params = [req.company.id];
  if (req.query.entity) {
    where.push('entity=?');
    params.push(String(req.query.entity));
  }
  if (req.query.entity_id) {
    const entityId = Number(req.query.entity_id);
    if (!Number.isInteger(entityId)) return res.status(400).json({ error: 'entity_id muss eine Zahl sein' });
    where.push('entity_id=?');
    params.push(entityId);
  }
  res.json({
    data: await db.all(
      `SELECT id, company_id, entity, entity_id, to_email, subject, status, error, created_at,
              opened_at, open_count, (tracking_token IS NOT NULL) AS tracked
       FROM email_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 200`,
      ...params
    ),
  });
});

/** Testmail versenden. */
// Testmails: höchstens 10 je Firma und Stunde, genau ein Empfänger (kein Versand-Relay)
const testLimiter = new (require('../http').RateLimiter)({ windowMs: 60 * 60 * 1000, max: 10 });
router.post('/test', async (req, res) => {
  require('../offline').assertOnline();
  const to = String((req.body && req.body.to) || req.company.email || '').trim();
  if (!to) return res.status(400).json({ error: 'Empfängeradresse fehlt' });
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to)) return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
  if (!testLimiter.check(`test-mail:${req.company.id}`).allowed) return res.status(429).json({ error: 'Zu viele Testmails – bitte später erneut versuchen.' });
  const result = await mailer.sendMail(req.company, {
    to,
    subject: 'Belegbaum Testmail',
    text: 'Diese Testnachricht bestätigt, dass Ihre SMTP-Konfiguration funktioniert.',
    entity: 'test',
  });
  await log(req.company.id, req.user.id, 'email', null, 'tested', `Testmail an ${to} (${result.status})`);
  res.json({ data: result });
});

module.exports = router;
