'use strict';

/**
 * E2E: interface language per user (users.locale) – /auth/me and PUT /settings/profile.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let viewer;
let other;
let company;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  company = (await seedUser({ email: 'owner@test.de', companyName: 'Sprach GmbH' })).company;
  await seedUser({ email: 'viewer@test.de', companyId: company.id, role: 'viewer' });
  await seedUser({ email: 'other@test.de', companyId: company.id, role: 'member' });
  owner = app.client();
  await owner.login('owner@test.de');
  viewer = app.client();
  await viewer.login('viewer@test.de');
  other = app.client();
  await other.login('other@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('/me liefert locale, Standard de', opts, async () => {
  const me = (await owner.get('/api/auth/me')).data;
  assert.equal(me.locale, 'de');
  assert.equal(me.user.locale, 'de');
});

test('PUT /settings/profile speichert die Sprache; /me spiegelt sie', opts, async () => {
  const res = await owner.put('/api/settings/profile', { locale: 'en' });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.locale, 'en');
  const me = (await owner.get('/api/auth/me')).data;
  assert.equal(me.locale, 'en');
  assert.equal(me.user.locale, 'en');
  // The company language (documents/portal/mails) stays untouched
  const comp = (await owner.get('/api/settings/company')).data.data;
  assert.equal(comp.locale, 'de');
});

test('Profiländerung ohne locale lässt die Sprache unverändert', opts, async () => {
  const res = await owner.put('/api/settings/profile', { name: 'Neuer Name' });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.locale, 'en');
  assert.equal(res.data.data.name, 'Neuer Name');
});

test('ungültige Sprache -> 400, nichts wird geändert', opts, async () => {
  for (const bad of ['fr', 'EN', '', 'de-DE', 5, {}]) {
    const res = await owner.put('/api/settings/profile', { locale: bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  assert.equal((await owner.get('/api/auth/me')).data.locale, 'en');
});

test('viewer darf die eigene Sprache ändern, andere Benutzer bleiben unberührt', opts, async () => {
  const res = await viewer.put('/api/settings/profile', { locale: 'en' });
  assert.equal(res.status, 200);
  assert.equal((await viewer.get('/api/auth/me')).data.locale, 'en');
  assert.equal((await other.get('/api/auth/me')).data.locale, 'de', 'anderer Benutzer der Firma unverändert');
  await owner.put('/api/settings/profile', { locale: 'de' });
  assert.equal((await owner.get('/api/auth/me')).data.locale, 'de');
  assert.equal((await viewer.get('/api/auth/me')).data.locale, 'en', 'Änderung des Owners wirkt nicht auf den viewer');
});

test('Fehlermeldungen: Sprache des Benutzers, Header der Oberfläche hat Vorrang, auch vor dem Login', opts, async () => {
  assert.equal((await other.get('/api/invoices/999999')).data.error, 'Rechnung nicht gefunden');
  assert.equal((await other.put('/api/settings/profile', { locale: 'en' })).status, 200);
  try {
    assert.equal((await other.get('/api/invoices/999999')).data.error, 'Invoice not found');
    const imp = (await other.post('/api/import/clients', { csv: 'Name;E-Mail\n;x@y.de' })).data.data;
    assert.equal(imp.errors[0].message, 'Name missing', 'Zeilenfehler des Imports');
    await viewer.put('/api/settings/profile', { locale: 'de' }); // an earlier test sets the viewer to English
    const perm = await viewer.post('/api/clients', { name: 'X' });
    assert.equal(perm.status, 403);
    assert.match(perm.data.error, /^Keine Berechtigung/, 'viewer hat Deutsch');
    // The header of the displayed interface takes precedence (e.g. language change before saving)
    const de = await other.request('GET', '/api/invoices/999999', { headers: { 'X-UI-Locale': 'de' } });
    assert.equal(de.data.error, 'Rechnung nicht gefunden');
  } finally {
    await other.put('/api/settings/profile', { locale: 'de' });
  }
  const anon = app.client();
  const res = await anon.request('GET', '/api/invoices', { headers: { 'X-UI-Locale': 'en' } });
  assert.equal(res.status, 401);
  assert.equal(res.data.error, 'Not signed in');
  const denied = await viewer.request('POST', '/api/clients', { body: { name: 'X' }, headers: { 'X-UI-Locale': 'en' } });
  assert.equal(denied.data.error, 'Not permitted: write access for “Clients” required.');
});
