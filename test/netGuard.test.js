'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const netGuard = require('../src/netGuard');

test('netGuard: internal and reserved addresses are recognised (IPv4, IPv6, IPv4-mapped)', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '168.63.129.16', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::', '::1', '[::1]', 'fe80::1', 'fd00::1', 'fc00::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', 'ff02::1', 'kein-ip',
  ]) {
    assert.equal(netGuard.isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(netGuard.isPrivateAddress(ip), false, ip);
  }
});

test('netGuard: allowlist for host names, IPs and networks; off switch', () => {
  const env = { BELEGBAUM_OUTBOUND_ALLOW: 'Mail.Intern, 127.0.0.1 ,192.168.10.0/24' };
  assert.equal(netGuard.isAllowed('mail.intern', '10.0.0.5', env), true, 'host name (regardless of upper/lower case)');
  assert.equal(netGuard.isAllowed('mail.intern.', '10.0.0.5', env), true, 'trailing dot');
  assert.equal(netGuard.isAllowed('anders', '127.0.0.1', env), true, 'IP');
  assert.equal(netGuard.isAllowed('anders', '192.168.10.7', env), true, 'network');
  assert.equal(netGuard.isAllowed('anders', '192.168.11.7', env), false, 'outside the network');
  assert.equal(netGuard.isAllowed('anders', '10.0.0.5', {}), false);
  assert.equal(netGuard.isAllowed('anders', '8.8.8.8', {}), true, 'public address');
  assert.equal(netGuard.isAllowed('anders', '10.0.0.5', { BELEGBAUM_OUTBOUND_ALLOW_PRIVATE: '1' }), true);
});

test('netGuard: BELEGBAUM_OUTBOUND_BLOCK makes the public address of the server internal', async (t) => {
  const env = { BELEGBAUM_OUTBOUND_BLOCK: '8.8.4.4, 2606:4700::7,,9.9.9.0/24,typo,1.1.1.1/40' };
  for (const ip of ['8.8.4.4', '::ffff:8.8.4.4', '::8.8.4.4', '[::808:404]', '[2606:4700::7]', '9.9.9.200']) assert.equal(netGuard.isAllowed('mail.example.org', ip, env), false, ip);
  assert.deepEqual(netGuard.blockList(env).invalid, ['typo', '1.1.1.1/40']);
  for (const ip of ['8.8.8.8', '2606:4700::8', '1.1.1.1']) assert.equal(netGuard.isAllowed('mail.example.org', ip, env), true, ip);
  assert.equal(netGuard.isAllowed('mail.example.org', '10.0.0.1', env), false, 'internal addresses stay blocked');
  assert.equal(netGuard.isAllowed('mail.example.org', '8.8.4.4', { ...env, BELEGBAUM_OUTBOUND_ALLOW: 'mail.example.org' }), true, 'allowed on purpose');
  assert.ok(netGuard.checkUrl('https://8.8.4.4/hook', env));
  process.env.BELEGBAUM_OUTBOUND_BLOCK = env.BELEGBAUM_OUTBOUND_BLOCK;
  t.after(() => delete process.env.BELEGBAUM_OUTBOUND_BLOCK);
  await assert.rejects(netGuard.resolvePublic('8.8.4.4'), { status: 400 });
});

test('netGuard.checkUrl: only public http(s) targets without credentials (without DNS)', () => {
  for (const url of [
    '', 'kein url', 'ftp://example.com/', 'file:///etc/passwd', 'https://nutzer:pw@example.com/', 'http://localhost:3000/',
    'http://api.localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'http://10.0.0.1/hook', 'http://169.254.169.254/latest',
    'http://[::ffff:127.0.0.1]/',
  ]) {
    assert.ok(netGuard.checkUrl(url, {}), `rejected: ${url}`);
  }
  assert.equal(netGuard.checkUrl('https://example.com/hook', {}), null);
  assert.equal(netGuard.checkUrl('http://hooks.example.org:8080/x?y=1', {}), null);
  assert.equal(netGuard.checkUrl('http://127.0.0.1:9000/', { BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1' }), null);
  assert.equal(netGuard.checkUrl('http://localhost:9000/', { BELEGBAUM_OUTBOUND_ALLOW: 'localhost' }), null);
});

test('netGuard.resolvePublic: IP literals and resolved names are checked', async () => {
  const is400 = (/** @type {any} */ e) => e.status === 400;
  await assert.rejects(netGuard.resolvePublic('127.0.0.1'), is400);
  await assert.rejects(netGuard.resolvePublic('localhost'), is400);
  await assert.rejects(netGuard.resolvePublic(''), is400);
  assert.deepEqual(await netGuard.resolvePublic('8.8.8.8'), { address: '8.8.8.8', family: 4 });
});

test('netGuard.lookup: returns an error instead of an address for internal targets', async () => {
  const result = await new Promise((resolve) => netGuard.lookup('localhost', { all: true }, (err, addr) => resolve({ err, addr })));
  assert.ok(result.err, 'error expected');
  assert.equal(result.addr, undefined);
});
