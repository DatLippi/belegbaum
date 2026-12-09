'use strict';

/**
 * E2E: Schutz vor SSRF und Dateizugriff – Webhooks, SMTP-Test und Firmenlogo
 * erreichen keine internen Ziele; bewusst freigegebene Ziele (BELEGBAUM_OUTBOUND_ALLOW) funktionieren weiter.
 * Ein lokaler HTTP-Server spielt das „interne“ Ziel und zählt, was ankommt.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let company;
let receiver;
let port;
const received = [];

/** Freier, sicher geschlossener Port (Verbindungen darauf schlagen sofort fehl). */
async function closedPort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port: p } = /** @type {net.AddressInfo} */ (srv.address());
  await new Promise((resolve) => srv.close(() => resolve(undefined)));
  return p;
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  ({ company } = await seedUser({ email: 'ssrf@test.de', companyName: 'SSRF GmbH' }));
  owner = app.client();
  await owner.login('ssrf@test.de');
  receiver = http.createServer((req, res) => {
    received.push({ path: req.url, signature: req.headers['x-belegbaum-signature'] });
    req.resume();
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/nach-redirect` });
      return res.end();
    }
    res.writeHead(200).end('ok');
  });
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', () => resolve(undefined)));
  ({ port } = /** @type {net.AddressInfo} */ (receiver.address()));
});

test.after(async () => {
  if (receiver) await new Promise((resolve) => receiver.close(resolve));
  if (app) await app.close();
});

const dispatch = (event = 'client.created') => require('../../src/webhooks').dispatch(company.id, event, { test: true });
const lastDelivery = (hookId) => db.get('SELECT status, error FROM webhook_deliveries WHERE webhook_id=? ORDER BY id DESC LIMIT 1', hookId);

test('1.8: Webhooks – interne Ziele werden beim Anlegen und Ändern abgelehnt', opts, async () => {
  for (const url of [
    `http://127.0.0.1:${port}/h`, 'http://localhost/h', 'http://[::1]/h', 'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.1/h', 'https://nutzer:pw@example.com/h', 'ftp://example.com/h',
  ]) {
    assert.equal((await owner.post('/api/webhooks', { url, event: '*' })).status, 400, url);
  }
  const ok = await owner.post('/api/webhooks', { url: 'https://example.com/hook', event: '*', active: false });
  assert.equal(ok.status, 201);
  const put = await owner.put(`/api/webhooks/${ok.data.data.id}`, { url: 'http://192.168.0.10/intern' });
  assert.equal(put.status, 400, 'auch beim Ändern (vorher ungeprüft)');
  assert.equal((await db.get('SELECT url FROM webhooks WHERE id=?', ok.data.data.id)).url, 'https://example.com/hook');
  assert.equal((await owner.del(`/api/webhooks/${ok.data.data.id}`)).status, 200);
});

test('1.8: Alt-Webhook auf internes Ziel wird bei der Zustellung blockiert (auch über Hostnamen)', opts, async () => {
  const legacy = await db.run(
    "INSERT INTO webhooks (company_id, url, event, secret, active) VALUES (?,?,'*','geheim',true)",
    company.id,
    `http://localhost:${port}/alt`
  );
  const before = received.length;
  await dispatch();
  const delivery = await lastDelivery(legacy.lastInsertRowid);
  assert.equal(delivery.status, null);
  assert.match(delivery.error, /interne Adresse/);
  assert.equal(received.length, before, 'der interne Dienst hat nichts erhalten');
  const { startupWarnings } = require('../../src/securityChecks');
  assert.ok((await startupWarnings()).some((w) => w.includes(`#${legacy.lastInsertRowid}`) && w.includes('Webhooks')), 'Startwarnung');
  await db.run('UPDATE webhooks SET active=false WHERE id=?', legacy.lastInsertRowid);
});

