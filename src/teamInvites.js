'use strict';

/**
 * Team-Einladungen: Niemand wird direkt Mitglied einer Firma, jede Adresse wird eingeladen.
 * - Bestehendes Konto: Annehmen kann nur, wer den Link (Token, gespeichert als SHA-256) hat UND mit genau der
 *   eingeladenen Adresse angemeldet ist – auch ohne eigene Firma (`requireSession`).
 * - Neue Adresse: Wer den Link hat, legt damit das Konto selbst an (`registerViaInvite`, eigenes Passwort). Der Link
 *   ist der Nachweis, dass die Person das Postfach hat; deshalb bekommt ihn der Einladende bei aktiver
 *   Mail-Bestätigung (`verificationRequired`) nicht zu sehen, sonst könnte er fremde Adressen belegen
 *   (Security-Audit 2026-12-09, Befund 4).
 * Einmalig, befristet, widerrufbar.
 */
const crypto = require('crypto');
const db = require('./db');
const mailer = require('./mailer');
const permissions = require('./permissions');
const { sha256, hashPassword, isAdminEmail, MIN_PASSWORD, weakPassword } = require('./auth');
const accountVerify = require('./accountVerify');
const { portalBaseUrl } = require('./portalLogin');
const { log, normalizeEmail } = require('./utils');

/** Gültigkeit einer Einladung in Tagen. */
const INVITE_DAYS = 7;
const { httpError } = require('./errorHandler');

/** Rollennamen in englischen Einladungen (die deutschen stehen in permissions.ROLE_LABEL). */
const ROLE_LABEL_EN = { owner: 'Owner', admin: 'Administrator', member: 'Member', accountant: 'Accounting', viewer: 'Read only' };

/**
 * Einladung anlegen (ersetzt offene Einladungen derselben Adresse) und per Mail versenden: zuerst über den
 * Mailversand der Firma; ging dort nichts raus (keiner eingerichtet, Fehler, Offline-Betrieb) und hat die Instanz einen
 * Mailserver (`BELEGBAUM_SMTP_HOST`), als Systemmail. Den Link bekommt auch der Einladende, um ihn ohne Mailversand
 * selbst weiterzugeben – außer bei einer neuen Adresse mit aktiver Mail-Bestätigung (`link_withheld`): Dann geht er
 * nur an die Adresse.
 * @param {any} req Anfrage der Team-Verwaltung (req.company, req.user)
 * @param {{ email: string, role: string, overrides: Record<string, string> | null, newAccount?: boolean }} invite
 */
