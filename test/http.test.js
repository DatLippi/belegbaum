'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter, LoginThrottle, clientIp, logIp, safePath, requestLogger } = require('../src/http');

test('Zahlungs-Token und Webhook-Schlüssel erscheinen nicht in HTTP-Logs', () => {
  const token = '0123456789abcdef';
  assert.equal(safePath(`/api/pay/return/${token}?x=1`), '/api/pay/return/[redacted]');
  assert.equal(safePath(`/api/pay/cancel/${token}`), '/api/pay/cancel/[redacted]');
  assert.equal(safePath(`/api/pay/webhook/7/${token}`), '/api/pay/webhook/7/[redacted]');
  assert.equal(safePath('/api/payments?invoice_id=2'), '/api/payments?invoice_id=2');
  const messages = [];
  const handlers = {};
  requestLogger({ logger: Object.assign(Object.create(console), { log: (line) => messages.push(JSON.parse(line)) }) })(
    { id: 'r-1', method: 'POST', originalUrl: `/api/pay/webhook/7/${token}`, ip: '127.0.0.1' },
    { statusCode: 400, on: (event, fn) => { handlers[event] = fn; } },
    () => {}
  );
  handlers.finish();
  assert.equal(messages[0].path, '/api/pay/webhook/7/[redacted]');
  assert.ok(!JSON.stringify(messages).includes(token));
});

test('Token öffentlicher Beleglinks und des Zähl-Pixels erscheinen nicht in Logs', () => {
  const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  assert.equal(safePath(`/api/public/invoice/${token}`), '/api/public/invoice/[redacted]');
  assert.equal(safePath(`/api/public/invoice/${token}/pdf?download=1`), '/api/public/invoice/[redacted]/pdf');
  assert.equal(safePath(`/api/public/quote/${token}/approve`), '/api/public/quote/[redacted]/approve');
  assert.equal(safePath(`/api/public/track/${token}.gif`), '/api/public/track/[redacted].gif');
  assert.equal(safePath('/api/public/unbekannt/x'), '/api/public/unbekannt/x');
});

test('contentDisposition: Dateiname bricht den Header nicht, Umlaute über filename*', () => {
  const { contentDisposition } = require('../src/http');
  assert.equal(contentDisposition('attachment', 'RE-2026-001.pdf'), `attachment; filename="RE-2026-001.pdf"; filename*=UTF-8''RE-2026-001.pdf`);
  const evil = contentDisposition('inline', 'RE"1\r\nSet-Cookie: x=1.pdf');
  assert.ok(!/[\r\n]/.test(evil), 'kein Zeilenumbruch im Header');
  assert.equal(evil, `inline; filename="RE_1  Set-Cookie: x=1.pdf"; filename*=UTF-8''RE%221%20%20Set-Cookie%3A%20x%3D1.pdf`);
  assert.equal(contentDisposition('attachment', 'Übersicht (Q1).pdf'), `attachment; filename="_bersicht (Q1).pdf"; filename*=UTF-8''%C3%9Cbersicht%20%28Q1%29.pdf`);
  assert.equal(contentDisposition('attachment', ''), `attachment; filename="download"; filename*=UTF-8''download`);
});

test('RateLimiter: erlaubt bis max und blockiert danach', () => {
  const rl = new RateLimiter({ windowMs: 60000, max: 3 });
  const t0 = 1_000_000;
  assert.equal(rl.check('a', t0).allowed, true);
  assert.equal(rl.check('a', t0).allowed, true);
  assert.equal(rl.check('a', t0).allowed, true);
  const blocked = rl.check('a', t0);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfter >= 1);
});

test('RateLimiter: verschiedene Schlüssel sind unabhängig', () => {
  const rl = new RateLimiter({ windowMs: 60000, max: 1 });
  assert.equal(rl.check('a', 0).allowed, true);
  assert.equal(rl.check('b', 0).allowed, true);
  assert.equal(rl.check('a', 0).allowed, false);
});

