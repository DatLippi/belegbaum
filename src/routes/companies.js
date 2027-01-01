'use strict';

const express = require('express');
const { setCookie } = require('../sessionCookies');
const db = require('../db');
const { isAdminEmail, COMPANY_COOKIE, denyApiToken } = require('../auth');
const { log, normalizeEmail } = require('../utils');
const { withoutSecrets } = require('../redact');
const permissions = require('../permissions');
const { createInvite } = require('../teamInvites');
const router = express.Router();

const COMPANY_COOKIE_AGE = 365 * 24 * 60 * 60 * 1000;
const { httpError } = require('../errorHandler');

async function roleFor(companyId, userId) {
  const r = await db.get('SELECT role FROM company_users WHERE company_id=? AND user_id=?', companyId, userId);
  return r ? r.role : null;
}

router.get('/', async (req, res) => {
  const rows = await db.all(
    `SELECT c.id, c.name, c.currency, cu.role FROM companies c
     JOIN company_users cu ON cu.company_id=c.id WHERE cu.user_id=? ORDER BY c.id`,
    req.user.id
  );
  res.json({ data: rows, current: req.company.id });
});

router.post('/', async (req, res) => {
  // Read-only users (role in the current company) do not create new companies
  if (req.companyRole === 'viewer') return res.status(403).json({ error: 'Read-only access: you cannot create new companies.' });
  if (req.apiTokenScopes && !req.can('admin', 'write')) return res.status(403).json({ error: 'Not permitted: this API token may not create companies.' });
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Company name is required' });
  if (typeof b.name !== 'string' || b.name.length > 200 || (b.currency !== undefined && !/^[A-Za-z]{3}$/.test(String(b.currency)))) {
    return res.status(400).json({ error: 'Invalid input' });
  }
  // Limit against mass creation through one account
  const own = await db.get("SELECT COUNT(*)::int AS n FROM company_users WHERE user_id=? AND role='owner'", req.user.id);
  if (own.n >= 50) return res.status(400).json({ error: 'At most 50 own companies per account' });
  const company = await db.tx(async (t) => {
    const info = await t.run(
      `INSERT INTO companies (user_id, name, email, currency, invoice_terms, invoice_footer, zugferd) VALUES (?,?,?,?,?,?,true)`,
      req.user.id,
      b.name,
      b.email || req.user.email,
      b.currency || 'EUR',
      'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
      'Vielen Dank für Ihren Auftrag!'
    );
    await t.run('INSERT INTO company_users (company_id, user_id, role) VALUES (?,?,?)', info.lastInsertRowid, req.user.id, 'owner');
    return t.get('SELECT * FROM companies WHERE id=?', info.lastInsertRowid);
  });
  res.status(201).json({ data: withoutSecrets(company) });
});

router.post('/:id/switch', async (req, res) => {
  const role = await roleFor(req.params.id, req.user.id);
  if (!role) return res.status(403).json({ error: 'No access to this company' });
  setCookie(res, COMPANY_COOKIE, String(req.params.id), COMPANY_COOKIE_AGE);
  res.json({ ok: true, company_id: Number(req.params.id) });
});

/* ------------------------------ Team ------------------------------ */
// Team administration is reserved for owner/admin (API tokens with the role of their creator).
// Limits: only owners (never via an API token) grant/change/remove owners; the last owner is kept.

/** Owner rights in team administration: a signed-in owner, never an API token. */
const actsAsOwner = (req) => req.companyRole === 'owner' && !req.viaApiToken;

// Additionally the module "Verwaltung" – limits restricted API tokens (owner/admin have it anyway)
const requireTeamAdmin = (req, res, next) =>
  permissions.isFullRole(req.companyRole) && req.can('admin', 'write')
    ? next()
    : res.status(403).json({ error: 'Not permitted: team management is only for owners and administrators.' });

function parseRole(value, fallback) {
  const role = value === undefined || value === null || value === '' ? fallback : String(value);
  if (!permissions.ROLES.includes(role)) {
    throw httpError(400, `Invalid role: ${role} (allowed: ${permissions.ROLES.join(', ')})`);
  }
  return role;
}