async function createInvite(req, { email, role, overrides, newAccount = false }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
  await db.run('DELETE FROM company_invites WHERE company_id=? AND email=? AND accepted_at IS NULL', req.company.id, email);
  const info = await db.run(
    'INSERT INTO company_invites (company_id, email, role, permissions, token_hash, invited_by, expires_at) VALUES (?,?,?,?,?,?,?)',
    req.company.id,
    email,
    role,
    overrides ? JSON.stringify(overrides) : null,
    sha256(token),
    req.user.id,
    expires
  );
  const base = portalBaseUrl(req);
  const link = base ? `${base}/#/invite/${token}` : '';
  let mailed = false;
  if (link) {
    const inviter = req.user.name || req.user.email;
    const en = require('./errorMessages').errorLocale(req) === 'en';
    const roleLabel = (en ? ROLE_LABEL_EN[role] : permissions.ROLE_LABEL[role]) || role;
    const step = en
      ? newAccount
        ? `Use this link to create your account and join the team (valid for ${INVITE_DAYS} days):`
        : `Sign in and accept the invitation here (valid for ${INVITE_DAYS} days):`
      : newAccount
        ? `Legen Sie über diesen Link Ihr Konto an und treten Sie dem Team bei (gültig ${INVITE_DAYS} Tage):`
        : `Melden Sie sich an und nehmen Sie die Einladung hier an (gültig ${INVITE_DAYS} Tage):`;
    const text = en
      ? `${inviter} invites you to the team of “${req.company.name}” in Belegbaum (role: ${roleLabel}).\n\n` +
        `${step}\n${link}\n\n` +
        'If you did not expect this invitation, you can ignore this message.'
      : `${inviter} lädt Sie in das Team von „${req.company.name}“ in Belegbaum ein (Rolle: ${roleLabel}).\n\n` +
        `${step}\n${link}\n\n` +
        'Wenn Sie diese Einladung nicht erwartet haben, können Sie die Nachricht ignorieren.';
    const subject = en ? `Invitation to the team of ${req.company.name}` : `Einladung ins Team von ${req.company.name}`;
    const sent = await mailer.sendMail(req.company, { to: email, subject, text, entity: 'company', entityId: req.company.id });
    mailed = sent.status === 'sent';
    const withheld = newAccount && accountVerify.verificationRequired();
    if (!mailed && (accountVerify.systemMailConfigured() || withheld)) {
      // Über den Mailversand der Firma ging nichts raus (keiner eingerichtet, Fehler oder Offline-Betrieb):
      // über den Mailserver der Instanz zustellen – für neue und bestehende Konten. Ohne Mailserver landet ein
      // zurückgehaltener Link nur im Log (Entwicklung mit BELEGBAUM_REGISTRATION_VERIFY=1).
      mailed = (await accountVerify.sendSystemMail({ to: email, subject, text })).status === 'sent';
    }
  }
  const withhold = newAccount && accountVerify.verificationRequired();
  await log(
    req.company.id,
    req.user.id,
    'company',
    req.company.id,
    'user_invited',
    `${email} als ${role} eingeladen${overrides ? ` (Rechte: ${JSON.stringify(overrides)})` : ''}`
  );
  return {
    invited: true,
    id: info.lastInsertRowid,
    email,
    role,
    permissions: overrides,
    expires_at: expires.toISOString(),
    new_account: newAccount,
    mailed,
    link: withhold ? '' : link,
    link_withheld: withhold,
  };
}

/** Offene, gültige Einladung zum Token (wirft 404/410). */
async function openInvite(token) {
  const inv =
    typeof token === 'string' && token.length >= 20 && token.length <= 100
      ? await db.get(
          'SELECT i.*, c.name AS company_name FROM company_invites i JOIN companies c ON c.id=i.company_id WHERE i.token_hash=?',
          sha256(token)
        )
      : null;
  if (!inv || inv.accepted_at) throw httpError(404, 'Einladung nicht gefunden oder bereits angenommen');
  if (new Date(inv.expires_at) < new Date()) throw httpError(410, 'Die Einladung ist abgelaufen – bitte eine neue anfordern.');
  return inv;
}

/**
 * Vorschau ohne Anmeldung (Annahme-Seite): Firma, Rolle, eingeladene Adresse und ob es dafür schon ein Konto gibt –
 * nur für den, der den Link hat.
 */
async function invitePreview(token) {
  const inv = await openInvite(token);
  const existing = await db.get('SELECT id FROM users WHERE lower(email)=?', inv.email);
  return {
    company_name: inv.company_name,
    role: inv.role,
    role_label: permissions.ROLE_LABEL[inv.role] || inv.role,
    email: inv.email,
    account_exists: !!existing,
    expires_at: inv.expires_at,
  };
}

/**
 * Konto über eine Einladung anlegen: Adresse aus der Einladung (per Link bestätigt), Passwort und Name von der
 * eingeladenen Person, Mitgliedschaft in genau einem Schritt. Ohne eigene Firma, wie früher beim direkten Anlegen.
 * @param {unknown} token
 * @param {{ password: unknown, name?: unknown, locale?: string }} input  locale: Oberflächensprache beim Annehmen (de/en)
 */
