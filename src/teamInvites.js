'use strict';

/**
 * Team invitations: nobody becomes a member of a company directly, every address is invited.
 * - Existing account: only someone who has the link (token, stored as SHA-256) AND is signed in with exactly the
 *   invited address can accept – even without a company of their own (`requireSession`).
 * - New address: whoever has the link creates the account themselves with it (`registerViaInvite`, own password). The
 *   link is the proof that the person has the mailbox; that is why the inviting person does not get to see it when mail
 *   confirmation is active (`verificationRequired`), otherwise they could occupy other people's addresses
 *   (security audit 2026-12-09, finding 4).
 * One-time, limited in time, revocable.
 */
const crypto = require('crypto');
const db = require('./db');
const mailer = require('./mailer');
const permissions = require('./permissions');
const { sha256, hashPassword, isAdminEmail, MIN_PASSWORD, weakPassword } = require('./auth');
const accountVerify = require('./accountVerify');
const { portalBaseUrl } = require('./portalLogin');
const { log, normalizeEmail } = require('./utils');

/** Validity of an invitation in days. */
const INVITE_DAYS = 7;
const { httpError } = require('./errorHandler');

/** Role names in English invitations (the German ones are in permissions.ROLE_LABEL). */
const ROLE_LABEL_EN = { owner: 'Owner', admin: 'Administrator', member: 'Member', accountant: 'Accounting', viewer: 'Read only' };

/**
 * Create an invitation (replaces open invitations of the same address) and send it by mail: first via the company's
 * mail sending; if nothing went out there (none set up, error, offline mode) and the instance has a mail server
 * (`BELEGBAUM_SMTP_HOST`), as a system mail. The inviting person gets the link too, to pass it on themselves without
 * mail – except for a new address with active mail confirmation (`link_withheld`): then it goes only to the
 * address, and only as a system mail.
 * @param {any} req request of the team administration (req.company, req.user)
 * @param {{ email: string, role: string, overrides: Record<string, string> | null, newAccount?: boolean }} invite
 */
async function createInvite(req, { email, role, overrides, newAccount = false }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
  const info = await db.tx(async (t) => {
    // Same lock as a change of roles or a removal: the invitation of a person who loses the right at this moment must not outlive it
    await t.get('SELECT id FROM companies WHERE id=? FOR UPDATE', req.company.id);
    const members = await t.all('SELECT user_id, role FROM company_users WHERE company_id=?', req.company.id);
    const own = members.find((m) => m.user_id === req.user.id);
    // Companies from old data can be without any member; their owner has no role there
    if (members.length && !(own && (own.role === 'owner' || (own.role === 'admin' && role !== 'owner')))) {
      throw httpError(403, 'Not permitted: team management is only for owners and administrators.');
    }
    await t.run('DELETE FROM company_invites WHERE company_id=? AND email=? AND accepted_at IS NULL', req.company.id, email);
    return t.run(
      'INSERT INTO company_invites (company_id, email, role, permissions, token_hash, invited_by, expires_at) VALUES (?,?,?,?,?,?,?)',
      req.company.id,
      email,
      role,
      overrides ? JSON.stringify(overrides) : null,
      sha256(token),
      req.user.id,
      expires
    );
  });
  const base = portalBaseUrl(req);
  const link = base ? `${base}/#/invite/${token}` : '';
  const withhold = newAccount && accountVerify.verificationRequired();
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
        ? `Lege über diesen Link dein Konto an und tritt dem Team bei (gültig ${INVITE_DAYS} Tage):`
        : `Melde dich an und nimm die Einladung hier an (gültig ${INVITE_DAYS} Tage):`;
    const text = en
      ? `${inviter} invites you to the team of “${req.company.name}” in Belegbaum (role: ${roleLabel}).\n\n` +
        `${step}\n${link}\n\n` +
        'If you did not expect this invitation, you can ignore this message.'
      : `${inviter} lädt dich in das Team von „${req.company.name}“ in Belegbaum ein (Rolle: ${roleLabel}).\n\n` +
        `${step}\n${link}\n\n` +
        'Wenn du diese Einladung nicht erwartet hast, kannst du die Nachricht ignorieren.';
    const subject = en ? `Invitation to the team of ${req.company.name}` : `Einladung ins Team von ${req.company.name}`;
    // The company runs its own mail server and could read a withheld link there: such a link goes only through the instance
    if (!withhold) {
      const sent = await mailer.sendMail(req.company, { to: email, subject, text, entity: 'company', entityId: req.company.id });
      mailed = sent.status === 'sent';
    }
    if (!mailed && (accountVerify.systemMailConfigured() || withhold)) {
      // Withheld, or nothing went out via the company's mail sending (none set up, error or offline mode):
      // deliver via the mail server of the instance – for new and existing accounts. Without a mail server a
      // withheld link ends up only in the log (development with BELEGBAUM_REGISTRATION_VERIFY=1).
      mailed = (await accountVerify.sendSystemMail({ to: email, subject, text })).status === 'sent';
    }
  }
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