function parseOverrides(value) {
  const r = permissions.validateOverrides(value);
  if (r.error) throw httpError(400, r.error);
  return r.value;
}

async function ownerCount(companyId, t) {
  return Number((await t.get("SELECT COUNT(*) AS n FROM company_users WHERE company_id=? AND role='owner'", companyId)).n);
}

const memberView = (row) => ({
  ...row,
  permissions: row.permissions || null,
  effective_permissions: permissions.resolve(row.role, row.permissions),
});

router.get('/users', async (req, res) => {
  const rows = await db.all(
    `SELECT u.id, u.email, u.name, cu.role, cu.permissions, cu.created_at FROM company_users cu
     JOIN users u ON u.id=cu.user_id WHERE cu.company_id=? ORDER BY cu.id`,
    req.company.id
  );
  // Only owners/administrators see email addresses and rights; other members only name and role.
  const full = permissions.isFullRole(req.companyRole) && req.can('admin', 'read');
  res.json({
    data: full ? rows.map(memberView) : rows.map((r) => ({ id: r.id, name: r.name, role: r.role, created_at: r.created_at })),
    roles: permissions.ROLES.map((r) => ({ id: r, label: permissions.ROLE_LABEL[r], hint: permissions.ROLE_HINT[r], preset: permissions.PRESETS[r] })),
    modules: permissions.MODULES,
  });
});

// Invite members only in a real session (account action, never via an API token). Every address is invited:
// existing accounts accept the invitation themselves (otherwise foreign companies could capture accounts), new
// addresses
// create their account themselves via the link – no password chosen by the inviting person, no address without proof of
// the mailbox (security audit 2026-12-09, finding 4).
router.post('/users', denyApiToken, requireTeamAdmin, async (req, res) => {
  const b = req.body || {};
  if (!b.email) return res.status(400).json({ error: 'Email is required' });
  const role = parseRole(b.role, 'member');
  if (role === 'owner' && !actsAsOwner(req)) throw httpError(403, 'Only owners (not via API token) can assign the “owner” role.');
  const overrides = permissions.isFullRole(role) ? null : parseOverrides(b.permissions);
  const email = normalizeEmail(b.email);
  // Find existing accounts regardless of upper/lower case (do not create duplicates)
  const existing = await db.get('SELECT * FROM users WHERE lower(email)=? ORDER BY id LIMIT 1', email);
  if (existing) {
    const member = await db.get('SELECT id FROM company_users WHERE company_id=? AND user_id=?', req.company.id, existing.id);
    if (member) return res.status(409).json({ error: 'User is already a member of this company' });
  } else {
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ error: 'Invalid email address' });
    // Accounts with an admin address are only created by the operator's registration
    if (isAdminEmail(email)) {
      return res.status(403).json({ error: 'This email address is reserved for instance administration and cannot be created here.' });
    }
  }
  const invite = await createInvite(req, { email, role, overrides, newAccount: !existing });
  res.status(202).json({ data: invite });
});

/** Open invitations of the company (team administration). */
router.get('/invites', requireTeamAdmin, async (req, res) => {
  const rows = await db.all(
    `SELECT id, email, role, permissions, created_at, expires_at, (expires_at < now()) AS expired FROM company_invites
     WHERE company_id=? AND accepted_at IS NULL ORDER BY id DESC`,
    req.company.id
  );
  res.json({ data: rows });
});

router.delete('/invites/:id', requireTeamAdmin, async (req, res) => {
  const inv = await db.get('SELECT * FROM company_invites WHERE id=? AND company_id=? AND accepted_at IS NULL', req.params.id, req.company.id);
  if (!inv) return res.status(404).json({ error: 'Invitation not found' });
  await db.run('DELETE FROM company_invites WHERE id=?', inv.id);
  await log(req.company.id, req.user.id, 'company', req.company.id, 'invite_revoked', `Einladung für ${inv.email} widerrufen`);
  res.json({ ok: true });
});

/** Open invitations of a person who may no longer invite for the role end with that right. */
const revokeInvitesBy = (t, companyId, userId) => t.run('DELETE FROM company_invites WHERE company_id=? AND invited_by=? AND accepted_at IS NULL', companyId, userId);

