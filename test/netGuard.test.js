'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const netGuard = require('../src/netGuard');

test('netGuard: interne und reservierte Adressen werden erkannt (IPv4, IPv6, IPv4-mapped)', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::', '::1', '[::1]', 'fe80::1', 'fd00::1', 'fc00::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', 'ff02::1', 'kein-ip',
  ]) {
    assert.equal(netGuard.isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(netGuard.isPrivateAddress(ip), false, ip);
  }
});

test('netGuard: Allowlist für Hostnamen, IPs und Netze; Abschalter', () => {
  const env = { BELEGBAUM_OUTBOUND_ALLOW: 'Mail.Intern, 127.0.0.1 ,192.168.10.0/24' };
  assert.equal(netGuard.isAllowed('mail.intern', '10.0.0.5', env), true, 'Hostname (ohne Groß-/Kleinschreibung)');
  assert.equal(netGuard.isAllowed('mail.intern.', '10.0.0.5', env), true, 'abschließender Punkt');
  assert.equal(netGuard.isAllowed('anders', '127.0.0.1', env), true, 'IP');
  assert.equal(netGuard.isAllowed('anders', '192.168.10.7', env), true, 'Netz');
  assert.equal(netGuard.isAllowed('anders', '192.168.11.7', env), false, 'außerhalb des Netzes');
  assert.equal(netGuard.isAllowed('anders', '10.0.0.5', {}), false);
  assert.equal(netGuard.isAllowed('anders', '8.8.8.8', {}), true, 'öffentliche Adresse');
  assert.equal(netGuard.isAllowed('anders', '10.0.0.5', { BELEGBAUM_OUTBOUND_ALLOW_PRIVATE: '1' }), true);
});

test('netGuard.checkUrl: nur öffentliche http(s)-Ziele ohne Zugangsdaten (ohne DNS)', () => {
  for (const url of [
    '', 'kein url', 'ftp://example.com/', 'file:///etc/passwd', 'https://nutzer:pw@example.com/', 'http://localhost:3000/',
    'http://api.localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'http://10.0.0.1/hook', 'http://169.254.169.254/latest',
    'http://[::ffff:127.0.0.1]/',
  ]) {
    assert.ok(netGuard.checkUrl(url, {}), `abgelehnt: ${url}`);
  }
  assert.equal(netGuard.checkUrl('https://example.com/hook', {}), null);
  assert.equal(netGuard.checkUrl('http://hooks.example.org:8080/x?y=1', {}), null);
  assert.equal(netGuard.checkUrl('http://127.0.0.1:9000/', { BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1' }), null);
  assert.equal(netGuard.checkUrl('http://localhost:9000/', { BELEGBAUM_OUTBOUND_ALLOW: 'localhost' }), null);
});

test('netGuard.resolvePublic: IP-Literale und aufgelöste Namen werden geprüft', async () => {
  const is400 = (/** @type {any} */ e) => e.status === 400;
  await assert.rejects(netGuard.resolvePublic('127.0.0.1'), is400);
  await assert.rejects(netGuard.resolvePublic('localhost'), is400);
  await assert.rejects(netGuard.resolvePublic(''), is400);
  assert.deepEqual(await netGuard.resolvePublic('8.8.8.8'), { address: '8.8.8.8', family: 4 });
});

test('netGuard.lookup: liefert für interne Ziele einen Fehler statt einer Adresse', async () => {
  const result = await new Promise((resolve) => netGuard.lookup('localhost', { all: true }, (err, addr) => resolve({ err, addr })));
  assert.ok(result.err, 'Fehler erwartet');
  assert.equal(result.addr, undefined);
});
