'use strict';

/**
 * E2E: „Passwort vergessen“ und Einladungen über den Mailserver der Instanz (BELEGBAUM_SMTP_HOST). Ein kleiner
 * SMTP-Empfänger im Test nimmt die Systemmails an.
 * - Anfordern antwortet für bekannte und unbekannte Adressen gleich, Mail nur an bekannte, je Adresse begrenzt.
 * - Link falsch, abgelaufen, verbraucht oder durch einen neueren ersetzt → 400; Passwortregeln wie bei der Registrierung.
 * - Danach enden alle Sitzungen (Browser und App), das Konto bekommt einen Hinweis, 2FA bleibt bestehen.
 * - Offline-Betrieb (BELEGBAUM_OFFLINE=1) blockiert weder den Reset noch Einladungen per Systemmail.
 * - Ohne BELEGBAUM_SMTP_HOST ist die Funktion aus (404, `/api/instance` meldet `password_reset: false`).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');
const { smtpServer, warten } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const NEU = 'Neues-Kennwort-2026!';

let app;
let smtp;
let db;
let totp;

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer();
  app = await startApp({
    BELEGBAUM_SMTP_HOST: '127.0.0.1',
    BELEGBAUM_SMTP_PORT: String(smtp.port),
    BELEGBAUM_SMTP_FROM: 'belegbaum@example.org',
    BELEGBAUM_PUBLIC_URL: 'https://beta.example.org',
    // Fehlversuche (falsche Links) sollen die Tests nicht gegenseitig aussperren
    BELEGBAUM_LOGIN_MAX_ATTEMPTS: '50',
  });
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  totp = require('../../src/totp');
});

test.after(async () => {
  if (app) await app.close();
  if (smtp) smtp.server.close();
  for (const k of ['BELEGBAUM_SMTP_HOST', 'BELEGBAUM_SMTP_PORT', 'BELEGBAUM_SMTP_FROM', 'BELEGBAUM_PUBLIC_URL', 'BELEGBAUM_OFFLINE', 'BELEGBAUM_LOGIN_MAX_ATTEMPTS']) {
    delete process.env[k];
  }
});

const mailsAn = (addr) => smtp.mails.filter((m) => m.to.includes(addr));
const tokenAus = (mail) => /#\/password-reset\/([\w-]+)/.exec(mail.text)[1];

/** Link anfordern und auf die Mail warten; liefert den Token. */
async function resetToken(addr) {
  const vorher = mailsAn(addr).length;
  const res = await app.client().post('/api/auth/password/forgot', { email: addr });
  assert.equal(res.status, 200);
  assert.ok(await warten(() => mailsAn(addr).length > vorher), `Reset-Mail an ${addr} kommt an`);
  return tokenAus(mailsAn(addr).at(-1));
}

test('Anfordern: gleiche Antwort für bekannte und unbekannte Adressen, Mail nur an das Konto', opts, async () => {
  await seedUser({ email: 'vergessen@test.de', companyName: 'Vergessen GmbH' });
  const info = await app.client().get('/api/instance');
  assert.equal(info.data.password_reset, true);

  const bekannt = await app.client().post('/api/auth/password/forgot', { email: '  Vergessen@Test.de ' });
  const unbekannt = await app.client().post('/api/auth/password/forgot', { email: 'niemand@test.de' });
  assert.equal(bekannt.status, 200);
  assert.equal(unbekannt.status, 200);
  assert.deepEqual(bekannt.data, unbekannt.data, 'keine Konto-Enumeration');
  assert.ok(await warten(() => mailsAn('vergessen@test.de').length === 1));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mailsAn('niemand@test.de').length, 0);

  const mail = mailsAn('vergessen@test.de')[0];
  assert.match(mail.text, /https:\/\/beta\.example\.org\/#\/password-reset\/[\w-]{40,}/);
  assert.match(mail.text, /60 Minuten/);
  const row = await db.get("SELECT token_hash, expires_at FROM user_tokens WHERE purpose='reset' ORDER BY id DESC LIMIT 1");
  assert.notEqual(row.token_hash, tokenAus(mail), 'Token nur als Hash gespeichert');

  assert.equal((await app.client().post('/api/auth/password/forgot', { email: 'kein-at' })).status, 400);
});

