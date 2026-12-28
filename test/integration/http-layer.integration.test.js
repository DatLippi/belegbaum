'use strict';

/**
 * E2E: HTTP security layer – security headers/CSP,
 * CSRF protection via Sec-Fetch-Site/Origin, rate limit for public links (tracking pixel exempt),
 * safe attachment downloads and API specification only for signed-in users (if configured).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const PUBLIC_MAX = 5;

let app;
let owner;
let ownClient;
let foreignClient;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_RATELIMIT_PUBLIC_MAX: String(PUBLIC_MAX) });
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'layer@test.de', companyName: 'Layer GmbH' });
  await seedUser({ email: 'fremd@test.de', companyName: 'Fremd GmbH' });
  owner = app.client();
  await owner.login('layer@test.de');
  ownClient = (await owner.post('/api/clients', { name: 'Eigener Kunde' })).data.data;
  const other = app.client();
  await other.login('fremd@test.de');
  foreignClient = (await other.post('/api/clients', { name: 'Fremder Kunde' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('1.2: Security-Header auf App und API, kein X-Powered-By, CSP-Modus umschaltbar', opts, async () => {
  const { CSP } = require('../../src/securityHeaders');
  for (const url of ['/', '/api/health', '/docs']) {
    const res = await app.client().get(url);
    assert.equal(res.headers.get('content-security-policy'), CSP, url);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('strict-transport-security'), null, 'HSTS nur in Produktion über HTTPS');
  }
  assert.match(CSP, /script-src 'self'(;|$)/, 'keine Inline-Skripte');
  process.env.BELEGBAUM_CSP = 'report-only';
  try {
    const res = await app.client().get('/');
    assert.equal(res.headers.get('content-security-policy'), null);
    assert.equal(res.headers.get('content-security-policy-report-only'), CSP);
  } finally {
    delete process.env.BELEGBAUM_CSP;
  }
});

test('1.3: CSRF – schreibende Cookie-Anfragen von fremden Websites werden abgelehnt', opts, async () => {
  const post = (headers) => owner.post('/api/clients', { name: 'CSRF-Test' }, { headers });
  assert.equal((await post({ 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await post({ 'Sec-Fetch-Site': 'same-site' })).status, 403, 'Subdomain gilt als fremd');
  assert.equal((await owner.del(`/api/clients/${ownClient.id}`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await post({ 'Sec-Fetch-Site': 'same-origin' })).status, 201, 'eigene Oberfläche');
  assert.equal((await post({ 'Sec-Fetch-Site': 'none' })).status, 201, 'direkte Eingabe');
  assert.equal((await post({})).status, 201, 'Clients ohne Fetch-Metadaten (curl, Integrationen)');
  assert.equal((await owner.get('/api/clients', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200, 'Lesen bleibt erlaubt');
  // Login CSRF (the attacker signs the victim in with their own account)
  const login = await app.client().post('/api/auth/login', { email: 'layer@test.de', password: 'geheim123' }, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(login.status, 403);

  // No browser sends API tokens by itself – not affected
  const token = (await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'Integration' })).data.data.token;
  const api = app.client();
  api.headers.Authorization = `Bearer ${token}`;
  assert.equal((await api.post('/api/clients', { name: 'Per Token' }, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 201);

  // Older browsers without Sec-Fetch-Site: Origin against BELEGBAUM_PUBLIC_URL
  process.env.BELEGBAUM_PUBLIC_URL = 'https://belegbaum.example';
  try {
    assert.equal((await post({ Origin: 'https://angreifer.example' })).status, 403);
    assert.equal((await post({ Origin: 'https://belegbaum.example' })).status, 201);
  } finally {
    delete process.env.BELEGBAUM_PUBLIC_URL;
  }
  process.env.BELEGBAUM_CSRF = 'off';
  try {
    assert.equal((await post({ 'Sec-Fetch-Site': 'cross-site' })).status, 201, 'Notausgang');
  } finally {
    delete process.env.BELEGBAUM_CSRF;
  }
});

test('2.3: API-Spezifikation lässt sich auf Angemeldete beschränken', opts, async () => {
  assert.equal((await app.client().get('/api/openapi.json')).status, 200, 'außerhalb der Produktion öffentlich (Standard)');
  process.env.BELEGBAUM_PUBLIC_API_DOCS = '0';
  try {
    assert.equal((await app.client().get('/api/openapi.json')).status, 401);
    const spec = await owner.get('/api/openapi.json');
    assert.equal(spec.status, 200);
    assert.ok(spec.data.paths['/api/auth/logout-all']);
    assert.equal((await app.client().get('/docs')).status, 200, 'der Viewer selbst bleibt erreichbar');
  } finally {
    delete process.env.BELEGBAUM_PUBLIC_API_DOCS;
  }
  const { apiDocsPublic } = require('../../src/securityHeaders');
  assert.equal(apiDocsPublic({ NODE_ENV: 'production' }), false);
  assert.equal(apiDocsPublic({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_API_DOCS: '1' }), true);
});

test('2.2: Anhänge – aktive Inhalte nur als Binärdatei, Verknüpfung nur mit eigenen Datensätzen', opts, async () => {
  const upload = (name, type, content, entityId = ownClient.id) => {
    const form = new FormData();
    form.append('entity', 'client');
    form.append('entity_id', String(entityId));
    form.append('file', new Blob([content], { type }), name);
    return owner.request('POST', '/api/attachments', { form });
  };
  const html = await upload('boese.html', 'text/html', '<script>alert(1)</script>');
  assert.equal(html.status, 201);
  const dl = await owner.request('GET', `/api/attachments/${html.data.data.id}/download`, { raw: true });
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.match(dl.headers.get('content-disposition'), /^attachment;/);

  const pdf = await upload('beleg.pdf', 'application/pdf', '%PDF-1.4');
  const dlPdf = await owner.request('GET', `/api/attachments/${pdf.data.data.id}/download`, { raw: true });
  assert.equal(dlPdf.headers.get('content-type'), 'application/pdf', 'unbedenkliche Typen bleiben erhalten');

  const { db } = require('../helpers/testDb');
  const before = (await db.get('SELECT COUNT(*) AS n FROM attachments')).n;
  const foreign = await upload('fremd.txt', 'text/plain', 'x', foreignClient.id);
  assert.equal(foreign.status, 400, 'fremder Kunde als Verknüpfung');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM attachments')).n, before, 'nichts gespeichert');
});

test('3.5: Schreibende API-Anfragen nur mit JSON oder Multipart, Zahlungs-Webhooks ausgenommen', opts, async () => {
  const cookie = [...owner.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const send = (url, type, body) => fetch(app.base + url, { method: 'POST', headers: { 'Content-Type': type, Cookie: cookie }, body });
  assert.equal((await send('/api/clients', 'text/plain', '{"name":"Formular"}')).status, 415);
  assert.equal((await send('/api/clients', 'application/x-www-form-urlencoded', 'name=Formular')).status, 415);
  assert.equal((await send('/api/clients', 'application/json; charset=utf-8', '{"name":"JSON"}')).status, 201);
  const empty = await fetch(app.base + '/api/clients', { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(empty.status, 400, 'ohne Körper: normale Validierung statt 415');
  assert.notEqual((await send('/api/pay/webhook/999/abc', 'text/plain', 'x')).status, 415, 'Anbieter bestimmen das Format');
});

test('3.14: Download-Dateiname mit Anführungszeichen/Umlauten bricht den Header nicht', opts, async () => {
  const form = new FormData();
  form.append('entity', 'client');
  form.append('entity_id', String(ownClient.id));
  form.append('file', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'Übersicht "Q1".pdf');
  const up = await owner.request('POST', '/api/attachments', { form });
  assert.equal(up.status, 201);
  const dl = await owner.request('GET', `/api/attachments/${up.data.data.id}/download`, { raw: true });
  assert.equal(dl.headers.get('content-disposition'), `attachment; filename="_bersicht _Q1_.pdf"; filename*=UTF-8''%C3%9Cbersicht%20%22Q1%22.pdf`);
});

test('1.5: Öffentliche Links sind begrenzt, das Zähl-Pixel liefert trotzdem immer das GIF', opts, async () => {
  const anon = app.client();
  for (let i = 0; i < PUBLIC_MAX; i += 1) {
    assert.equal((await anon.get('/api/public/invoice/unbekannt')).status, 404);
  }
  const limited = await anon.get('/api/public/invoice/unbekannt');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  const pixel = await anon.request('GET', `/api/public/track/${'a'.repeat(32)}.gif`, { raw: true });
  assert.equal(pixel.status, 200);
  assert.equal(pixel.headers.get('content-type'), 'image/gif');
});
