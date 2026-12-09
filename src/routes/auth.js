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
const { loginThrottle, recordLoginFailure, clearLoginFailure } = require('../security');
const { rateLimit } = require('../http');
const { withoutSecrets } = require('../redact');
const { setCookie, clearCookie } = require('../sessionCookies');
const { normalizeEmail, log } = require('../utils');
const appSessions = require('../appSessions');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

// Vergleichs-Hash, damit unbekannte E-Mails genauso lange brauchen wie ein falsches Passwort (wie im Portal).
let dummyHash = null;
const timingDummy = async () => (dummyHash = dummyHash || (await hashPassword('belegbaum-login-dummy')));

router.post('/register', loginThrottle, async (req, res) => {
  const { email, password, name, company_name, setup_code } = req.body || {};
  if (!registrationOpen()) {
    // Ersteinrichtung: erstes Konto nur mit Einrichtungscode; danach bleibt die Registrierung zu
    const { setupPending, setupCodeMatches } = require('../auth');
    if (!(await setupPending())) {
      return res.status(403).json({ error: require('../offline').blockedText(), offline: true });
    }
    if (!setupCodeMatches(setup_code)) {
      recordLoginFailure(req);
      return res.status(403).json({ error: 'Einrichtungscode stimmt nicht.' });
    }
  }
  if (!email || !password) return res.status(400).json({ error: 'E-Mail und Passwort erforderlich' });
  if (String(email).length > 254 || String(name || '').length > 200 || String(company_name || '').length > 200) {
    return res.status(400).json({ error: 'Ungültige Angaben' });
  }
  const addr = normalizeEmail(email);
  if (!EMAIL_RE.test(addr)) return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
  if (String(password).length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben` });
  }
  const weak = weakPassword(password, { email: addr });
  if (weak) return res.status(400).json({ error: weak });
  const verify = require('../accountVerify');
  if (verify.verificationRequired()) {
    // Gleiche Antwort für neue und bekannte Adressen (keine Konto-Enumeration); Anmeldung erst nach Bestätigung
    const base = require('../portalLogin').portalBaseUrl(req);
    const mailLang = require('../errorMessages').errorLocale(req);
    const known = await db.get('SELECT id, email_verified_at FROM users WHERE lower(email)=?', addr);
    if (known && known.email_verified_at) {
      await verify.sendAlreadyRegistered(addr, base, mailLang);
    } else if (known) {
      // Noch unbestätigtes Konto: Es gelten die Zugangsdaten der letzten Registrierung, ältere Links verfallen.
      // Bestätigt wird nur mit Link und diesem Passwort – wer die Adresse vorab registriert, übernimmt so kein Konto.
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
    return res.json({ verify_required: true, message: 'Bitte bestätigen Sie Ihre E-Mail-Adresse – wir haben Ihnen einen Link gesendet.' });
  }
  // Fehler laufen über den zentralen Handler: „bereits registriert“ bleibt 400, DB-Meldungen (z. B. der eindeutige
  // Index bei gleichzeitiger Registrierung → 409) gelangen nicht ungefiltert zum Client.
  const user = await register(addr, String(password), name, require('../errorMessages').errorLocale(req));
  if (company_name) await db.run('UPDATE companies SET name=? WHERE user_id=?', company_name, user.id);
  const token = signToken(user);
  setCookie(res, COOKIE, token, SESSION_MAX_AGE);
  res.json({ user, token });
});

/** Bestätigungslink einlösen und anmelden; nötig sind Link **und** das Passwort aus der Registrierung. */
router.post('/verify', loginThrottle, async (req, res) => {
  const { token, password } = req.body || {};
  if (!password) return res.status(400).json({ error: 'Bitte das Passwort aus der Registrierung eingeben.', password_required: true });
  const result = await require('../accountVerify').consumeVerification(token, String(password));
  if (result === 'password') {
    recordLoginFailure(req);
    return res.status(400).json({ error: 'Das Passwort passt nicht zu dieser Registrierung.', password_required: true });
  }
  const user = result;
  if (!user) return res.status(400).json({ error: 'Der Bestätigungslink ist ungültig oder abgelaufen.' });
  clearLoginFailure(req);
  setCookie(res, COOKIE, signToken(user), SESSION_MAX_AGE);
  res.json({ user: { id: user.id, email: user.email, name: user.name } });
});

/*
 * Passwort vergessen (src/passwordReset.js): nur mit Mailserver der Instanz (BELEGBAUM_SMTP_HOST), auch im
 * Offline-Betrieb – der Link ist eine Systemmail, kein Versand einer Firma. Je IP höchstens 20 Anforderungen je Stunde,
 * gesperrte Login-Schlüssel (E-Mail+IP) bleiben gesperrt; je Adresse begrenzt passwordReset selbst.
 */
const forgotLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, prefix: 'pw-forgot' });
const resetDisabled = (res) => {
  res.status(404).json({ error: require('../passwordReset').DISABLED_TEXT, password_reset: false });
};

/** Reset-Link anfordern: gleiche Antwort für bekannte und unbekannte Adressen, die Mail geht im Hintergrund raus. */
router.post('/password/forgot', forgotLimit, loginThrottle, async (req, res) => {
  const pr = require('../passwordReset');
  if (!pr.enabled()) return resetDisabled(res);
  const addr = normalizeEmail((req.body || {}).email);
  if (!addr || addr.length > 254 || !EMAIL_RE.test(addr)) return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
  const base = require('../portalLogin').portalBaseUrl(req);
  const mailLang = require('../errorMessages').errorLocale(req);
  // Nicht warten: Sonst verriete die Antwortzeit, ob es das Konto gibt. Fehler landen im Log, nie beim Client.
  pr.requestReset(addr, base, mailLang).catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'Passwort vergessen: Versand fehlgeschlagen', error: e.message })));
  res.json({ ok: true });
});

/** Neues Passwort mit dem Link setzen; danach sind alle Sitzungen beendet, angemeldet wird neu (2FA bleibt). */
router.post('/password/reset', loginThrottle, async (req, res) => {
  const pr = require('../passwordReset');
  if (!pr.enabled()) return resetDisabled(res);
  const { token, password } = req.body || {};
  const user = await pr.pendingReset(token);
  if (!user) {
    recordLoginFailure(req);
    return res.status(400).json({ error: 'Der Link zum Zurücksetzen ist ungültig, abgelaufen oder schon benutzt.' });
  }
  const pw = String(password || '');
  if (pw.length < MIN_PASSWORD) return res.status(400).json({ error: `Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben` });
  const weak = weakPassword(pw, { email: user.email });
  if (weak) return res.status(400).json({ error: weak });
  const updated = await pr.consumeReset(token, await hashPassword(pw));
  if (!updated) return res.status(400).json({ error: 'Der Link zum Zurücksetzen ist ungültig, abgelaufen oder schon benutzt.' });
  clearLoginFailure(req);
  await pr.logReset(updated);
  await pr.sendChangedNotice(updated, require('../portalLogin').portalBaseUrl(req));
  // Eine mitgeschickte Sitzung gehört nach dem Zurücksetzen nicht mehr dazu
  clearCookie(res, COOKIE);
  clearCookie(res, COMPANY_COOKIE);
  res.json({ ok: true });
});

/**
 * Zugangsdaten prüfen (Passwort, Mail-Bestätigung, 2FA) – gemeinsam für Browser- und App-Anmeldung.
 * Liefert den Benutzer oder hat bereits mit 401/403 geantwortet (dann `null`).
 */
async function checkCredentials(req, res) {
  const { email, password, totp } = req.body || {};
  // Mit Mail-Bestätigung eine einzige Antwort für „falsch“ und „noch nicht bestätigt“: Sonst verriete ein Login mit dem
  // eben bei der Registrierung gewählten Passwort, ob es die Adresse schon gab (Registrierung antwortet ja gleich).
  const failText = require('../accountVerify').verificationRequired()
    ? 'E-Mail oder Passwort ist falsch – oder die E-Mail-Adresse ist noch nicht bestätigt (Link in der Mail).'
    : 'E-Mail oder Passwort ist falsch';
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
      res.status(401).json({ error: 'Zwei-Faktor-Code erforderlich', totp_required: true });
      return null;
    }
    // Jeder Code gilt nur einmal (Schutz gegen abgefangene bzw. mitgelesene Codes)
    if (!(await consumeTotp(user, totp))) {
      recordLoginFailure(req);
      res.status(401).json({ error: 'Ungültiger Zwei-Faktor-Code', totp_required: true });
      return null;
    }
  }
  clearLoginFailure(req);
  return user;
}

// locale: die Oberfläche zeigt schon die Begrüßung nach dem Login in der Sprache des Kontos
const publicUser = (user) => ({ id: user.id, email: user.email, name: user.name, totp_enabled: !!user.totp_enabled, locale: user.locale || 'de' });

router.post('/login', loginThrottle, async (req, res) => {
  const user = await checkCredentials(req, res);
  if (!user) return;
  const token = signToken(user);
  setCookie(res, COOKIE, token, SESSION_MAX_AGE);
  res.json({ user: publicUser(user), token });
});

/* --- Mobile App (ADR-0010): Zugriffs-Token + rotierendes Refresh-Token, kein Cookie --- */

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

/** Angemeldete Geräte (App-Sitzungen) des Benutzers; `current` markiert die Sitzung der Anfrage. */
router.get('/app/sessions', requireAuth, denyApiToken, async (req, res) => {
  const rows = await appSessions.listForUser(req.user.id);
  res.json({ data: rows.map((r) => ({ ...r, current: r.id === req.appSessionId })) });
});

router.delete('/app/sessions/:id', requireAuth, denyApiToken, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || !(await appSessions.revokeById(req.user.id, id))) {
    return res.status(404).json({ error: 'Sitzung nicht gefunden' });
  }
  await log(req.company.id, req.user.id, 'user', req.user.id, 'app_session_revoked', `App-Sitzung ${id} von ${req.user.email} beendet`);
  res.json({ ok: true });
});

router.post('/logout', async (req, res) => {
  // Die Sitzung serverseitig sperren (nicht nur das Cookie löschen)
  await revokeSession(req);
  clearCookie(res, COOKIE);
  clearCookie(res, COMPANY_COOKIE);
  res.json({ ok: true });
});

/** Alle Sitzungen des Benutzers beenden (auch die aktuelle) – z. B. nach Verlust eines Geräts. */
router.post('/logout-all', requireAuth, denyApiToken, async (req, res) => {
  await bumpTokenVersion(req.user.id);
  await log(req.company.id, req.user.id, 'user', req.user.id, 'logout_all', `Alle Sitzungen von ${req.user.email} beendet`);
  clearCookie(res, COOKIE);
  clearCookie(res, COMPANY_COOKIE);
  res.json({ ok: true });
});

/** Team-Einladung ansehen bzw. annehmen – auch ohne eigene Firma (nur Browser-Sitzung, Token im Body). */
router.post('/invite/info', requireSession, async (req, res) => {
  res.json({ data: await require('../teamInvites').inviteInfo(req.user, (req.body || {}).token) });
});

router.post('/invite/accept', requireSession, async (req, res) => {
  res.json({ ok: true, data: await require('../teamInvites').acceptInvite(req.user, (req.body || {}).token) });
});

/**
 * Einladung ohne Anmeldung ansehen (Annahme-Seite): Firma, Rolle, Adresse, ob es dafür schon ein Konto gibt.
 * Mit `?optional=1` antwortet ein ungültiger oder abgelaufener Link mit `200 { data: null, error, status }` statt
 * 404/410, damit die Annahme-Seite keinen Fehler in der Browser-Konsole erzeugt; ohne den Schalter bleibt es beim
 * Fehlerstatus.
 */
router.post('/invite/preview', loginThrottle, async (req, res) => {
  try {
    res.json({ data: await require('../teamInvites').invitePreview((req.body || {}).token) });
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (req.query.optional !== '1' || ![404, 410].includes(err.status)) throw err;
    res.json({ data: null, error: err.message, status: err.status });
  }
});

/**
 * Konto über eine Team-Einladung anlegen (neue Adresse): eigenes Passwort, danach angemeldet und Mitglied. Gilt auch
 * bei geschlossener Selbstregistrierung – die Einladung ist die Erlaubnis, der Link der Nachweis des Postfachs.
 */
router.post('/invite/register', loginThrottle, async (req, res) => {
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
 * Neue Profiladresse bestätigen (Link aus der Mail an die neue Adresse). Nur angemeldet und nur für das Konto, das
 * den Wechsel angefordert hat; danach enden andere Sitzungen.
 */
router.post('/email/confirm', requireSession, async (req, res) => {
  const result = await require('../accountVerify').consumeEmailChange(req.user.id, (req.body || {}).token);
  if (result === 'taken') return res.status(409).json({ error: 'Diese E-Mail-Adresse ist inzwischen vergeben.' });
  if (!result) return res.status(400).json({ error: 'Der Bestätigungslink ist ungültig, abgelaufen oder gehört zu einem anderen Konto.' });
  setCookie(res, COOKIE, signToken(result), SESSION_MAX_AGE);
  if (req.company) {
    await log(req.company.id, req.user.id, 'user', req.user.id, 'email_changed', `E-Mail-Adresse von ${req.user.email} auf ${result.email} geändert (bestätigt)`);
  }
  res.json({ data: { id: result.id, email: result.email, name: result.name } });
});

/**
 * Angemeldeter Benutzer, aktuelle Firma sowie Rolle und effektive Modulrechte (für die Navigation).
 * Mit `?optional=1` antwortet die Route ohne Anmeldung mit `200 { user: null }` statt 401 (Seitenstart).
 */
router.get('/me', (req, res, next) => (req.query.optional === '1' ? optionalAuth : requireAuth)(req, res, next), attachRole, async (req, res) => {
  const instanceAdmin = !req.viaApiToken && (await isInstanceAdmin(req.user));
  res.json({
    user: { ...req.user, instance_admin: instanceAdmin },
    company: req.can('admin', 'read') ? withoutSecrets(req.company) : require('../redact').companyForMember(req.company),
    locale: req.user.locale || 'de',
    role: req.companyRole,
    permissions: req.permissions,
  });
});

module.exports = router;