/** Open, valid invitation for the token (throws 404/410). */
async function openInvite(token) {
  const inv =
    typeof token === 'string' && token.length >= 20 && token.length <= 100
      ? await db.get(
          'SELECT i.*, c.name AS company_name FROM company_invites i JOIN companies c ON c.id=i.company_id WHERE i.token_hash=?',
          sha256(token)
        )
      : null;
  if (!inv || inv.accepted_at) throw httpError(404, 'Invitation not found or already accepted');
  if (new Date(inv.expires_at) < new Date()) throw httpError(410, 'The invitation has expired – please request a new one.');
  return inv;
}

/**
 * Preview without sign-in (acceptance page): company, role, invited address and whether an account exists for it –
 * only for someone who has the link.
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
 * Create an account through an invitation: address from the invitation (confirmed by the link), password and name from
 * the invited person, membership in exactly one step. Without a company of its own, as in direct creation earlier.
 * @param {unknown} token
 * @param {{ password: unknown, name?: unknown, locale?: string }} input  locale: interface language when accepting
 *   (de/en)
 */
async function registerViaInvite(token, { password, name, locale }) {
  const inv = await openInvite(token);
  if (isAdminEmail(inv.email)) {
    throw httpError(403, 'This email address is reserved for instance administration and cannot be created here.');
  }
  const pw = String(password || '');
  if (pw.length < MIN_PASSWORD) throw httpError(400, `Password must have at least ${MIN_PASSWORD} characters`);
  const weak = weakPassword(pw, { email: inv.email });
  if (weak) throw httpError(400, weak);
  const displayName = String(name || '').trim().slice(0, 200);
  const passwordHash = await hashPassword(pw);
  const user = await db.tx(async (t) => {
    const exists = await t.get('SELECT id FROM users WHERE lower(email)=?', inv.email);
    if (exists) throw httpError(409, 'An account already exists for this address. Please sign in and accept the invitation.');
    const claimed = await t.run('UPDATE company_invites SET accepted_at=now() WHERE id=? AND accepted_at IS NULL', inv.id);
    if (!claimed.changes) throw httpError(404, 'Invitation not found or already accepted');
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
 * Load the invitation for the token and check it for the signed-in user (throws 404/410/403).
 * @param {{ email: string }} user
 * @param {unknown} token
 */
async function inviteFor(user, token) {
  const inv = await openInvite(token);
  if (normalizeEmail(user.email) !== inv.email) {
    throw httpError(403, 'This invitation is for a different email address. Please sign in with the invited account.');
  }
  return inv;
}

/** Short info for the acceptance page. */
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

/** Accept an invitation: create the membership, exactly once (even with parallel requests). */
async function acceptInvite(user, token) {
  const inv = await inviteFor(user, token);
  await db.tx(async (t) => {
    const claimed = await t.run('UPDATE company_invites SET accepted_at=now(), accepted_by=? WHERE id=? AND accepted_at IS NULL', user.id, inv.id);
    if (!claimed.changes) throw httpError(404, 'Invitation not found or already accepted');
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