test('Setzen: Passwortregeln, Link einmalig, alle Sitzungen enden, Protokoll und Hinweis-Mail', opts, async () => {
  const { company } = await seedUser({ email: 'reset@test.de', companyName: 'Reset GmbH' });
  const browser = app.client();
  await browser.login('reset@test.de');
  const appLogin = await app.client().post('/api/auth/app/login', { email: 'reset@test.de', password: PASSWORD, device_name: 'Telefon' });
  assert.equal(appLogin.status, 200);

  const token = await resetToken('reset@test.de');
  const c = app.client();
  assert.equal((await c.post('/api/auth/password/reset', { token: 'x'.repeat(43), password: NEU })).status, 400, 'falscher Link');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'kurz' })).status, 400, 'zu kurz');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'aaaaaaaaaa' })).status, 400, 'zu schwach');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'reset@test.de' })).status, 400, 'E-Mail als Passwort');
  assert.equal((await browser.get('/api/auth/me')).status, 200, 'abgelehnte Versuche ändern nichts');

  const ok = await c.post('/api/auth/password/reset', { token, password: NEU });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data, { ok: true });
  assert.equal(c.cookies.size, 0, 'keine neue Sitzung');
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'Noch-ein-Kennwort-77' })).status, 400, 'Link nur einmal');

  assert.equal((await browser.get('/api/auth/me')).status, 401, 'Browser-Sitzung beendet');
  const refresh = await app.client().post('/api/auth/app/refresh', { refresh_token: appLogin.data.refresh_token });
  assert.notEqual(refresh.status, 200, 'App-Sitzung beendet');
  assert.equal((await app.client().post('/api/auth/login', { email: 'reset@test.de', password: PASSWORD })).status, 401, 'altes Passwort ungültig');
  await app.client().login('reset@test.de', NEU);

  const log = await db.get("SELECT message FROM activity_log WHERE action='password_reset' AND company_id=? ORDER BY id DESC LIMIT 1", company.id);
  assert.match(log.message, /reset@test\.de/);
  assert.ok(await warten(() => mailsAn('reset@test.de').some((m) => /über „Passwort vergessen“ neu gesetzt/.test(m.text))), 'Hinweis-Mail');
});

test('Link abgelaufen oder durch neueren ersetzt → 400', opts, async () => {
  await seedUser({ email: 'ablauf@test.de', companyName: 'Ablauf GmbH' });
  const alt = await resetToken('ablauf@test.de');
  const neu = await resetToken('ablauf@test.de');
  assert.equal((await app.client().post('/api/auth/password/reset', { token: alt, password: NEU })).status, 400, 'älterer Link entwertet');
  await db.run("UPDATE user_tokens SET expires_at = now() - interval '1 minute' WHERE purpose='reset' AND used_at IS NULL");
  assert.equal((await app.client().post('/api/auth/password/reset', { token: neu, password: NEU })).status, 400, 'abgelaufen');
  await app.client().login('ablauf@test.de');
});