test('1.8: Freigegebenes internes Ziel funktioniert, Weiterleitungen werden nicht verfolgt', opts, async () => {
  process.env.BELEGBAUM_OUTBOUND_ALLOW = '127.0.0.1';
  try {
    const hook = await owner.post('/api/webhooks', { url: `http://127.0.0.1:${port}/ok`, event: '*' });
    assert.equal(hook.status, 201);
    const redirect = await owner.post('/api/webhooks', { url: `http://127.0.0.1:${port}/redirect`, event: '*' });
    assert.equal(redirect.status, 201);
    await dispatch();
    const ok = received.filter((r) => r.path === '/ok');
    assert.equal(ok.length, 1);
    assert.match(ok[0].signature, /^[0-9a-f]{64}$/, 'HMAC-Signatur mitgeschickt');
    assert.equal((await lastDelivery(hook.data.data.id)).status, 200);
    assert.equal((await lastDelivery(redirect.data.data.id)).status, 302, 'Weiterleitung wird nur protokolliert');
    assert.equal(received.filter((r) => r.path === '/nach-redirect').length, 0, 'und nicht verfolgt');
    await db.run('UPDATE webhooks SET active=false WHERE company_id=?', company.id);
  } finally {
    delete process.env.BELEGBAUM_OUTBOUND_ALLOW;
  }
});

test('1.8: SMTP – interner Server wird ohne Freigabe nicht kontaktiert', opts, async () => {
  const smtpPort = await closedPort();
  assert.equal((await owner.put('/api/email/settings', { smtp_host: '127.0.0.1', smtp_port: smtpPort })).status, 200);
  const blocked = await owner.post('/api/email/test', { to: 'empfaenger@example.com' });
  assert.equal(blocked.data.data.status, 'failed');
  assert.match(blocked.data.data.error, /interne Adresse/);
  const { startupWarnings } = require('../../src/securityChecks');
  assert.ok((await startupWarnings()).some((w) => w.startsWith('SMTP-Server') && w.includes(`#${company.id}`)), 'Startwarnung');

  process.env.BELEGBAUM_OUTBOUND_ALLOW = '127.0.0.1';
  try {
    const allowed = await owner.post('/api/email/test', { to: 'empfaenger@example.com' });
    assert.equal(allowed.data.data.status, 'failed', 'Port ist geschlossen');
    assert.doesNotMatch(allowed.data.data.error, /interne Adresse/, 'mit Freigabe wird tatsächlich verbunden');
  } finally {
    delete process.env.BELEGBAUM_OUTBOUND_ALLOW;
  }
  await owner.put('/api/email/settings', { smtp_host: '' });
});

test('1.7: Firmenlogo – nur Bild-Data-URLs; Alt-Werte blockieren weder Speichern noch PDF', opts, async () => {
  for (const logo of [`http://127.0.0.1:${port}/logo.png`, '/etc/passwd', '/dev/zero', 'data:image/svg+xml;base64,PHN2Zz4=']) {
    assert.equal((await owner.put('/api/settings/company', { logo })).status, 400, logo);
  }
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  assert.equal((await owner.put('/api/settings/company', { logo: png })).status, 200);
  assert.equal((await owner.put('/api/settings/company', { logo: '' })).status, 200, 'Logo entfernen');

  // Altbestand: Pfad aus der Zeit vor dem Fix – Speichern anderer Felder klappt, das PDF ignoriert das Logo
  await db.run("UPDATE companies SET logo='/dev/zero' WHERE id=?", company.id);
  const saved = await owner.put('/api/settings/company', { name: 'SSRF GmbH & Co. KG', logo: '/dev/zero' });
  assert.equal(saved.status, 200, 'unveränderter Alt-Wert blockiert das Formular nicht');
  const before = received.length;
  const pdf = await owner.request('GET', '/api/settings/pdf-preview', { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  const { startupWarnings } = require('../../src/securityChecks');
  assert.ok((await startupWarnings()).some((w) => w.includes(`#${company.id}`) && w.includes('Logo')), 'Startwarnung');

  await db.run('UPDATE companies SET logo=? WHERE id=?', `http://127.0.0.1:${port}/logo.png`, company.id);
  assert.equal((await owner.request('GET', '/api/settings/pdf-preview', { raw: true })).status, 200);
  assert.equal(received.length, before, 'kein Abruf der Logo-URL durch den Server');
  await db.run("UPDATE companies SET logo='' WHERE id=?", company.id);
});