test('RateLimiter: nach Fensterablauf wieder frei', () => {
  const rl = new RateLimiter({ windowMs: 1000, max: 1 });
  assert.equal(rl.check('a', 0).allowed, true);
  assert.equal(rl.check('a', 500).allowed, false);
  assert.equal(rl.check('a', 1000).allowed, true);
});

test('RateLimiter: reset gibt Schlüssel frei', () => {
  const rl = new RateLimiter({ windowMs: 1000, max: 1 });
  rl.check('a', 0);
  assert.equal(rl.check('a', 0).allowed, false);
  rl.reset('a');
  assert.equal(rl.check('a', 0).allowed, true);
});

test('LoginThrottle: sperrt nach maxAttempts', () => {
  const lt = new LoginThrottle({ maxAttempts: 3, lockMs: 60000 });
  const t0 = 0;
  assert.equal(lt.isLocked('k', t0), false);
  lt.fail('k', t0);
  lt.fail('k', t0);
  assert.equal(lt.isLocked('k', t0), false);
  lt.fail('k', t0);
  assert.equal(lt.isLocked('k', t0), true);
  assert.ok(lt.retryAfter('k', t0) > 0);
});

test('clientIp: ignoriert X-Forwarded-For ohne trust proxy (kein Spoofing)', () => {
  const req = {
    headers: { 'x-forwarded-for': '11.22.33.44' },
    ip: '1.2.3.4',
    socket: { remoteAddress: '::ffff:1.2.3.4' },
  };
  assert.equal(clientIp(req), '1.2.3.4');
});

test('clientIp: nutzt req.ip, wenn ein Proxy ihn korrekt gesetzt hat', () => {
  const req = {
    headers: {},
    ip: '::ffff:203.0.113.9',
    socket: { remoteAddress: '10.0.0.1' },
  };
  assert.equal(clientIp(req), '203.0.113.9');
});

test('clientIp: Fallback auf remoteAddress', () => {
  const req = { headers: {}, ip: undefined, socket: { remoteAddress: '10.1.2.3' } };
  assert.equal(clientIp(req), '10.1.2.3');
});

test('LoginThrottle: Sperre läuft ab, reset hebt auf', () => {
  const lt = new LoginThrottle({ maxAttempts: 1, lockMs: 1000 });
  lt.fail('k', 0);
  assert.equal(lt.isLocked('k', 0), true);
  assert.equal(lt.isLocked('k', 1000), false);
  lt.fail('k', 2000);
  lt.reset('k');
  assert.equal(lt.isLocked('k', 2000), false);
});

test('LoginThrottle: Speicher begrenzt, abgelaufene Einträge werden entfernt', () => {
  const lt = new LoginThrottle({ maxAttempts: 5, lockMs: 1000, maxEntries: 100 });
  for (let i = 0; i < 5000; i++) lt.fail(`k${i}`, 0);
  assert.ok(lt.state.size <= 100, `Größe ${lt.state.size}`);
  lt.prune(5000);
  assert.equal(lt.state.size, 0);
  for (let i = 0; i < 5; i++) lt.fail('x', 10000);
  assert.equal(lt.isLocked('x', 10001), true, 'Sperre wirkt weiter');
});

test('sanitizeJson: einzelne Surrogate/NUL ersetzt, „__proto__“ bleibt eigene Eigenschaft', () => {
  const { sanitizeJson, wellFormed } = require('../src/http');
  assert.equal(wellFormed('a\u0000b\ud800c 😀'), 'ab�c 😀');
  const out = sanitizeJson(JSON.parse('{"__proto__":{"admin":true},"n":"x\\udc00","l":["\\ud83d"]}'));
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.equal(/** @type {any} */ (out).admin, undefined);
  assert.equal(JSON.stringify(out), JSON.stringify(JSON.parse('{"__proto__":{"admin":true},"n":"x\\ufffd","l":["\\ufffd"]}')));
});

