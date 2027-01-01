'use strict';

const express = require('express');
const db = require('../db');
const {
  requireAuth,
  optionalAuth,
  revokeSession,
  requireSession,
  attachRole,
  register,
  verifyPassword,
  hashPassword,
  signToken,
  consumeTotp,
  bumpTokenVersion,
  denyApiToken,
  isInstanceAdmin,
  registrationOpen,
  COOKIE,
  COMPANY_COOKIE,
  SESSION_MAX_AGE,
  MIN_PASSWORD,
  weakPassword,
} = require('../auth');
const { loginThrottle, linkThrottle, setupThrottle, passkeyThrottle, recordLoginFailure, clearLoginFailure, checkSecondFactor } = require('../security');
const { rateLimit } = require('../http');
const { withoutSecrets } = require('../redact');
const { setCookie, clearCookie } = require('../sessionCookies');
const { normalizeEmail, log } = require('../utils');
const appSessions = require('../appSessions');
const passkeys = require('../passkeys');
const { onlineWays } = require('../gatewayConfig');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

// Comparison hash, so that unknown emails take just as long as a wrong password (as in the portal).
let dummyHash = null;
const timingDummy = async () => (dummyHash = dummyHash || (await hashPassword('belegbaum-login-dummy')));

router.post('/register', setupThrottle, async (req, res) => {
  const { email, password, name, company_name, setup_code } = req.body || {};
  let firstSetup = false;
  if (!registrationOpen()) {
    // First setup: first account only with the setup code; after that registration stays closed
    const { setupPending, setupCodeMatches } = require('../auth');
    if (!(await setupPending())) {
      return res.status(403).json({ error: require('../offline').blockedText(), offline: true });
    }
    if (!setupCodeMatches(setup_code)) {
      recordLoginFailure(req);
      return res.status(403).json({ error: 'The setup code is incorrect.' });
    }
    firstSetup = true;
  }
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  if (String(email).length > 254 || String(name || '').length > 200 || String(company_name || '').length > 200) {
    return res.status(400).json({ error: 'Invalid input' });
  }
  const addr = normalizeEmail(email);
  if (!EMAIL_RE.test(addr)) return res.status(400).json({ error: 'Invalid email address' });
  if (String(password).length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Password must have at least ${MIN_PASSWORD} characters` });
  }
  const weak = weakPassword(password, { email: addr });
  if (weak) return res.status(400).json({ error: weak });
  const verify = require('../accountVerify');
  // Whoever has the setup code runs the instance. Confirming by mail would lock them out for good if the mail server is entered
  // wrongly: the code is only valid as long as there is no account.
  if (verify.verificationRequired() && !firstSetup) {
    // Same response for new and known addresses (no account enumeration); sign-in only after confirmation
    const base = require('../portalLogin').portalBaseUrl(req);
    const mailLang = require('../errorMessages').errorLocale(req);
    const known = await db.get('SELECT id, email_verified_at FROM users WHERE lower(email)=?', addr);
    if (known && known.email_verified_at) {
      await verify.sendAlreadyRegistered(addr, base, mailLang);
    } else if (known) {
      // Account not confirmed yet: the credentials of the last registration apply, older links expire.
      // Confirmation needs the link and this password – so registering an address in advance does not take over an
      // account.
      await db.run(
        'UPDATE users SET password_hash=?, name=?, locale=?, token_version=token_version+1 WHERE id=? AND email_verified_at IS NULL',
        await hashPassword(String(password)),
        name || '',
        mailLang,
        known.id
      );
      if (company_name) await db.run('UPDATE companies SET name=? WHERE user_id=?', company_name, known.id);
      await verify.revokeVerifications(known.id);
      await verify.sendVerification({ id: known.id, email: addr }, base, mailLang);
    } else {
      const user = await register(addr, String(password), name, mailLang);
      await db.run('UPDATE users SET email_verified_at=NULL WHERE id=?', user.id);
      if (company_name) await db.run('UPDATE companies SET name=? WHERE user_id=?', company_name, user.id);
      await verify.sendVerification(user, base, mailLang);
    }
    return res.json({ verify_required: true, message: 'Please confirm your email address – we have sent you a link.' });
  }
  // Errors go through the central handler: "already registered" stays 400, database messages (e.g. the unique
  // index on simultaneous registration → 409) do not reach the client unfiltered.
  const user = await register(addr, String(password), name, require('../errorMessages').errorLocale(req));
  if (company_name) await db.run('UPDATE companies SET name=? WHERE user_id=?', company_name, user.id);
  const token = signToken(user);
  setCookie(res, COOKIE, token, SESSION_MAX_AGE);
  res.json({ user, token });
});

/** Redeem the confirmation link and sign in; this needs the link **and** the password from the registration. */
router.post('/verify', linkThrottle, async (req, res) => {
  const { token, password } = req.body || {};
  if (!password) return res.status(400).json({ error: 'Please enter the password you chose when registering.', password_required: true });
  const result = await require('../accountVerify').consumeVerification(token, String(password));
  if (result === 'password') {
    recordLoginFailure(req);
    return res.status(400).json({ error: 'The password does not match this registration.', password_required: true });
  }
  const user = result;
  if (!user) return res.status(400).json({ error: 'The confirmation link is invalid or has expired.' });
  clearLoginFailure(req);
  setCookie(res, COOKIE, signToken(user), SESSION_MAX_AGE);
  res.json({ user: { id: user.id, email: user.email, name: user.name } });
});

/*
 * Forgot password (src/passwordReset.js): only with a mail server of the instance (BELEGBAUM_SMTP_HOST), also in
 * offline mode – the link is a system mail, not mail sent by a company. At most 20 requests per IP and hour,
 * locked login keys (email+IP) stay locked; passwordReset itself limits per address.
 */
const forgotLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, prefix: 'pw-forgot' });
const resetDisabled = (res) => {
  res.status(404).json({ error: require('../passwordReset').DISABLED_TEXT, password_reset: false });
};

/** Request a reset link: same response for known and unknown addresses, the mail goes out in the background. */
router.post('/password/forgot', forgotLimit, loginThrottle, async (req, res) => {
  const pr = require('../passwordReset');
  if (!pr.enabled()) return resetDisabled(res);
  const addr = normalizeEmail((req.body || {}).email);
  if (!addr || addr.length > 254 || !EMAIL_RE.test(addr)) return res.status(400).json({ error: 'Invalid email address' });
  const base = require('../portalLogin').portalBaseUrl(req);
  const mailLang = require('../errorMessages').errorLocale(req);
  // Do not wait: otherwise the response time would reveal whether the account exists. Errors end up in the log, never
  // at the client.
  pr.requestReset(addr, base, mailLang).catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'Forgot password: sending failed', error: e.message })));
  res.json({ ok: true });
});

/** Set a new password with the link; after that all sessions have ended and a new sign-in is needed (2FA stays). */
router.post('/password/reset', linkThrottle, async (req, res) => {
  const pr = require('../passwordReset');
  if (!pr.enabled()) return resetDisabled(res);
  const { token, password } = req.body || {};
  const user = await pr.pendingReset(token);
  if (!user) {
    recordLoginFailure(req);
    return res.status(400).json({ error: 'The reset link is invalid, has expired or has already been used.' });
  }
  const pw = String(password || '');
  if (pw.length < MIN_PASSWORD) return res.status(400).json({ error: `Password must have at least ${MIN_PASSWORD} characters` });
  const weak = weakPassword(pw, { email: user.email });
  if (weak) return res.status(400).json({ error: weak });
  const updated = await pr.consumeReset(token, await hashPassword(pw));
  if (!updated) return res.status(400).json({ error: 'The reset link is invalid, has expired or has already been used.' });
  clearLoginFailure(req);
  await pr.logReset(updated);
  await pr.sendChangedNotice(updated, require('../portalLogin').portalBaseUrl(req));
  // A session sent along no longer belongs after the reset
  clearCookie(res, COOKIE);
  clearCookie(res, COMPANY_COOKIE);
  res.json({ ok: true });
});

/**
 * Check credentials (password, mail confirmation, 2FA) – shared by browser and app sign-in.
 * Returns the user, or has already answered with 401/403 (then `null`).
 */
async function checkCredentials(req, res) {
  const { email, password, totp } = req.body || {};
  // With mail confirmation a single answer for "wrong" and "not confirmed yet": otherwise a login with the password
  // just
  // chosen at registration would reveal whether the address already existed (registration answers the same, after all).
  const failText = require('../accountVerify').verificationRequired()
    ? 'Email or password is incorrect – or the email address has not been confirmed yet (link in the email).'
    : 'Email or password is incorrect';
  const user = await db.get('SELECT * FROM users WHERE email = ?', normalizeEmail(email));
  if (!user) {
    await verifyPassword(String(password || ''), await timingDummy());
    recordLoginFailure(req);
    res.status(401).json({ error: failText });
    return null;
  }
  if (!(await verifyPassword(String(password || ''), user.password_hash))) {
    recordLoginFailure(req);
    res.status(401).json({ error: failText });
    return null;
  }
  if (!user.email_verified_at && require('../accountVerify').verificationRequired()) {
    res.status(401).json({ error: failText });
    return null;
  }
  if (user.totp_enabled) {
    if (!totp) {
      res.status(401).json({ error: 'Two-factor code required', totp_required: true });
      return null;
    }
    // Every code is valid only once (protection against codes intercepted or read by others)
    const ok = await checkSecondFactor(res, `user:${user.id}`, () => consumeTotp(user, totp));
    if (ok === null) return null;
    if (!ok) {
      recordLoginFailure(req);
      res.status(401).json({ error: 'Invalid two-factor code', totp_required: true });
      return null;
    }
  }
  clearLoginFailure(req);
  return user;
}

// locale: the interface already shows the greeting after the login in the language of the account
const publicUser = (user) => ({ id: user.id, email: user.email, name: user.name, totp_enabled: !!user.totp_enabled, locale: user.locale || 'de' });

router.post('/login', loginThrottle, async (req, res) => {
  const user = await checkCredentials(req, res);
  if (!user) return;
  const token = signToken(user);
  setCookie(res, COOKIE, token, SESSION_MAX_AGE);
  res.json({ user: publicUser(user), token });
});

/* --- Passkey (ADR-0016): the device proves itself with a signature, neither password nor 2FA code are asked for --- */

router.post('/passkey/options', async (req, res) => {
  res.json({ data: await passkeys.signInOptions() });
});

router.post('/passkey/login', passkeyThrottle, async (req, res) => {
  const { user, error } = await passkeys.signIn(req.body);
  if (!user) {
    // An expired request is no attempt to guess something
    if (error !== 'expired') recordLoginFailure(req);
    return res.status(401).json({ error: error === 'expired' ? passkeys.EXPIRED_TEXT : passkeys.FAILED_TEXT });
  }
  clearLoginFailure(req);
  setCookie(res, COOKIE, signToken(user), SESSION_MAX_AGE);
  res.json({ user: publicUser(user) });
});

/* --- Mobile app (ADR-0010): access token + rotating refresh token, no cookie --- */

router.post('/app/login', loginThrottle, async (req, res) => {
  const user = await checkCredentials(req, res);
  if (!user) return;
  const tokens = await appSessions.createSession(user, (req.body || {}).device_name);
  res.json({ ...tokens, user: publicUser(user) });
});

router.post('/app/refresh', async (req, res) => {
  res.json(await appSessions.refreshSession((req.body || {}).refresh_token));
});

router.post('/app/logout', async (req, res) => {
  await appSessions.revokeByRefresh((req.body || {}).refresh_token);
  res.json({ ok: true });
});

/** Signed-in devices (app sessions) of the user; `current` marks the session of the request. */
router.get('/app/sessions', requireAuth, denyApiToken, async (req, res) => {
  const rows = await appSessions.listForUser(req.user.id);
  res.json({ data: rows.map((r) => ({ ...r, current: r.id === req.appSessionId })) });
});

router.delete('/app/sessions/:id', requireAuth, denyApiToken, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || !(await appSessions.revokeById(req.user.id, id))) {
    return res.status(404).json({ error: 'Session not found' });
  }
  await log(req.company.id, req.user.id, 'user', req.user.id, 'app_session_revoked', `App-Sitzung ${id} von ${req.user.email} beendet`);
  res.json({ ok: true });
});

router.post('/logout', async (req, res) => {
  // Block the session on the server (not just delete the cookie)
  await revokeSession(req);
  clearCookie(res, COOKIE);
  clearCookie(res, COMPANY_COOKIE);
  res.json({ ok: true });
});

/** End all sessions of the user (including the current one) – e.g. after losing a device. */
router.post('/logout-all', requireAuth, denyApiToken, async (req, res) => {
  await bumpTokenVersion(req.user.id);
  await log(req.company.id, req.user.id, 'user', req.user.id, 'logout_all', `Alle Sitzungen von ${req.user.email} beendet`);
  clearCookie(res, COOKIE);
  clearCookie(res, COMPANY_COOKIE);
  res.json({ ok: true });
});

/** View or accept a team invitation – even without a company of one's own (browser session only, token in the body). */
router.post('/invite/info', requireSession, async (req, res) => {
  res.json({ data: await require('../teamInvites').inviteInfo(req.user, (req.body || {}).token) });
});

router.post('/invite/accept', requireSession, async (req, res) => {
  res.json({ ok: true, data: await require('../teamInvites').acceptInvite(req.user, (req.body || {}).token) });
});

/**
 * View an invitation without signing in (acceptance page): company, role, address, whether an account exists for it.
 * With `?optional=1` an invalid or expired link gets `200 { data: null, error, status }` instead of
 * 404/410, so that the acceptance page causes no error in the browser console; without the switch the
 * error status stays.
 */
router.post('/invite/preview', linkThrottle, async (req, res) => {
  try {
    res.json({ data: await require('../teamInvites').invitePreview((req.body || {}).token) });
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (req.query.optional !== '1' || ![404, 410].includes(err.status)) throw err;
    res.json({ data: null, error: err.message, status: err.status });
  }
});

/**
 * Create an account through a team invitation (new address): own password, then signed in and a member. Also applies
 * with self-registration closed – the invitation is the permission, the link the proof of the mailbox.
 */
router.post('/invite/register', linkThrottle, async (req, res) => {
  const { token, password, name } = req.body || {};
  const locale = require('../errorMessages').errorLocale(req);
  const result = await require('../teamInvites').registerViaInvite(token, { password, name, locale });
  setCookie(res, COOKIE, signToken(result.user), SESSION_MAX_AGE);
  setCookie(res, COMPANY_COOKIE, String(result.company_id), SESSION_MAX_AGE);
  res.status(201).json({
    data: { user: { id: result.user.id, email: result.user.email, name: result.user.name }, company_id: result.company_id, company_name: result.company_name, role: result.role },
  });
});

/**
 * Confirm a new profile address (link from the mail to the new address). Only signed in and only for the account that
 * requested the change; after that other sessions end.
 */
router.post('/email/confirm', requireSession, async (req, res) => {
  const result = await require('../accountVerify').consumeEmailChange(req.user.id, (req.body || {}).token);
  if (result === 'taken') return res.status(409).json({ error: 'This email address has been taken in the meantime.' });
  if (!result) return res.status(400).json({ error: 'The confirmation link is invalid, has expired or belongs to another account.' });
  setCookie(res, COOKIE, signToken(result), SESSION_MAX_AGE);
  if (req.company) {
    await log(req.company.id, req.user.id, 'user', req.user.id, 'email_changed', `E-Mail-Adresse von ${req.user.email} auf ${result.email} geändert (bestätigt)`);
  }
  res.json({ data: { id: result.id, email: result.email, name: result.name } });
});

/**
 * Signed-in user, current company, role and effective module rights (for the navigation).
 * With `?optional=1` the route answers without a sign-in with `200 { user: null }` instead of 401 (page start).
 */
router.get('/me', (req, res, next) => (req.query.optional === '1' ? optionalAuth : requireAuth)(req, res, next), attachRole, async (req, res) => {
  const instanceAdmin = !req.viaApiToken && (await isInstanceAdmin(req.user));
  res.json({
    user: { ...req.user, instance_admin: instanceAdmin },
    company: req.company && { ...(req.can('admin', 'read') ? withoutSecrets(req.company) : require('../redact').companyForMember(req.company)), online_payment: await onlineWays(req.company) },
    locale: req.user.locale || 'de',
    role: req.companyRole,
    permissions: req.permissions,
    ...(require('../demoMode').enabled() ? { demo: true } : {}),
  });
});

module.exports = router;
