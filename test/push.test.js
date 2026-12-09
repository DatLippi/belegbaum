'use strict';

/**
 * Unit-Tests für Push (ADR-0012): Zugangsdaten, signiertes Zugriffs-Token, Versand an FCM, Fehlerbehandlung, Nachrichteninhalt.
 * Empfänger und Auslöser mit Datenbank prüft `test/integration/http-push.integration.test.js`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const push = require('../src/push');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const credentialsJson = (extra = {}) =>
  JSON.stringify({ project_id: 'belegbaum-test', client_email: 'push@belegbaum-test.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://evil.example/token', ...extra });

/** Umgebung setzen, Zwischenspeicher leeren, Übertragung ersetzen; danach alles zurück. */
function withPush(t, env, transport) {
  const before = process.env.BELEGBAUM_FCM_CREDENTIALS;
  if (env === undefined) delete process.env.BELEGBAUM_FCM_CREDENTIALS;
  else process.env.BELEGBAUM_FCM_CREDENTIALS = env;
  push.reset();
  push.setTransport(transport || null);
  t.after(() => {
    if (before === undefined) delete process.env.BELEGBAUM_FCM_CREDENTIALS;
    else process.env.BELEGBAUM_FCM_CREDENTIALS = before;
    push.reset();
    push.setTransport(null);
  });
}

test('Zugangsdaten: leer = Push aus ohne Problem, kaputte Angaben = Push aus mit Hinweis', () => {
  assert.deepEqual(push.readCredentials({}), { credentials: null, problem: null });
  assert.deepEqual(push.readCredentials({ BELEGBAUM_FCM_CREDENTIALS: '   ' }), { credentials: null, problem: null });
  for (const raw of ['{kaputt', '{}', credentialsJson({ private_key: '' }), credentialsJson({ project_id: 'Gross Und Leer' }), '/gibt/es/nicht.json']) {
    const r = push.readCredentials({ BELEGBAUM_FCM_CREDENTIALS: raw });
    assert.equal(r.credentials, null, raw.slice(0, 40));
    assert.match(r.problem, /BELEGBAUM_FCM_CREDENTIALS.*Push ist abgeschaltet/, raw.slice(0, 40));
  }
});

test('Zugangsdaten: JSON-Text oder Dateipfad; die token_uri der Datei wird nicht übernommen', () => {
  const inline = push.readCredentials({ BELEGBAUM_FCM_CREDENTIALS: credentialsJson() });
  assert.equal(inline.problem, null);
  assert.deepEqual(Object.keys(inline.credentials).sort(), ['client_email', 'private_key', 'project_id']);

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fcm-')), 'konto.json');
  fs.writeFileSync(file, credentialsJson());
  assert.equal(push.readCredentials({ BELEGBAUM_FCM_CREDENTIALS: file }).credentials.project_id, 'belegbaum-test');
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('isEnabled / configProblem folgen der Umgebung', (t) => {
  withPush(t, undefined);
  assert.equal(push.isEnabled(), false);
  assert.equal(push.configProblem({}), null);
  withPush(t, credentialsJson());
  assert.equal(push.isEnabled(), true);
  withPush(t, '{kaputt');
  assert.equal(push.isEnabled(), false);
  assert.ok(push.configProblem({ BELEGBAUM_FCM_CREDENTIALS: '{kaputt' }));
});

test('Versand: signiertes Konto-JWT holt ein Zugriffs-Token, die Nachricht geht mit Bearer an das feste FCM-Ziel', async (t) => {
  const calls = [];
  withPush(t, credentialsJson(), async (req) => {
    calls.push(req);
    if (req.url === 'https://oauth2.googleapis.com/token') return { status: 200, json: { access_token: 'ya29.test', expires_in: 3600 } };
    return { status: 200, json: { name: 'projects/belegbaum-test/messages/1' } };
  });

  const outcome = await push.sendToToken('T'.repeat(30), { title: 'Titel', body: 'Text', data: { event: 'payment_received' } });
  assert.equal(outcome, 'ok');
  assert.equal(calls.length, 2);

  // Token-Anfrage: feste Adresse (nicht die der Datei), Grant-Typ, Signatur prüfbar mit dem öffentlichen Schlüssel
  const form = new URLSearchParams(calls[0].body);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [head, claims, sig] = form.get('assertion').split('.');
  assert.equal(JSON.parse(Buffer.from(head, 'base64url').toString()).alg, 'RS256');
  const c = JSON.parse(Buffer.from(claims, 'base64url').toString());
  assert.equal(c.iss, 'push@belegbaum-test.iam.gserviceaccount.com');
  assert.equal(c.scope, 'https://www.googleapis.com/auth/firebase.messaging');
  assert.equal(c.aud, 'https://oauth2.googleapis.com/token');
  assert.ok(c.exp - c.iat <= 3600);
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(sig, 'base64url')));

  // Sendeanfrage
  assert.equal(calls[1].url, 'https://fcm.googleapis.com/v1/projects/belegbaum-test/messages:send');
  assert.equal(calls[1].headers.Authorization, 'Bearer ya29.test');
  const body = JSON.parse(calls[1].body);
  assert.equal(body.message.token, 'T'.repeat(30));
  assert.deepEqual(body.message.notification, { title: 'Titel', body: 'Text' });
  assert.deepEqual(body.message.data, { event: 'payment_received' });
});