test('Je Adresse höchstens drei Mails je Stunde – Antwort bleibt gleich', opts, async () => {
  await seedUser({ email: 'flut@test.de', companyName: 'Flut GmbH' });
  for (let i = 0; i < 5; i++) {
    const res = await app.client().post('/api/auth/password/forgot', { email: 'flut@test.de' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { ok: true });
  }
  await warten(() => mailsAn('flut@test.de').length >= 3);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(mailsAn('flut@test.de').length, 3);
});

test('Zwei-Faktor-Anmeldung bleibt nach dem Zurücksetzen bestehen', opts, async () => {
  await seedUser({ email: 'zweifaktor@test.de', companyName: 'Zwei GmbH' });
  const c = app.client();
  await c.login('zweifaktor@test.de');
  const { secret } = (await c.post('/api/2fa/setup')).data.data;
  assert.equal((await c.post('/api/2fa/enable', { password: PASSWORD, token: totp.totp(secret, Date.now() - 30000) })).status, 200);

  const token = await resetToken('zweifaktor@test.de');
  assert.equal((await app.client().post('/api/auth/password/reset', { token, password: NEU })).status, 200);
  const ohne = await app.client().post('/api/auth/login', { email: 'zweifaktor@test.de', password: NEU });
  assert.equal(ohne.status, 401);
  assert.equal(ohne.data.totp_required, true);
  const mit = await app.client().post('/api/auth/login', { email: 'zweifaktor@test.de', password: NEU, totp: totp.totp(secret, Date.now()) });
  assert.equal(mit.status, 200);
});

test('Offline-Betrieb: Reset und Einladungen gehen als Systemmail raus', opts, async () => {
  const { company } = await seedUser({ email: 'offline@test.de', companyName: 'Offline GmbH' });
  await seedUser({ email: 'kollegin@test.de', companyName: 'Kollegin GmbH' });
  const owner = app.client();
  await owner.login('offline@test.de');
  // Firmen-Mailversand eingerichtet, aber im Offline-Betrieb gesperrt
  await db.run("UPDATE companies SET smtp_host='smtp.example.org' WHERE id=?", company.id);
  process.env.BELEGBAUM_OFFLINE = '1';
  try {
    assert.equal((await app.client().get('/api/instance')).data.offline, true);
    const token = await resetToken('offline@test.de');
    assert.equal((await app.client().post('/api/auth/password/reset', { token, password: NEU })).status, 200);
    await owner.login('offline@test.de', NEU);

    // Bestehendes Konto: Einladung über die Systemmail, Link sieht der Einladende weiterhin
    const bestehend = await owner.post('/api/companies/users', { email: 'kollegin@test.de', role: 'member' });
    assert.equal(bestehend.status, 202);
    assert.equal(bestehend.data.data.mailed, true);
    assert.ok(bestehend.data.data.link.includes('/#/invite/'));
    // Neue Adresse: Einladung über die Systemmail, Link nur im Postfach (Mail-Bestätigung aktiv)
    const neu = await owner.post('/api/companies/users', { email: 'neuling@test.de', role: 'member' });
    assert.equal(neu.status, 202);
    assert.equal(neu.data.data.mailed, true);
    assert.equal(neu.data.data.link_withheld, true);
    assert.ok(await warten(() => mailsAn('kollegin@test.de').length === 1 && mailsAn('neuling@test.de').length === 1));
    assert.match(mailsAn('neuling@test.de')[0].text, /#\/invite\/[\w-]+/);
    const log = await db.get("SELECT status FROM email_log WHERE company_id=? ORDER BY id DESC LIMIT 1", company.id);
    assert.equal(log.status, 'failed', 'Firmen-Mailversand blieb gesperrt');
  } finally {
    delete process.env.BELEGBAUM_OFFLINE;
  }
});

test('Einladung ohne Firmen-Mailversand geht als Systemmail an ein bestehendes Konto', opts, async () => {
  await seedUser({ email: 'ohne-smtp@test.de', companyName: 'Ohne SMTP GmbH' });
  await seedUser({ email: 'gast@test.de', companyName: 'Gast GmbH' });
  const owner = app.client();
  await owner.login('ohne-smtp@test.de');
  const res = await owner.post('/api/companies/users', { email: 'gast@test.de', role: 'viewer' });
  assert.equal(res.status, 202);
  assert.equal(res.data.data.mailed, true);
  assert.ok(await warten(() => mailsAn('gast@test.de').length === 1));
});

test('Ohne BELEGBAUM_SMTP_HOST ist „Passwort vergessen“ aus, Einladungen gehen nicht als Systemmail', opts, async () => {
  await seedUser({ email: 'aus@test.de', companyName: 'Aus GmbH' });
  const host = process.env.BELEGBAUM_SMTP_HOST;
  delete process.env.BELEGBAUM_SMTP_HOST;
  try {
    assert.equal((await app.client().get('/api/instance')).data.password_reset, false);
    const forgot = await app.client().post('/api/auth/password/forgot', { email: 'aus@test.de' });
    assert.equal(forgot.status, 404);
    assert.equal(forgot.data.password_reset, false);
    assert.match(forgot.data.error, /nicht eingerichtet/);
    const reset = await app.client().post('/api/auth/password/reset', { token: 'x'.repeat(43), password: NEU });
    assert.equal(reset.status, 404);

    const owner = app.client();
    await owner.login('aus@test.de');
    const inv = await owner.post('/api/companies/users', { email: 'reset@test.de', role: 'member' });
    assert.equal(inv.status, 202);
    assert.equal(inv.data.data.mailed, false, 'kein Systemmail-Server → nicht zugestellt, Link für den Einladenden');
    assert.ok(inv.data.data.link);
  } finally {
    process.env.BELEGBAUM_SMTP_HOST = host;
  }
});
