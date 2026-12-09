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
  // Nur-Lese-Benutzer (Rolle in der aktuellen Firma) legen keine neuen Firmen an
  if (req.companyRole === 'viewer') return res.status(403).json({ error: 'Nur-Lese-Zugriff: Neue Firmen können Sie nicht anlegen.' });
  if (req.apiTokenScopes && !req.can('admin', 'write')) return res.status(403).json({ error: 'Keine Berechtigung: Dieser API-Token darf keine Firmen anlegen.' });
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Firmenname ist erforderlich' });
  if (typeof b.name !== 'string' || b.name.length > 200 || (b.currency !== undefined && !/^[A-Za-z]{3}$/.test(String(b.currency)))) {
    return res.status(400).json({ error: 'Ungültige Angaben' });
  }
  // Begrenzung gegen massenhaftes Anlegen über ein Konto
  const own = await db.get("SELECT COUNT(*)::int AS n FROM company_users WHERE user_id=? AND role='owner'", req.user.id);
  if (own.n >= 50) return res.status(400).json({ error: 'Höchstens 50 eigene Firmen je Konto' });
  const company = await db.tx(async (t) => {
    const info = await t.run(
      `INSERT INTO companies (user_id, name, email, currency, invoice_terms, invoice_footer) VALUES (?,?,?,?,?,?)`,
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
  if (!role) return res.status(403).json({ error: 'Kein Zugriff auf diese Firma' });
  setCookie(res, COMPANY_COOKIE, String(req.params.id), COMPANY_COOKIE_AGE);
  res.json({ ok: true, company_id: Number(req.params.id) });
});

/* ------------------------------ Team ------------------------------ */
// Team-Verwaltung ist Owner/Admin vorbehalten (API-Tokens mit der Rolle ihres Erstellers).
// Grenzen: nur Owner (nie per API-Token) vergeben/ändern/entfernen Owner; der letzte Owner bleibt erhalten.

/** Owner-Rechte bei der Team-Verwaltung: angemeldeter Owner, nie ein API-Token. */
const actsAsOwner = (req) => req.companyRole === 'owner' && !req.viaApiToken;

// Zusätzlich das Modul „Verwaltung“ – begrenzt eingeschränkte API-Tokens (Owner/Admin haben es ohnehin)
const requireTeamAdmin = (req, res, next) =>
  permissions.isFullRole(req.companyRole) && req.can('admin', 'write')
    ? next()
    : res.status(403).json({ error: 'Keine Berechtigung: Team-Verwaltung nur für Eigentümer und Administratoren.' });

function parseRole(value, fallback) {
  const role = value === undefined || value === null || value === '' ? fallback : String(value);
  if (!permissions.ROLES.includes(role)) {
    throw httpError(400, `Ungültige Rolle: ${role} (erlaubt: ${permissions.ROLES.join(', ')})`);
  }
  return role;
}

function parseOverrides(value) {
  const r = permissions.validateOverrides(value);
  if (r.error) throw httpError(400, r.error);
  return r.value;
}

async function ownerCount(companyId) {
  return Number((await db.get("SELECT COUNT(*) AS n FROM company_users WHERE company_id=? AND role='owner'", companyId)).n);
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
  // E-Mail-Adressen und Rechte sehen nur Eigentümer/Administratoren; übrige Mitglieder nur Name und Rolle.
  const full = permissions.isFullRole(req.companyRole) && req.can('admin', 'read');
  res.json({
    data: full ? rows.map(memberView) : rows.map((r) => ({ id: r.id, name: r.name, role: r.role, created_at: r.created_at })),
    roles: permissions.ROLES.map((r) => ({ id: r, label: permissions.ROLE_LABEL[r], hint: permissions.ROLE_HINT[r], preset: permissions.PRESETS[r] })),
    modules: permissions.MODULES,
  });
});

// Mitglieder einladen nur in einer echten Sitzung (Kontoaktion, nie per API-Token). Jede Adresse wird eingeladen:
// Bestehende Konten nehmen die Einladung selbst an (sonst könnten fremde Firmen Konten kapern), neue Adressen legen
// ihr Konto über den Link selbst an – kein vom Einladenden gewähltes Passwort, keine Adresse ohne Postfach-Nachweis
// (Security-Audit 2026-12-09, Befund 4).
router.post('/users', denyApiToken, requireTeamAdmin, async (req, res) => {
  const b = req.body || {};
  if (!b.email) return res.status(400).json({ error: 'E-Mail ist erforderlich' });
  const role = parseRole(b.role, 'member');
  if (role === 'owner' && !actsAsOwner(req)) throw httpError(403, 'Nur Eigentümer (nicht per API-Token) können die Rolle „Eigentümer“ vergeben.');
  const overrides = permissions.isFullRole(role) ? null : parseOverrides(b.permissions);
  const email = normalizeEmail(b.email);
  // Bestehende Konten unabhängig von der Groß-/Kleinschreibung finden (keine Dubletten anlegen)
  const existing = await db.get('SELECT * FROM users WHERE lower(email)=? ORDER BY id LIMIT 1', email);
  if (existing) {
    const member = await db.get('SELECT id FROM company_users WHERE company_id=? AND user_id=?', req.company.id, existing.id);
    if (member) return res.status(409).json({ error: 'Benutzer ist bereits Mitglied dieser Firma' });
  } else {
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
    // Konten mit Admin-Adresse entstehen nur per Registrierung durch den Betreiber
    if (isAdminEmail(email)) {
      return res.status(403).json({ error: 'Diese E-Mail-Adresse ist für die Instanz-Administration reserviert und kann hier nicht angelegt werden.' });
    }
  }
  const invite = await createInvite(req, { email, role, overrides, newAccount: !existing });
  res.status(202).json({ data: invite });
});