router.put('/users/:userId', requireTeamAdmin, async (req, res) => {
  const b = req.body || {};
  const target = await db.get(
    `SELECT cu.*, u.email FROM company_users cu JOIN users u ON u.id=cu.user_id WHERE cu.company_id=? AND cu.user_id=?`,
    req.company.id,
    req.params.userId
  );
  if (!target) return res.status(404).json({ error: 'Member not found' });
  const isOwnerCaller = actsAsOwner(req);
  if (target.role === 'owner' && !isOwnerCaller) return res.status(400).json({ error: 'The owner can only be changed by an owner' });
  // Admins change only themselves and non-admins – other admins only the owner
  if (target.role === 'admin' && !isOwnerCaller && target.user_id !== req.user.id) {
    throw httpError(403, 'Only the owner can change or remove other administrators.');
  }
  const role = parseRole(b.role, target.role);
  if (role === 'owner' && target.role !== 'owner' && !isOwnerCaller) {
    throw httpError(403, 'Only owners (not via API token) can assign the “owner” role.');
  }
  let overrides = Object.prototype.hasOwnProperty.call(b, 'permissions') ? parseOverrides(b.permissions) : target.permissions || null;
  if (permissions.isFullRole(role)) overrides = null; // owner/admin always have all rights
  await db.tx(async (t) => {
    // Lock the company row: two owners who downgrade each other at the same time never leave the company without one
    await t.get('SELECT id FROM companies WHERE id=? FOR UPDATE', req.company.id);
    if (target.role === 'owner' && role !== 'owner' && (await ownerCount(req.company.id, t)) <= 1) throw httpError(400, 'The last owner cannot be downgraded.');
    await t.run('UPDATE company_users SET role=?, permissions=? WHERE id=?', role, overrides ? JSON.stringify(overrides) : null, target.id);
    if (role !== target.role && role !== 'owner') await revokeInvitesBy(t, req.company.id, target.user_id);
  });
  const changes = [];
  if (role !== target.role) changes.push(`Rolle ${target.role} → ${role}`);
  if (JSON.stringify(overrides || null) !== JSON.stringify(target.permissions || null)) {
    changes.push(`Rechte ${overrides ? JSON.stringify(overrides) : 'Preset'}`);
  }
  await log(req.company.id, req.user.id, 'company', req.company.id, 'user_updated', `${target.email}: ${changes.join(', ') || 'unverändert'}`);
  res.json({ ok: true, data: memberView({ id: Number(req.params.userId), email: target.email, role, permissions: overrides }) });
});

router.delete('/users/:userId', requireTeamAdmin, async (req, res) => {
  const target = await db.get(
    `SELECT cu.*, u.email FROM company_users cu JOIN users u ON u.id=cu.user_id WHERE cu.company_id=? AND cu.user_id=?`,
    req.company.id,
    req.params.userId
  );
  if (!target) return res.status(404).json({ error: 'Member not found' });
  if (target.role === 'owner' && !actsAsOwner(req)) return res.status(400).json({ error: 'The owner cannot be removed' });
  if (target.role === 'admin' && !actsAsOwner(req) && target.user_id !== req.user.id) {
    throw httpError(403, 'Only the owner can change or remove other administrators.');
  }
  await db.tx(async (t) => {
    // Lock the company row: two simultaneous removals never leave the company without an owner
    await t.get('SELECT id FROM companies WHERE id=? FOR UPDATE', req.company.id);
    if (target.role === 'owner') {
      if ((await ownerCount(req.company.id, t)) <= 1) throw httpError(400, 'The last owner cannot be removed.');
    }
    await revokeInvitesBy(t, req.company.id, target.user_id);
    await t.run('DELETE FROM company_users WHERE id=?', target.id);
    await t.run('UPDATE tasks SET assigned_user_id=NULL WHERE company_id=? AND assigned_user_id=?', req.company.id, target.user_id);
    // Remove their API tokens of this company – otherwise they would become valid again if the person is added again
    await t.run('DELETE FROM api_tokens WHERE company_id=? AND user_id=?', req.company.id, target.user_id);
  });
  await log(req.company.id, req.user.id, 'company', req.company.id, 'user_removed', `${target.email} (${target.role}) entfernt`);
  res.json({ ok: true });
});

module.exports = router;