test('limitKeyIp: IPv6 auf /64, IPv4-mapped als IPv4', () => {
  const { limitKeyIp } = require('../src/http');
  assert.equal(limitKeyIp({ ip: '1.2.3.4' }), '1.2.3.4');
  assert.equal(limitKeyIp({ ip: '::ffff:1.2.3.4' }), '1.2.3.4');
  assert.equal(limitKeyIp({ ip: '2001:db8:1:2:3:4:5:6' }), '2001:db8:1:2::/64');
  assert.equal(limitKeyIp({ ip: '2001:db8:1:2::9' }), limitKeyIp({ ip: '2001:0db8:0001:0002:ffff::1' }), 'gleiches /64');
});

test('LoginThrottle mit Ablage: Sperre übersteht Neustart, Schlüssel nur gehasht, reset löscht', async () => {
  const rows = new Map();
  const store = {
    save: async (h, e) => rows.set(h, { ...e }),
    remove: async (h) => rows.delete(h),
    get: async (h) => rows.get(h) || null,
    load: async () => [...rows].map(([keyHash, e]) => ({ keyHash, ...e })),
    prune: async () => {},
  };
  const now = Date.now();
  const a = new LoginThrottle({ maxAttempts: 2, lockMs: 60000, store });
  a.fail('mail|1.2.3.4', now);
  a.fail('mail|1.2.3.4', now);
  await a.flush();
  assert.equal(rows.size, 1);
  assert.ok(![...rows.keys()][0].includes('1.2.3.4'), 'kein Klartext-Schlüssel in der Ablage');

  // „Neustart“: neuer Prozess ohne Speicherstand – lädt die Sperre zurück
  const b = new LoginThrottle({ maxAttempts: 2, lockMs: 60000, store });
  assert.equal(b.isLocked('mail|1.2.3.4', now), false);
  assert.equal(await b.restore(now), 1);
  assert.equal(b.isLocked('mail|1.2.3.4', now + 1000), true);

  // andere Instanz: sieht die Sperre über die Ablage, ohne restore
  const c = new LoginThrottle({ maxAttempts: 2, lockMs: 60000, store });
  assert.equal(await c.isLockedShared('mail|1.2.3.4', now + 1000), true);
  assert.equal(await c.isLockedShared('anders|1.2.3.4', now + 1000), false);

  b.reset('mail|1.2.3.4');
  await b.flush();
  assert.equal(rows.size, 0);
});

test('logIp: Anfrage-Protokoll kürzt IP-Adressen standardmäßig (BELEGBAUM_LOG_IP)', () => {
  const v4 = { ip: '203.0.113.57' };
  const v6 = { ip: '2001:db8:abcd:12:1::7' };
  assert.equal(logIp(v4, {}), '203.0.113.0/24');
  assert.equal(logIp({ ip: '::ffff:198.51.100.9' }, {}), '198.51.100.0/24');
  assert.equal(logIp(v6, {}), '2001:db8:abcd::/48');
  assert.equal(logIp({ ip: '::1' }, {}), '0:0:0::/48');
  assert.equal(logIp(v4, { BELEGBAUM_LOG_IP: 'voll' }), '203.0.113.57');
  assert.equal(logIp(v4, { BELEGBAUM_LOG_IP: 'aus' }), undefined);
});

test('requestLogger: schreibt standardmäßig keine vollständige IP-Adresse', (t) => {
  const vorher = process.env.BELEGBAUM_LOG_IP;
  delete process.env.BELEGBAUM_LOG_IP;
  t.after(() => { if (vorher !== undefined) process.env.BELEGBAUM_LOG_IP = vorher; });
  const messages = [];
  const handlers = {};
  requestLogger({ logger: Object.assign(Object.create(console), { log: (line) => messages.push(JSON.parse(line)) }) })(
    { id: 'r-2', method: 'GET', originalUrl: '/api/invoices', ip: '203.0.113.57' },
    { statusCode: 200, on: (event, fn) => { handlers[event] = fn; } },
    () => {}
  );
  handlers.finish();
  assert.equal(messages[0].ip, '203.0.113.0/24');
  assert.ok(!JSON.stringify(messages).includes('203.0.113.57'));
});
