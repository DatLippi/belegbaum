'use strict';

/**
 * Passwordless ways into the customer portal: invitations (set a password) and sign-in links by email.
 *
 * - Token: 32 random bytes (base64url). `portal_login_tokens` contains only the SHA-256 hash, the
 *   plain text is only in the email (the mail log stores only the subject).
 * - One-time: redeeming sets `used_at` atomically; a new invitation or a new sign-in link
 *   invalidates older open tokens of the same kind.
 * - Validity: invitation 7 days, sign-in link 15 minutes; only with active portal access.
 * - The link base never comes from Host/Origin of an anonymous request (Host header poisoning) but from
 *   `BELEGBAUM_PUBLIC_URL`; `onlinePayments.baseUrl(req)` applies only for signed-in administration users.
 */

const crypto = require('crypto');
const db = require('./db');
const mailer = require('./mailer');
const monitoring = require('./monitoring');
const { log, normalizeEmail } = require('./utils');

const INVITE_DAYS = 7;
const MAGIC_MINUTES = 15;
const TTL_MINUTES = { invite: INVITE_DAYS * 24 * 60, magic: MAGIC_MINUTES };
/** At most one sign-in link per client in this period. */
const MAGIC_COOLDOWN_SECONDS = 120;

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

/** Issue a new token; older open tokens of the same kind are invalidated. Returns the plain text. */
async function issueToken({ companyId, clientId, purpose }) {
  if (!TTL_MINUTES[purpose]) throw new Error(`Unbekannter Token-Zweck: ${purpose}`);
  const token = newToken();
  await db.tx(async (t) => {
    // Sign-in links (valid for a short time) stay valid side by side: requests by third parties for the same address
    // should
    // not invalidate the link that the client is opening right now. Invitations, on the other hand, replace the
    // previous one.
    if (purpose !== 'magic') {
      await t.run('UPDATE portal_login_tokens SET used_at=now() WHERE client_id=? AND purpose=? AND used_at IS NULL', clientId, purpose);
    }
    await t.run(
      `INSERT INTO portal_login_tokens (company_id, client_id, purpose, token_hash, expires_at)
       VALUES (?,?,?,?, now() + make_interval(mins => ?::int))`,
      companyId,
      clientId,
      purpose,
      hashToken(token),
      TTL_MINUTES[purpose]
    );
  });
  return token;
}

/**
 * Load a valid (open, not expired) token together with the client, without using it up.
 * Clients without active portal access count as invalid.
 */
async function findToken(token, purpose) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token) || !TTL_MINUTES[purpose]) return null;
  const row = await db.get(
    `SELECT t.id AS token_id, t.purpose, c.*
     FROM portal_login_tokens t JOIN clients c ON c.id = t.client_id AND c.company_id = t.company_id
     WHERE t.token_hash=? AND t.purpose=? AND t.used_at IS NULL AND t.expires_at > now() AND c.portal_enabled`,
    hashToken(token),
    purpose
  );
  if (!row) return null;
  const { token_id: tokenId, purpose: p, ...client } = row;
  return { tokenId, purpose: p, client };
}

/** Use up a token atomically; `false` if it has been redeemed or has expired in the meantime. */
async function consumeToken(tokenId) {
  const row = await db.get(
    'UPDATE portal_login_tokens SET used_at=now() WHERE id=? AND used_at IS NULL AND expires_at > now() RETURNING id',
    tokenId
  );
  return !!row;
}

/** Invalidate all open tokens of a client (e.g. when portal access is disabled). */
async function revokeTokens(clientId) {
  await db.run('UPDATE portal_login_tokens SET used_at=now() WHERE client_id=? AND used_at IS NULL', clientId);
}

/** Configured public base URL (without a trailing slash) or ''. */
function configuredBaseUrl() {
  const url = String(process.env.BELEGBAUM_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(url)) return '';
  if (process.env.NODE_ENV === 'production' && !url.startsWith('https://')) return '';
  return url;
}

/**
 * Base URL for links in portal mails. Without `req` (anonymous request) never from Host/Origin, only from
 * `BELEGBAUM_PUBLIC_URL` – outside production `http://localhost:<PORT>` as a substitute.
 */
function portalBaseUrl(req = null) {
  const configured = configuredBaseUrl();
  if (configured) return configured;
  if (req) return require('./onlinePayments').baseUrl(req);
  if (process.env.NODE_ENV === 'production') return '';
  return `http://localhost:${Number(process.env.PORT) || 3000}`;
}

