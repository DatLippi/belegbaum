'use strict';

/**
 * Passwortlose Wege ins Kundenportal: Einladungen (Passwort festlegen) und Anmeldelinks per E-Mail.
 *
 * - Token: 32 Byte Zufall (base64url). In `portal_login_tokens` steht nur der SHA-256-Hash, der
 *   Klartext ausschließlich in der E-Mail (das Mail-Protokoll speichert nur den Betreff).
 * - Einmalig: Einlösen setzt `used_at` atomar; eine neue Einladung bzw. ein neuer Anmeldelink
 *   entwertet ältere offene Token derselben Art.
 * - Gültigkeit: Einladung 7 Tage, Anmeldelink 15 Minuten; nur bei aktivem Portalzugang.
 * - Link-Basis nie aus Host/Origin einer anonymen Anfrage (Host-Header-Poisoning), sondern aus
 *   `BELEGBAUM_PUBLIC_URL`; nur bei angemeldeten Verwaltungsbenutzern greift `onlinePayments.baseUrl(req)`.
 */

const crypto = require('crypto');
const db = require('./db');
const mailer = require('./mailer');
const monitoring = require('./monitoring');
const { log, normalizeEmail } = require('./utils');

const INVITE_DAYS = 7;
const MAGIC_MINUTES = 15;
const TTL_MINUTES = { invite: INVITE_DAYS * 24 * 60, magic: MAGIC_MINUTES };
/** Höchstens ein Anmeldelink je Kunde in diesem Zeitraum. */
const MAGIC_COOLDOWN_SECONDS = 120;

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

/** Neues Token ausstellen; ältere offene Token derselben Art werden entwertet. Liefert den Klartext. */
async function issueToken({ companyId, clientId, purpose }) {
  if (!TTL_MINUTES[purpose]) throw new Error(`Unbekannter Token-Zweck: ${purpose}`);
  const token = newToken();
  await db.tx(async (t) => {
    // Anmeldelinks (kurz gültig) bleiben nebeneinander gültig: Anfragen Dritter für dieselbe Adresse sollen den Link,
    // den der Kunde gerade öffnet, nicht entwerten. Einladungen ersetzen dagegen die vorherige.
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
 * Gültiges (offenes, nicht abgelaufenes) Token samt Kunde laden, ohne es zu verbrauchen.
 * Kunden ohne aktiven Portalzugang gelten als ungültig.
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

/** Token atomar verbrauchen; `false`, wenn es inzwischen eingelöst oder abgelaufen ist. */
async function consumeToken(tokenId) {
  const row = await db.get(
    'UPDATE portal_login_tokens SET used_at=now() WHERE id=? AND used_at IS NULL AND expires_at > now() RETURNING id',
    tokenId
  );
  return !!row;
}

/** Alle offenen Token eines Kunden entwerten (z. B. beim Deaktivieren des Portalzugangs). */
async function revokeTokens(clientId) {
  await db.run('UPDATE portal_login_tokens SET used_at=now() WHERE client_id=? AND used_at IS NULL', clientId);
}

/** Konfigurierte öffentliche Basis-URL (ohne abschließenden Schrägstrich) oder ''. */
function configuredBaseUrl() {
  const url = String(process.env.BELEGBAUM_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(url)) return '';
  if (process.env.NODE_ENV === 'production' && !url.startsWith('https://')) return '';
  return url;
}

/**
 * Basis-URL für Links in Portal-Mails. Ohne `req` (anonyme Anfrage) nie aus Host/Origin, sondern nur aus
 * `BELEGBAUM_PUBLIC_URL` – außerhalb der Produktion ersatzweise `http://localhost:<PORT>`.
 */
function portalBaseUrl(req = null) {
  const configured = configuredBaseUrl();
  if (configured) return configured;
  if (req) return require('./onlinePayments').baseUrl(req);
  if (process.env.NODE_ENV === 'production') return '';
  return `http://localhost:${Number(process.env.PORT) || 3000}`;
}

/** Portal-Mail (Einladung/Anmeldelink) in der Sprache der Firma versenden. */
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
  // Eigene Vorlagen ohne {{portal.link}} wären nutzlos – Link dann anhängen.
  if (!text.includes(link)) text += `\n\n${link}`;
  const safeLink = mailer.escapeHtml(link);
  const html = mailer.escapeHtml(text).replace(/\r?\n/g, '<br>').split(safeLink).join(`<a href="${safeLink}">${safeLink}</a>`);
  return mailer.sendMail(company, { to: client.email, subject, text, html, entity: 'client', entityId: client.id });
}

/** Einladung ausstellen und versenden (Verwaltung). Liefert das Ergebnis von `sendMail`. */
async function sendInvite(req, company, client) {
  const base = portalBaseUrl(req);
  const token = await issueToken({ companyId: company.id, clientId: client.id, purpose: 'invite' });
  return sendPortalMail(company, client, 'portal_invite', `${base}/#/portal/invite/${token}`);
}

/** Anmeldelinks für alle aktiven Portalzugänge mit dieser E-Mail (je Firma ein Link). */
async function processMagicLinkRequest(email) {
  const addr = normalizeEmail(email);
  if (!addr || addr.length > 254 || !addr.includes('@')) return 0;
  // Je Firma höchstens ein Kunde (ein Mandant kann die Liste nicht mit Dubletten füllen und Kunden anderer Firmen
  // verdrängen); bevorzugt Firmen, in denen sich die Adresse zuletzt angemeldet hat
  const clients = await db.all(
    `SELECT * FROM (
       SELECT DISTINCT ON (company_id) * FROM clients WHERE lower(email)=? AND portal_enabled ORDER BY company_id, id
     ) c ORDER BY (SELECT max(created_at) FROM portal_login_tokens t WHERE t.client_id=c.id AND t.used_at IS NOT NULL) DESC NULLS LAST, company_id
     LIMIT 20`,
    addr
  );
  const base = portalBaseUrl();
  // Parallel versenden: ein langsamer oder hängender Firmen-SMTP hält die Links anderer Firmen nicht auf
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
 * Anmeldelink-Anfrage im Hintergrund verarbeiten: Die HTTP-Antwort ist damit für bekannte und
 * unbekannte E-Mail-Adressen gleich schnell (keine Konto-Enumeration über Laufzeiten).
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

/** Wartet, bis alle laufenden Anmeldelink-Anfragen verarbeitet sind (für Tests). */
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
