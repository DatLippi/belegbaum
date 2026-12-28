'use strict';

/**
 * E2E: sign-in of the mobile app (ADR-0010) – access token + rotating refresh token, reuse blocks the
 * session, revocation via "sign out everywhere", device list.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
});

test.after(async () => {
  if (app) await app.close();
});

const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

async function appLogin(email, extra = {}) {
  const res = await app.client().post('/api/auth/app/login', { email, password: PASSWORD, device_name: 'Testgerät', ...extra });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res;
}

test('App-Login liefert Token-Paar ohne Cookie; Zugriff per Bearer', opts, async () => {
  await seedUser({ email: 'app1@test.de', companyName: 'App GmbH' });
  const res = await appLogin('app1@test.de');
  assert.equal(res.headers.getSetCookie().length, 0, 'kein Sitzungs-Cookie');
  const { access_token: access, refresh_token: refresh, expires_in: ttl, user } = res.data;
  assert.ok(access && refresh.startsWith('blr_'));
  assert.equal(ttl, 900);
  assert.equal(user.email, 'app1@test.de');

  const c = app.client();
  const me = await c.get('/api/auth/me', bearer(access));
  assert.equal(me.status, 200);
  assert.equal(me.data.company.name, 'App GmbH');
  assert.equal((await c.get('/api/clients', bearer(access))).status, 200);
  // Writing request via bearer: no CSRF block
  assert.equal((await c.post('/api/clients', { name: 'Kunde aus der App' }, bearer(access))).status, 201);
});

test('Falsches Passwort und fehlender 2FA-Code wie beim Browser-Login', opts, async () => {
  const { user } = await seedUser({ email: 'app2fa@test.de' });
  const wrong = await app.client().post('/api/auth/app/login', { email: 'app2fa@test.de', password: 'falsch' });
  assert.equal(wrong.status, 401);

  const totp = require('../../src/totp');
  const { sealText } = require('../../src/secretBox');
  const secret = totp.generateSecret();
  await require('../helpers/testDb').db.run('UPDATE users SET totp_enabled=true, totp_secret=? WHERE id=?', sealText(secret), user.id);
  const noCode = await app.client().post('/api/auth/app/login', { email: 'app2fa@test.de', password: PASSWORD });
  assert.equal(noCode.status, 401);
  assert.equal(noCode.data.totp_required, true);
  await appLogin('app2fa@test.de', { totp: totp.totp(secret) });
});

test('Refresh rotiert das Token; ein ersetztes Token erneut vorgelegt sperrt die ganze Sitzung', opts, async () => {
  await seedUser({ email: 'app2@test.de' });
  const first = (await appLogin('app2@test.de')).data;
  const c = app.client();

  const second = await c.post('/api/auth/app/refresh', { refresh_token: first.refresh_token });
  assert.equal(second.status, 200);
  assert.notEqual(second.data.refresh_token, first.refresh_token);
  assert.equal((await c.get('/api/auth/me', bearer(second.data.access_token))).status, 200);

  // The old token once more → stolen: session blocked, the new pair is worthless too
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: first.refresh_token })).status, 401);
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: second.data.refresh_token })).status, 401);
  assert.equal((await c.get('/api/auth/me', bearer(second.data.access_token))).status, 401);

  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: 'unsinn' })).status, 401);
  assert.equal((await c.post('/api/auth/app/refresh', {})).status, 401);
});

test('Wiederverwendung wird auch nach mehreren Rotationen erkannt', opts, async () => {
  await seedUser({ email: 'app2b@test.de' });
  const first = (await appLogin('app2b@test.de')).data;
  const c = app.client();
  // The thief rotates twice; after that the victim presents their old token
  const t2 = (await c.post('/api/auth/app/refresh', { refresh_token: first.refresh_token })).data;
  const t3 = (await c.post('/api/auth/app/refresh', { refresh_token: t2.refresh_token })).data;
  assert.ok(t3.refresh_token);
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: first.refresh_token })).status, 401);
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: t3.refresh_token })).status, 401, 'Sitzung des Diebs gesperrt');
  assert.equal((await c.get('/api/auth/me', bearer(t3.access_token))).status, 401);
});

test('App-Logout beendet die Sitzung; „überall abmelden“ im Browser auch die App', opts, async () => {
  await seedUser({ email: 'app3@test.de' });
  const c = app.client();

  const a = (await appLogin('app3@test.de')).data;
  assert.equal((await c.post('/api/auth/app/logout', { refresh_token: a.refresh_token })).status, 200);
  assert.equal((await c.get('/api/auth/me', bearer(a.access_token))).status, 401);
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: a.refresh_token })).status, 401);

  const b = (await appLogin('app3@test.de')).data;
  const browser = app.client();
  await browser.login('app3@test.de');
  assert.equal((await browser.post('/api/auth/logout-all')).status, 200);
  assert.equal((await c.get('/api/auth/me', bearer(b.access_token))).status, 401);
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: b.refresh_token })).status, 401);
});

test('Geräteliste: nur eigene Sitzungen, aktuelle markiert, abmelden; nicht per API-Token', opts, async () => {
  await seedUser({ email: 'app4@test.de' });
  await seedUser({ email: 'app5@test.de' });
  const c = app.client();
  const mine = (await appLogin('app4@test.de', { device_name: 'Pixel' })).data;
  const other = (await appLogin('app4@test.de', { device_name: 'Tablet' })).data;
  const foreign = (await appLogin('app5@test.de')).data;

  const list = await c.get('/api/auth/app/sessions', bearer(mine.access_token));
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.data.map((s) => s.device_name).sort(), ['Pixel', 'Tablet']);
  assert.equal(list.data.data.find((s) => s.device_name === 'Pixel').current, true);
  assert.equal(list.data.data.find((s) => s.device_name === 'Tablet').current, false);
  assert.ok(!('refresh_hash' in list.data.data[0]), 'keine Token-Hashes');

  const foreignId = (await c.get('/api/auth/app/sessions', bearer(foreign.access_token))).data.data[0].id;
  assert.equal((await c.del(`/api/auth/app/sessions/${foreignId}`, bearer(mine.access_token))).status, 404, 'fremde Sitzung');
  assert.equal((await c.get('/api/auth/me', bearer(foreign.access_token))).status, 200);

  const tabletId = list.data.data.find((s) => s.device_name === 'Tablet').id;
  assert.equal((await c.del(`/api/auth/app/sessions/${tabletId}`, bearer(mine.access_token))).status, 200);
  assert.equal((await c.get('/api/auth/me', bearer(other.access_token))).status, 401);
  assert.equal((await c.del('/api/auth/app/sessions/abc', bearer(mine.access_token))).status, 404);

  // An API token of the same user does not see the devices
  const browser = app.client();
  await browser.login('app4@test.de');
  const token = (await browser.post('/api/api-tokens', { password: PASSWORD, name: 'CI' })).data.data.token;
  assert.equal((await c.get('/api/auth/app/sessions', bearer(token))).status, 403);
});

test('Passwortwechsel aus der App setzt kein Browser-Cookie und beendet die App-Sitzung; /logout beendet sie auch', opts, async () => {
  await seedUser({ email: 'app8@test.de' });
  const c = app.client();
  const a = (await appLogin('app8@test.de')).data;
  const changed = await c.put('/api/settings/password', { current: PASSWORD, next: 'Neues-Passwort-42' }, bearer(a.access_token));
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal(changed.headers.getSetCookie().length, 0, 'keine 30-Tage-Sitzung außerhalb der Geräteliste');
  assert.equal((await c.get('/api/auth/me', bearer(a.access_token))).status, 401);
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: a.refresh_token })).status, 401);

  const b = (await app.client().post('/api/auth/app/login', { email: 'app8@test.de', password: 'Neues-Passwort-42' })).data;
  assert.equal((await c.post('/api/auth/logout', undefined, bearer(b.access_token))).status, 200);
  assert.equal((await c.post('/api/auth/app/refresh', { refresh_token: b.refresh_token })).status, 401, 'App-Sitzung mit beendet');
});

test('Geräteliste blendet Sitzungen mit veralteter Token-Version aus (z. B. nach Wiederherstellung)', opts, async () => {
  const { user } = await seedUser({ email: 'app9@test.de' });
  const a = (await appLogin('app9@test.de')).data;
  const b = (await appLogin('app9@test.de')).data;
  const c = app.client();
  assert.equal((await c.get('/api/auth/app/sessions', bearer(b.access_token))).data.data.length, 2);
  // Like backup.js after a restore: raise the token version without touching app_sessions
  await require('../helpers/testDb').db.run('UPDATE users SET token_version = token_version + 1 WHERE id=?', user.id);
  assert.equal((await c.get('/api/auth/me', bearer(a.access_token))).status, 401);
  const fresh = (await appLogin('app9@test.de')).data;
  const list = await c.get('/api/auth/app/sessions', bearer(fresh.access_token));
  assert.equal(list.data.data.length, 1, 'nur die neue Sitzung');
});

test('Firmenwahl per X-Company-Id gilt nur für eigene Firmen', opts, async () => {
  const own = await seedUser({ email: 'app6@test.de', companyName: 'Eigene GmbH' });
  const foreign = await seedUser({ email: 'app7@test.de', companyName: 'Fremde GmbH' });
  const { access_token: access } = (await appLogin('app6@test.de')).data;
  const c = app.client();
  const me = await c.get('/api/auth/me', { headers: { authorization: `Bearer ${access}`, 'x-company-id': String(foreign.company.id) } });
  assert.equal(me.status, 200);
  assert.equal(me.data.company.id, own.company.id, 'fremde Firma wird ignoriert');
});