/** Offene Einladungen der Firma (Team-Verwaltung). */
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
  if (!inv) return res.status(404).json({ error: 'Einladung nicht gefunden' });
  await db.run('DELETE FROM company_invites WHERE id=?', inv.id);
  await log(req.company.id, req.user.id, 'company', req.company.id, 'invite_revoked', `Einladung für ${inv.email} widerrufen`);
  res.json({ ok: true });
});

router.put('/users/:userId', requireTeamAdmin, async (req, res) => {
  const b = req.body || {};
  const target = await db.get(
    `SELECT cu.*, u.email FROM company_users cu JOIN users u ON u.id=cu.user_id WHERE cu.company_id=? AND cu.user_id=?`,
    req.company.id,
    req.params.userId
  );
  if (!target) return res.status(404).json({ error: 'Mitglied nicht gefunden' });
  const isOwnerCaller = actsAsOwner(req);
  if (target.role === 'owner' && !isOwnerCaller) return res.status(400).json({ error: 'Der Eigentümer kann nur von einem Eigentümer geändert werden' });
  // Admins ändern nur sich selbst und Nicht-Admins – andere Admins nur der Eigentümer
  if (target.role === 'admin' && !isOwnerCaller && target.user_id !== req.user.id) {
    throw httpError(403, 'Andere Administratoren kann nur der Eigentümer ändern oder entfernen.');
  }
  const role = parseRole(b.role, target.role);
  if (role === 'owner' && target.role !== 'owner' && !isOwnerCaller) {
    throw httpError(403, 'Nur Eigentümer (nicht per API-Token) können die Rolle „Eigentümer“ vergeben.');
  }
  if (target.role === 'owner' && role !== 'owner' && (await ownerCount(req.company.id)) <= 1) {
    return res.status(400).json({ error: 'Der letzte Eigentümer kann nicht herabgestuft werden.' });
  }
  let overrides = Object.prototype.hasOwnProperty.call(b, 'permissions') ? parseOverrides(b.permissions) : target.permissions || null;
  if (permissions.isFullRole(role)) overrides = null; // Owner/Admin haben immer alle Rechte
  await db.run('UPDATE company_users SET role=?, permissions=? WHERE id=?', role, overrides ? JSON.stringify(overrides) : null, target.id);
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
  if (!target) return res.status(404).json({ error: 'Mitglied nicht gefunden' });
  if (target.role === 'owner' && !actsAsOwner(req)) return res.status(400).json({ error: 'Der Eigentümer kann nicht entfernt werden' });
  if (target.role === 'admin' && !actsAsOwner(req) && target.user_id !== req.user.id) {
    throw httpError(403, 'Andere Administratoren kann nur der Eigentümer ändern oder entfernen.');
  }
  await db.tx(async (t) => {
    // Firmenzeile sperren: zwei gleichzeitige Entfernungen lassen die Firma nie ohne Eigentümer zurück
    await t.get('SELECT id FROM companies WHERE id=? FOR UPDATE', req.company.id);
    if (target.role === 'owner') {
      const owners = await t.get("SELECT COUNT(*)::int AS n FROM company_users WHERE company_id=? AND role='owner'", req.company.id);
      if (owners.n <= 1) throw httpError(400, 'Der letzte Eigentümer kann nicht entfernt werden.');
    }
    await t.run('DELETE FROM company_users WHERE id=?', target.id);
    await t.run('UPDATE tasks SET assigned_user_id=NULL WHERE company_id=? AND assigned_user_id=?', req.company.id, target.user_id);
    // Seine API-Tokens dieser Firma entfernen – sonst würden sie bei einer erneuten Aufnahme wieder gültig
    await t.run('DELETE FROM api_tokens WHERE company_id=? AND user_id=?', req.company.id, target.user_id);
  });
  await log(req.company.id, req.user.id, 'company', req.company.id, 'user_removed', `${target.email} (${target.role}) entfernt`);
  res.json({ ok: true });
});

module.exports = router;