/** Send a portal mail (invitation/sign-in link) in the language of the company. */
async function sendPortalMail(company, client, kind, link) {
  const tpl = await mailer.getTemplate(company.id, kind, company.locale);
  const ctx = mailer.buildContext(
    company,
    { name: client.name, email: client.email, contact_name: client.contact_name },
    { link, valid_days: INVITE_DAYS, valid_minutes: MAGIC_MINUTES },
    { kind: 'portal' }
  );
  const subject = mailer.render(tpl.subject, ctx);
  let text = mailer.render(tpl.body, ctx);
  // Custom templates without {{portal.link}} would be useless – append the link then.
  if (!text.includes(link)) text += `\n\n${link}`;
  const safeLink = mailer.escapeHtml(link);
  const html = mailer.escapeHtml(text).replace(/\r?\n/g, '<br>').split(safeLink).join(`<a href="${safeLink}">${safeLink}</a>`);
  return mailer.sendMail(company, { to: client.email, subject, text, html, entity: 'client', entityId: client.id });
}

/** Issue and send an invitation (administration). Returns the result of `sendMail`. */
async function sendInvite(req, company, client) {
  const base = portalBaseUrl(req);
  const token = await issueToken({ companyId: company.id, clientId: client.id, purpose: 'invite' });
  return sendPortalMail(company, client, 'portal_invite', `${base}/#/portal/invite/${token}`);
}

/** Sign-in links for all active portal accesses with this email (one link per company). */
async function processMagicLinkRequest(email) {
  const addr = normalizeEmail(email);
  if (!addr || addr.length > 254 || !addr.includes('@')) return 0;
  // At most one client per company (a tenant cannot fill the list with duplicates and push out clients of other
  // companies); prefers companies in which the address signed in most recently
  const clients = await db.all(
    `SELECT * FROM (
       SELECT DISTINCT ON (company_id) * FROM clients WHERE lower(email)=? AND portal_enabled ORDER BY company_id, id
     ) c ORDER BY (SELECT max(created_at) FROM portal_login_tokens t WHERE t.client_id=c.id AND t.used_at IS NOT NULL) DESC NULLS LAST, company_id
     LIMIT 20`,
    addr
  );
  const base = portalBaseUrl();
  // Send in parallel: a slow or hanging company SMTP server does not hold up the links of other companies
  const results = await Promise.allSettled(
    clients.map(async (client) => {
      const recent = await db.get(
        `SELECT id FROM portal_login_tokens WHERE client_id=? AND purpose='magic'
         AND created_at > now() - make_interval(secs => ?::int) LIMIT 1`,
        client.id,
        MAGIC_COOLDOWN_SECONDS
      );
      if (recent) return false;
      if (!base) throw new Error('BELEGBAUM_PUBLIC_URL fehlt – Anmeldelinks für das Kundenportal können nicht versendet werden.');
      const company = await db.get('SELECT * FROM companies WHERE id=?', client.company_id);
      const token = await issueToken({ companyId: company.id, clientId: client.id, purpose: 'magic' });
      const result = await sendPortalMail(company, client, 'portal_magic_link', `${base}/#/portal/magic/${token}`);
      await log(company.id, null, 'client', client.id, 'portal_magic_link', `Anmeldelink für das Kundenportal angefordert (${result.status})`);
      return true;
    })
  );
  const failed = results.find((r) => r.status === 'rejected');
  if (failed && failed.status === 'rejected') throw failed.reason;
  const sent = results.filter((r) => r.status === 'fulfilled' && r.value).length;
  return sent;
}

const pending = new Set();

/**
 * Process a sign-in link request in the background: the HTTP response is thus equally fast for known and
 * unknown email addresses (no account enumeration via response times).
 */
function requestMagicLink(email) {
  const job = processMagicLinkRequest(email)
    .catch((err) => {
      monitoring.captureError(err, { source: 'portal-magic-link' });
      return 0;
    })
    .finally(() => pending.delete(job));
  pending.add(job);
  return job;
}

/** Waits until all running sign-in link requests have been processed (for tests). */
async function settled() {
  while (pending.size) await Promise.all([...pending]);
}

module.exports = {
  INVITE_DAYS,
  MAGIC_MINUTES,
  MAGIC_COOLDOWN_SECONDS,
  hashToken,
  normalizeEmail,
  issueToken,
  findToken,
  consumeToken,
  revokeTokens,
  portalBaseUrl,
  sendPortalMail,
  sendInvite,
  requestMagicLink,
  settled,
};