test('Zugriffs-Token wird wiederverwendet; bei 401 einmal erneuert und wiederholt', async (t) => {
  let tokenRequests = 0;
  let rejectOnce = false;
  withPush(t, credentialsJson(), async (req) => {
    if (req.url.endsWith('/token')) {
      tokenRequests += 1;
      return { status: 200, json: { access_token: `tok${tokenRequests}`, expires_in: 3600 } };
    }
    if (rejectOnce) {
      rejectOnce = false;
      return { status: 401, json: { error: { status: 'UNAUTHENTICATED' } } };
    }
    return { status: 200, json: {} };
  });
  const message = { title: 'a', body: 'b', data: {} };
  await push.sendToToken('A'.repeat(30), message);
  await push.sendToToken('B'.repeat(30), message);
  assert.equal(tokenRequests, 1, 'zweiter Versand nutzt das gemerkte Token');

  rejectOnce = true;
  assert.equal(await push.sendToToken('C'.repeat(30), message), 'ok');
  assert.equal(tokenRequests, 2, 'nach 401 neues Token geholt');
});

test('Gleichzeitige Sendungen holen nur ein Zugriffs-Token (single-flight)', async (t) => {
  let tokenRequests = 0;
  withPush(t, credentialsJson(), async (req) => {
    if (req.url.endsWith('/token')) {
      tokenRequests += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { status: 200, json: { access_token: 'x', expires_in: 3600 } };
    }
    return { status: 200, json: {} };
  });
  const message = { title: 'a', body: 'b', data: {} };
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => push.sendToToken(`${i}`.repeat(30), message)));
  assert.deepEqual(new Set(results), new Set(['ok']));
  assert.equal(tokenRequests, 1);
});

test('Fehlerfälle: totes Token wird gemeldet, sonstige Fehler werfen, fehlgeschlagene Anmeldung ebenso', async (t) => {
  /** @type {{ status: number, json: any }} */
  let fcm = { status: 404, json: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } };
  withPush(t, credentialsJson(), async (req) => (req.url.endsWith('/token') ? { status: 200, json: { access_token: 'x', expires_in: 3600 } } : fcm));
  const message = { title: 'a', body: 'b', data: {} };
  assert.equal(await push.sendToToken('A'.repeat(30), message), 'dead');

  fcm = { status: 500, json: { error: { status: 'INTERNAL' } } };
  await assert.rejects(push.sendToToken('A'.repeat(30), message), /HTTP 500/);

  push.reset();
  push.setTransport(async () => ({ status: 400, json: { error: 'invalid_grant' } }));
  process.env.BELEGBAUM_FCM_CREDENTIALS = credentialsJson();
  await assert.rejects(push.sendToToken('A'.repeat(30), message), /Zugriffs-Token nicht erhalten/);
});