async function registerViaInvite(token, { password, name, locale }) {
  const inv = await openInvite(token);
  if (isAdminEmail(inv.email)) {
    throw httpError(403, 'Diese E-Mail-Adresse ist für die Instanz-Administration reserviert und kann hier nicht angelegt werden.');
  }
  const pw = String(password || '');
  if (pw.length < MIN_PASSWORD) throw httpError(400, `Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben`);
  const weak = weakPassword(pw, { email: inv.email });
  if (weak) throw httpError(400, weak);
  const displayName = String(name || '').trim().slice(0, 200);
  const passwordHash = await hashPassword(pw);
  const user = await db.tx(async (t) => {
    const exists = await t.get('SELECT id FROM users WHERE lower(email)=?', inv.email);
    if (exists) throw httpError(409, 'Für diese Adresse gibt es schon ein Konto. Bitte anmelden und die Einladung annehmen.');
    const claimed = await t.run('UPDATE company_invites SET accepted_at=now() WHERE id=? AND accepted_at IS NULL', inv.id);
    if (!claimed.changes) throw httpError(404, 'Einladung nicht gefunden oder bereits angenommen');
    const info = await t.run(
      'INSERT INTO users (email, password_hash, name, locale, email_verified_at) VALUES (?,?,?,?,now())',
      inv.email,
      passwordHash,
      displayName,
      locale === 'en' ? 'en' : 'de'
    );
    await t.run('UPDATE company_invites SET accepted_by=? WHERE id=?', info.lastInsertRowid, inv.id);
    await t.run(
      'INSERT INTO company_users (company_id, user_id, role, permissions) VALUES (?,?,?,?)',
      inv.company_id,
      info.lastInsertRowid,
      inv.role,
      inv.permissions ? JSON.stringify(inv.permissions) : null
    );
    return t.get('SELECT * FROM users WHERE id=?', info.lastInsertRowid);
  });
  await log(inv.company_id, user.id, 'company', inv.company_id, 'user_added', `${inv.email} hat per Einladung ein Konto angelegt (${inv.role})`);
  return { user, company_id: inv.company_id, company_name: inv.company_name, role: inv.role };
}

/**
 * Einladung zum Token laden und für den angemeldeten Benutzer prüfen (wirft 404/410/403).
 * @param {{ email: string }} user
 * @param {unknown} token
 */
async function inviteFor(user, token) {
  const inv = await openInvite(token);
  if (normalizeEmail(user.email) !== inv.email) {
    throw httpError(403, 'Diese Einladung gilt für eine andere E-Mail-Adresse. Bitte mit dem eingeladenen Konto anmelden.');
  }
  return inv;
}

/** Kurzinfo für die Annahme-Seite. */
async function inviteInfo(user, token) {
  const inv = await inviteFor(user, token);
  return {
    company_id: inv.company_id,
    company_name: inv.company_name,
    role: inv.role,
    role_label: permissions.ROLE_LABEL[inv.role] || inv.role,
    expires_at: inv.expires_at,
  };
}

/** Einladung annehmen: Mitgliedschaft anlegen, genau einmal (auch bei parallelen Anfragen). */
async function acceptInvite(user, token) {
  const inv = await inviteFor(user, token);
  await db.tx(async (t) => {
    const claimed = await t.run('UPDATE company_invites SET accepted_at=now(), accepted_by=? WHERE id=? AND accepted_at IS NULL', user.id, inv.id);
    if (!claimed.changes) throw httpError(404, 'Einladung nicht gefunden oder bereits angenommen');
    await t.run(
      `INSERT INTO company_users (company_id, user_id, role, permissions) VALUES (?,?,?,?)
       ON CONFLICT (company_id, user_id) DO NOTHING`,
      inv.company_id,
      user.id,
      inv.role,
      inv.permissions ? JSON.stringify(inv.permissions) : null
    );
  });
  await log(inv.company_id, user.id, 'company', inv.company_id, 'user_added', `${inv.email} hat die Einladung als ${inv.role} angenommen`);
  return { company_id: inv.company_id, company_name: inv.company_name, role: inv.role };
}

module.exports = { INVITE_DAYS, createInvite, inviteInfo, acceptInvite, invitePreview, registerViaInvite };
