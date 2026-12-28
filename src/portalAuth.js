'use strict';

const jwt = require('jsonwebtoken');
const db = require('./db');
const totp = require('./totp');
const secretBox = require('./secretBox');
const { readCookie } = require('./sessionCookies');

const SECRET = process.env.BELEGBAUM_SECRET || 'belegbaum-dev-secret-change-me';
const COOKIE = 'belegbaum_portal';
const TTL = '7d';

/** Portal JWT; `tv` (token version) allows all sessions of a client to be revoked. */
function signPortalToken(client) {
  return jwt.sign(
    { cid: client.id, company_id: client.company_id, scope: 'portal', tv: Number(client.portal_token_version) || 0 },
    SECRET,
    { expiresIn: TTL, jwtid: require('./sessions').newJti() }
  );
}

function readPortalToken(req) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Portal ')) {
    return req.headers.authorization.slice(7);
  }
  return readCookie(req, COOKIE);
}

/** Middleware for the customer portal. */
async function requirePortalAuth(req, res, next) {
  const t = readPortalToken(req);
  if (!t) return res.status(401).json({ error: 'Nicht angemeldet' });
  try {
    const payload = jwt.verify(t, SECRET, { algorithms: ['HS256'] });
    if (payload.scope !== 'portal') throw new Error('wrong scope');
    const client = await db.get('SELECT * FROM clients WHERE id=?', payload.cid);
    if (!client || !client.portal_enabled) throw new Error('kein Portalzugang');
    // Revoked (2FA/password changed, signed out everywhere, access disabled)?
    if ((Number(payload.tv) || 0) !== (Number(client.portal_token_version) || 0)) throw new Error('Sitzung widerrufen');
    if (await require('./sessions').isRevoked(payload.jti)) throw new Error('Sitzung abgemeldet');
    const company = await db.get('SELECT * FROM companies WHERE id=?', client.company_id);
    req.portalClient = client;
    req.portalCompany = company;
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Sitzung abgelaufen' });
  }
}

/** Sign out the current portal session on the server (logout). */
async function revokePortalSession(req) {
  const t = readPortalToken(req);
  if (!t) return;
  try {
    const payload = /** @type {any} */ (jwt.verify(t, SECRET, { algorithms: ['HS256'] }));
    await require('./sessions').revoke(payload.jti, payload.exp);
  } catch (_) {
    /* invalid token: nothing to block */
  }
}

/** Raise the token version (ends all portal sessions of the client); returns the updated client. */
function bumpTokenVersion(clientId, q = db) {
  return q.get('UPDATE clients SET portal_token_version = portal_token_version + 1 WHERE id=? RETURNING *', clientId);
}

/** Encrypt a TOTP secret for storage. */
const sealTotpSecret = (secret) => secretBox.seal({ totp: secret });

/** Decrypted TOTP secret of the client or ''. */
function totpSecretOf(client) {
  try {
    return (client && client.portal_totp_secret && secretBox.open(client.portal_totp_secret).totp) || '';
  } catch (_) {
    return '';
  }
}

/** Checks a TOTP code against the client's stored secret (without using it up). */
function verifyPortalTotp(client, code) {
  const secret = totpSecretOf(client);
  return !!secret && totp.verify(secret, String(code || '').replace(/\s/g, ''));
}

/**
 * Checks the code and uses up the time step atomically: the same (or an older) code is no longer valid
 * afterwards – not even with simultaneous requests (protection against codes read by others).
 */
async function consumePortalTotp(client, code) {
  const secret = totpSecretOf(client);
  const step = secret ? totp.verifyStep(secret, String(code || '').replace(/\s/g, '')) : -1;
  if (step < 0) return false;
  const row = await db.get(
    `UPDATE clients SET portal_totp_last_step=? WHERE id=?
     AND (portal_totp_last_step IS NULL OR portal_totp_last_step < ?) RETURNING id`,
    step,
    client.id,
    step
  );
  return !!row;
}

module.exports = {
  signPortalToken,
  revokePortalSession,
  requirePortalAuth,
  bumpTokenVersion,
  sealTotpSecret,
  totpSecretOf,
  verifyPortalTotp,
  consumePortalTotp,
  COOKIE,
};
