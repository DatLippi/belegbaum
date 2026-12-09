'use strict';

/**
 * E2E: E-Mail-Öffnungs-Tracking (Zähl-Pixel).
 * Standardmäßig aus (DSGVO); Pixel nur bei aktivem Schalter UND gesetzter BELEGBAUM_PUBLIC_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.BELEGBAUM_PUBLIC_URL = 'https://belege.example.test';
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

const GIF_MAGIC = 'GIF89a';

let app;
let db;
let a;
let b;
let viewer;
let clientA;
let invoiceA;

const newInvoice = async (client, cl) => (await client.post('/api/invoices', {
  client_id: cl.id,
  items: [{ description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 }],
})).data.data;

const logRow = (id) => db.get('SELECT * FROM email_log WHERE id=?', id);
const pixel = (token) => a.request('GET', `/api/public/track/${token}.gif`, { raw: true });

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  const companyA = (await seedUser({ email: 'a@test.de', companyName: 'Firma A' })).company;
  await seedUser({ email: 'b@test.de', companyName: 'Firma B' });
  await seedUser({ email: 'viewer@test.de', companyId: companyA.id, role: 'viewer' });
  a = app.client();
  await a.login('a@test.de');
  b = app.client();
  await b.login('b@test.de');
  viewer = app.client();
  await viewer.login('viewer@test.de');
  clientA = (await a.post('/api/clients', { name: 'Kunde A', email: 'kunde@example.test' })).data.data;
  invoiceA = await newInvoice(a, clientA);
});

test.after(async () => {
  if (app) await app.close();
});

test('Standard: Tracking ist aus, Mail bekommt keinen Token', opts, async () => {
  const settings = (await a.get('/api/email/settings')).data.data;
  assert.equal(settings.track_email_opens, false);
  assert.equal(settings.tracking_available, true);

  const res = await a.post(`/api/invoices/${invoiceA.id}/email`, {});
  assert.equal(res.status, 200);
  const log = (await a.get(`/api/email/log?entity=invoice&entity_id=${invoiceA.id}`)).data.data;
  assert.equal(log.length, 1);
  assert.equal(log[0].status, 'simulated');
  assert.equal(log[0].tracked, false);
  assert.equal(log[0].opened_at, null);
  assert.equal((await logRow(log[0].id)).tracking_token, null);
});

test('Viewer darf die Tracking-Einstellung nicht ändern', opts, async () => {
  const res = await viewer.put('/api/email/settings', { track_email_opens: true });
  assert.equal(res.status, 403);
  assert.equal((await a.get('/api/email/settings')).data.data.track_email_opens, false);
});

test('Schalter an: Versand erzeugt Token, Pixel setzt opened_at einmalig und zählt hoch', opts, async () => {
  assert.equal((await a.put('/api/email/settings', { track_email_opens: true })).status, 200);
  assert.equal((await a.get('/api/email/settings')).data.data.track_email_opens, true);
  assert.equal((await a.get('/api/settings/company')).data.data.track_email_opens, true);

  const inv = await newInvoice(a, clientA);
  const res = await a.post(`/api/invoices/${inv.id}/email`, {});
  assert.equal(res.status, 200);

  const log = (await a.get(`/api/email/log?entity=invoice&entity_id=${inv.id}`)).data.data;
  assert.equal(log.length, 1);
  assert.equal(log[0].tracked, true);
  assert.equal(log[0].opened_at, null);
  assert.equal(log[0].open_count, 0);
  assert.ok(!('tracking_token' in log[0]), 'Token wird nie ausgeliefert');

  const row = await logRow(log[0].id);
  assert.match(row.tracking_token, /^[a-f0-9]{32}$/);

  const statusBefore = (await a.get(`/api/invoices/${inv.id}`)).data.data.status;
  assert.equal(statusBefore, 'sent');

  const first = await pixel(row.tracking_token);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/gif');
  assert.match(first.headers.get('cache-control'), /no-store/);
  assert.equal(first.data.subarray(0, 6).toString('latin1'), GIF_MAGIC);

  const afterFirst = await logRow(row.id);
  assert.ok(afterFirst.opened_at, 'opened_at gesetzt');
  assert.equal(afterFirst.open_count, 1);

  await new Promise((r) => setTimeout(r, 20));
  await pixel(row.tracking_token);
  const afterSecond = await logRow(row.id);
  assert.equal(afterSecond.open_count, 2);
  assert.equal(new Date(afterSecond.opened_at).getTime(), new Date(afterFirst.opened_at).getTime(), 'opened_at bleibt die erste Öffnung');

  // Deckel beim Zählen
  await db.run('UPDATE email_log SET open_count=1000 WHERE id=?', row.id);
  await pixel(row.tracking_token);
  assert.equal((await logRow(row.id)).open_count, 1000);

  // Rechnungsstatus bleibt unverändert
  assert.equal((await a.get(`/api/invoices/${inv.id}`)).data.data.status, statusBefore);

  // Anzeige über das Versandprotokoll
  const shown = (await a.get(`/api/email/log?entity=invoice&entity_id=${inv.id}`)).data.data[0];
  assert.ok(shown.opened_at);
  assert.equal(shown.open_count, 1000);
});

test('Unbekannter oder ungültiger Token: gleiches GIF, keine Änderung in der DB', opts, async () => {
  const known = await pixel('00000000000000000000000000000000');
  const bogus = await pixel('nicht-vorhanden');
  const before = await db.get('SELECT COALESCE(SUM(open_count),0)::int AS n, COUNT(opened_at)::int AS opened FROM email_log');
  const unknown = await pixel('ffffffffffffffffffffffffffffffff');
  const after = await db.get('SELECT COALESCE(SUM(open_count),0)::int AS n, COUNT(opened_at)::int AS opened FROM email_log');

  for (const r of [known, bogus, unknown]) {
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/gif');
    assert.equal(r.headers.get('cache-control'), known.headers.get('cache-control'));
  }
  assert.deepEqual(known.data, unknown.data);
  assert.deepEqual(known.data, bogus.data);
  assert.deepEqual(before, after);
});

test('Pixel ändert den Rechnungsstatus nie (auch nicht sent -> viewed)', opts, async () => {
  const inv = await newInvoice(a, clientA);
  await a.post(`/api/invoices/${inv.id}/email`, {});
  const row = await db.get(`SELECT * FROM email_log WHERE entity='invoice' AND entity_id=?`, inv.id);
  await pixel(row.tracking_token);
  const after = (await a.get(`/api/invoices/${inv.id}`)).data.data;
  assert.equal(after.status, 'sent');
  assert.equal(after.effective_status, 'sent');
});

test('Schalter wieder aus: neue Mails ohne Token', opts, async () => {
  assert.equal((await a.put('/api/email/settings', { track_email_opens: false })).status, 200);
  const inv = await newInvoice(a, clientA);
  await a.post(`/api/invoices/${inv.id}/email`, {});
  const row = await db.get(`SELECT * FROM email_log WHERE entity='invoice' AND entity_id=?`, inv.id);
  assert.equal(row.tracking_token, null);
});

test('Ohne BELEGBAUM_PUBLIC_URL entsteht auch bei aktivem Schalter kein Token', opts, async () => {
  await a.put('/api/email/settings', { track_email_opens: true });
  const saved = process.env.BELEGBAUM_PUBLIC_URL;
  delete process.env.BELEGBAUM_PUBLIC_URL;
  try {
    assert.equal((await a.get('/api/email/settings')).data.data.tracking_available, false);
    const inv = await newInvoice(a, clientA);
    await a.post(`/api/invoices/${inv.id}/email`, {});
    const row = await db.get(`SELECT * FROM email_log WHERE entity='invoice' AND entity_id=?`, inv.id);
    assert.equal(row.tracking_token, null);
  } finally {
    process.env.BELEGBAUM_PUBLIC_URL = saved;
    await a.put('/api/email/settings', { track_email_opens: false });
  }
});

test('Mandantentrennung: E-Mail-Log und Einstellung sind je Firma getrennt', opts, async () => {
  const logB = (await b.get('/api/email/log')).data.data;
  assert.equal(logB.length, 0, 'Firma B sieht keine Mails von A');
  assert.equal((await b.get(`/api/email/log?entity=invoice&entity_id=${invoiceA.id}`)).data.data.length, 0);
  assert.equal((await b.get('/api/email/settings')).data.data.track_email_opens, false);
  assert.equal((await b.get('/api/email/log?entity_id=abc')).status, 400);

  // Einstellung von A wirkt nicht auf B
  await a.put('/api/email/settings', { track_email_opens: true });
  assert.equal((await b.get('/api/email/settings')).data.data.track_email_opens, false);
  await a.put('/api/email/settings', { track_email_opens: false });
});
