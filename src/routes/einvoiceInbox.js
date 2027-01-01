'use strict';

/**
 * E-invoice mailbox (protected, module "admin" – contains credentials, like SMTP/payment providers):
 *
 * - `GET /api/einvoice-inbox` – configuration without the password, status, latest failures.
 * - `PUT /api/einvoice-inbox` – save the configuration. An empty password leaves the stored one unchanged as long as the server stays the same.
 * - `POST /api/einvoice-inbox/test` – check connection + mailbox without fetching mails.
 * - `POST /api/einvoice-inbox/run` – fetch now (otherwise only via the scheduler, `src/scheduler.js`).
 */
const express = require('express');
const db = require('../db');
const { passwordForHost } = require('../secretBox');
const { log } = require('../utils');
const { assertCan } = require('../permissions');
const einvoiceInbox = require('../einvoiceInbox');
const router = express.Router();

const { httpError } = require('../errorHandler');
const toBool = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';

const DEFAULTS = { enabled: false, host: '', port: 993, secure: true, username: '', folder: 'INBOX', receipt_drafts: true };

async function loadOrDefault(companyId) {
  const row = await einvoiceInbox.loadConfig(companyId);
  return row || { company_id: companyId, ...DEFAULTS, password: '', last_checked_at: null, last_error: '', last_error_at: null, recent_failures: [], imported_count: 0 };
}

/** Output without the password, only whether one is set. */
function view(row) {
  return {
    enabled: row.enabled,
    host: row.host,
    port: row.port,
    secure: row.secure,
    username: row.username,
    password_set: !!row.password,
    folder: row.folder,
    receipt_drafts: row.receipt_drafts,
    last_checked_at: row.last_checked_at,
    last_error: row.last_error,
    last_error_at: row.last_error_at,
    recent_failures: row.recent_failures || [],
    imported_count: row.imported_count,
  };
}

router.get('/', async (req, res) => {
  res.json({ data: view(await loadOrDefault(req.company.id)) });
});

router.put('/', async (req, res) => {
  const b = req.body || {};
  const current = await loadOrDefault(req.company.id);
  const host = b.host !== undefined ? String(b.host).trim().slice(0, 255) : current.host;
  const port = b.port !== undefined && b.port !== '' ? Number(b.port) : current.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw httpError(400, 'Invalid port');
  const username = b.username !== undefined ? String(b.username).trim().slice(0, 255) : current.username;
  const folder = b.folder !== undefined && String(b.folder).trim() ? String(b.folder).trim().slice(0, 255) : current.folder || 'INBOX';
  const secure = b.secure !== undefined ? toBool(b.secure) : current.secure;
  const enabled = b.enabled !== undefined ? toBool(b.enabled) : current.enabled;
  const receiptDrafts = b.receipt_drafts !== undefined ? toBool(b.receipt_drafts) : current.receipt_drafts;
  const password = passwordForHost(current, { host, password: b.password });
  if (enabled && (!host || !username || !password)) {
    throw httpError(400, 'To activate, store host, username and password.');
  }

  await db.run(
    `INSERT INTO einvoice_inboxes (company_id, enabled, host, port, secure, username, password, folder, receipt_drafts)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT (company_id) DO UPDATE SET enabled=EXCLUDED.enabled, host=EXCLUDED.host, port=EXCLUDED.port,
       secure=EXCLUDED.secure, username=EXCLUDED.username, password=EXCLUDED.password, folder=EXCLUDED.folder, receipt_drafts=EXCLUDED.receipt_drafts,
       receipt_drafts_since=CASE WHEN EXCLUDED.receipt_drafts AND NOT einvoice_inboxes.receipt_drafts THEN now() ELSE einvoice_inboxes.receipt_drafts_since END,
       receipt_drafts_uid=CASE WHEN EXCLUDED.receipt_drafts AND NOT einvoice_inboxes.receipt_drafts THEN NULL ELSE einvoice_inboxes.receipt_drafts_uid END,
       updated_at=now()`,
    req.company.id, enabled, host, port, secure, username, password, folder, receiptDrafts
  );
  await log(req.company.id, req.user.id, 'company', req.company.id, 'einvoice_inbox', `E-Rechnungs-Postfach ${enabled ? 'aktiviert' : 'gespeichert'} (${host || '–'})`);
  res.json({ data: view(await loadOrDefault(req.company.id)) });
});

router.post('/test', async (req, res) => {
  const row = await einvoiceInbox.loadConfig(req.company.id);
  if (!row || !row.host || !row.username || !row.password) throw httpError(400, 'Mailbox is not fully configured.');
  try {
    await einvoiceInbox.testConnection(row);
  } catch (e) {
    return res.json({ data: { ok: false, error: e.message } });
  }
  res.json({ data: { ok: true } });
});

router.post('/run', async (req, res) => {
  // Creates expenses: beyond its own module "admin" it needs the write right for "expenses"
  assertCan(req, 'expenses', 'write');
  const row = await einvoiceInbox.loadConfig(req.company.id);
  if (!row || !row.enabled) throw httpError(400, 'Mailbox is not enabled.');
  const result = await einvoiceInbox.checkInbox(req.company);
  if (result.error) throw httpError(502, `Connection to the mailbox failed: ${result.error}`);
  await log(req.company.id, req.user.id, 'company', req.company.id, 'einvoice_inbox_run',
    `E-Rechnungs-Postfach manuell abgerufen: ${result.imported} erfasst, ${result.drafts} als Entwurf, ${result.duplicates} bereits vorhanden, ${result.failed} nicht verarbeitbar`);
  res.json({ data: { ...result, config: view(await loadOrDefault(req.company.id)) } });
});

module.exports = router;