test('isDeadToken: nur abgemeldete/ungültige Registrierungstoken, nicht jeder 400er', () => {
  assert.equal(push.isDeadToken(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), true);
  assert.equal(push.isDeadToken(404, null), false, 'ein 404 ohne UNREGISTERED (falsches Projekt, Proxy) löscht nichts');
  assert.equal(push.isDeadToken(404, { error: { status: 'NOT_FOUND', message: 'Requested entity was not found.' } }), false);
  assert.equal(push.isDeadToken(200, { error: { details: [{ errorCode: 'UNREGISTERED' }] } }), true);
  assert.equal(push.isDeadToken(400, { error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } }), true);
  assert.equal(push.isDeadToken(400, { error: { status: 'INVALID_ARGUMENT', message: 'Invalid JSON payload' } }), false);
  assert.equal(push.isDeadToken(500, { error: { status: 'INTERNAL' } }), false);
  assert.equal(push.isDeadToken(403, null), false);
});

test('Nachricht: nur Ereignis, Firma und ID; Texte in der Sprache des Geräts, ohne Beträge oder Namen', () => {
  const de = push.buildMessage('payment_received', 7, { entity: 'invoice', id: 42 }, 'de');
  assert.deepEqual(de.data, { event: 'payment_received', company_id: '7', entity: 'invoice', id: '42' });
  assert.equal(de.title, 'Zahlung eingegangen');
  const en = push.buildMessage('quote_accepted', 7, { entity: 'quote', id: 3 }, 'en');
  assert.equal(en.title, 'Quote accepted');
  assert.equal(push.buildMessage('quote_accepted', 7, undefined, 'fr').title, 'Angebot angenommen', 'unbekannte Sprache: Deutsch');

  // Unbekannte Entität oder nicht ganzzahlige ID gelangen nicht in die Nachricht
  assert.deepEqual(push.buildMessage('payment_received', 7, { entity: 'client; DROP', id: 1 }, 'de').data, { event: 'payment_received', company_id: '7' });
  assert.deepEqual(push.buildMessage('invoice_overdue', 7, { entity: 'invoices', id: 1.5 }, 'de').data, { event: 'invoice_overdue', company_id: '7', entity: 'invoices' });
  for (const id of push.EVENT_IDS) {
    for (const locale of ['de', 'en']) {
      const m = push.buildMessage(id, 1, { entity: 'invoice', id: 1 }, locale);
      assert.doesNotMatch(`${m.title} ${m.body}`, /\d|€|EUR/, `${id}/${locale}: keine Zahlen oder Beträge im Text`);
      assert.ok(Object.values(m.data).every((v) => typeof v === 'string'), 'FCM verlangt Zeichenketten in data');
    }
  }
});

test('Ohne Zugangsdaten sind notify und notifyAsync stille No-ops', async (t) => {
  let called = false;
  withPush(t, undefined, async () => {
    called = true;
    return { status: 200, json: {} };
  });
  assert.deepEqual(await push.notify(1, 'payment_received'), { sent: 0, removed: 0, failed: 0 });
  assert.equal(push.notifyAsync(1, 'payment_received'), undefined);
  assert.equal(await push.notifyOverdue({ id: 1 }), 0);
  await push.idle();
  assert.equal(called, false);
});

test('Die echte Übertragung spricht nur die festen Google-Hosts an und folgt keinen Weiterleitungen', async (t) => {
  const seen = [];
  const original = global.fetch;
  global.fetch = /** @type {any} */ (async (/** @type {any} */ url, /** @type {any} */ init) => {
    seen.push({ host: new URL(String(url)).hostname, redirect: init.redirect });
    return { status: 200, text: async () => JSON.stringify({ access_token: 'x', expires_in: 3600 }) };
  });
  t.after(() => {
    global.fetch = original;
  });
  withPush(t, credentialsJson());

  assert.equal(await push.sendToToken('A'.repeat(30), { title: 'a', body: 'b', data: {} }), 'ok');
  assert.deepEqual(seen.map((s) => s.host), ['oauth2.googleapis.com', 'fcm.googleapis.com']);
  assert.ok(seen.every((s) => s.redirect === 'error'));
});
