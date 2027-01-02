'use strict';

/**
 * Protection against SSRF for outgoing connections to targets that users configure (webhooks, SMTP).
 * Loopback, private, link-local and other non-public addresses are rejected. The check covers the IP actually
 * resolved – the connection then goes to exactly this checked address (no second DNS lookup, hence no DNS
 * rebinding either).
 *
 * In offline mode (`BELEGBAUM_OFFLINE=1`, see offline.js) `resolvePublic` and `lookup` reject every target.
 *
 * `BELEGBAUM_OUTBOUND_BLOCK=198.51.100.7,…` adds IP addresses or networks to the internal ones: the public address of the server itself,
 * through which services would be reachable that a firewall in front of the server hides. deploy/belegbaum-host sets it.
 *
 * Exceptions for self-hosted installations with targets that are internal on purpose:
 *  - `BELEGBAUM_OUTBOUND_ALLOW=mail.intern,10.0.0.5,192.168.10.0/24` – host names (exact, without a port),
 *    IP addresses or IPv4 networks, comma-separated.
 *  - `BELEGBAUM_OUTBOUND_ALLOW_PRIVATE=1` – switch the check off completely (only for single-tenant installations).
 */

const dns = require('dns');
const net = require('net');

const { httpError } = require('./errorHandler');
const offline = require('./offline');

/** Non-public networks (`net.BlockList` automatically checks IPv4-mapped IPv6 against the IPv4 rules). */
const BLOCKED = new net.BlockList();
/** @type {Array<[string, number]>} */
const BLOCKED_V4 = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private (RFC 1918)
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // Loopback
  ['169.254.0.0', 16], // link-local (including cloud metadata 169.254.169.254)
  ['168.63.129.16', 32], // platform service of Azure, formally public
  ['172.16.0.0', 12], // private (RFC 1918)
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private (RFC 1918)
  ['198.18.0.0', 15], // benchmark networks
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // Multicast
  ['240.0.0.0', 4], // reserved including broadcast
];
/** @type {Array<[string, number]>} */
const BLOCKED_V6 = [
  ['::', 128], // unspecified
  ['::1', 128], // Loopback
  ['64:ff9b::', 96], // NAT64 (can reach internal IPv4 targets)
  ['100::', 64], // Discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // Unique Local
  ['fe80::', 10], // Link-Local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // Multicast
  // Addresses that embed an IPv4 address or are redirected through one (otherwise a detour to internal IPv4 targets)
  ['64:ff9b:1::', 48], // local NAT64
  ['2002::', 16], // 6to4
  ['2001::', 32], // Teredo
];
for (const [prefix, bits] of BLOCKED_V4) BLOCKED.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of BLOCKED_V6) BLOCKED.addSubnet(prefix, bits, 'ipv6');

const familyOf = (ip) => (net.isIPv6(ip) ? 'ipv6' : 'ipv4');

/** true if the IP is not public (or not a valid IP at all). */
function isPrivateAddress(ip) {
  const addr = String(ip || '').replace(/^\[|\]$/g, '');
  if (!net.isIP(addr)) return true;
  if (BLOCKED.check(addr, familyOf(addr))) return true;
  // Treat IPv4-compatible IPv6 addresses (::a.b.c.d or ::7f00:1) like the embedded IPv4 address
  const v4 = embeddedV4(addr);
  return !!v4 && BLOCKED.check(v4, 'ipv4');
}

/** Embedded IPv4 from an IPv4-compatible IPv6 address (first 96 bits zero) or null. */
function embeddedV4(addr) {
  if (!net.isIPv6(addr)) return null;
  let text = addr.toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted[1].split('.').map(Number);
    text = text.slice(0, -dotted[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail = ''] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right].map((g) => parseInt(g, 16) || 0);
  if (groups.slice(0, 6).some((g) => g !== 0)) return null;
  return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
}

/** Host names without the trailing dot and in lower case (for matching against the allowlist). */
const normHost = (host) => String(host || '').trim().replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** Allowlist from BELEGBAUM_OUTBOUND_ALLOW: host names and IP addresses/networks. */
function allowList(env = process.env) {
  const hosts = new Set();
  const ips = new net.BlockList();
  for (const entry of String(env.BELEGBAUM_OUTBOUND_ALLOW || '').split(',').map((e) => e.trim()).filter(Boolean)) {
    const [addr, bits] = entry.split('/');
    if (net.isIP(addr)) {
      if (bits !== undefined) ips.addSubnet(addr, Number(bits), familyOf(addr));
      else ips.addAddress(addr, familyOf(addr));
    } else {
      hosts.add(normHost(entry));
    }
  }
  return { hosts, ips };
}

/** Additional internal addresses and networks from BELEGBAUM_OUTBOUND_BLOCK; `invalid` names entries without effect. */
function blockList(env = process.env) {
  const ips = new net.BlockList();
  const invalid = [];
  for (const entry of String(env.BELEGBAUM_OUTBOUND_BLOCK || '').split(',').map((e) => e.trim()).filter(Boolean)) {
    const [, addr = '', bits] = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(entry) || [];
    const max = { 4: 32, 6: 128 }[net.isIP(addr)] || 0;
    if (!max || Number(bits || 0) > max) invalid.push(entry);
    else ips.addSubnet(addr, bits === undefined ? max : Number(bits), familyOf(addr));
  }
  return { ips, invalid };
}

/** Is `address` one of the additional internal addresses? */
function isBlockedHere(address, env = process.env) {
  const addr = String(address || '').replace(/^\[|\]$/g, '');
  if (!net.isIP(addr)) return false;
  const { ips } = blockList(env);
  const v4 = embeddedV4(addr);
  return ips.check(addr, familyOf(addr)) || (!!v4 && ips.check(v4, 'ipv4'));
}

const guardDisabled = (env = process.env) => env.BELEGBAUM_OUTBOUND_ALLOW_PRIVATE === '1';

/** May a connection be made to `address` (resolved IP) for the configured host `host`? */
function isAllowed(host, address, env = process.env) {
  if (guardDisabled(env) || !(isPrivateAddress(address) || isBlockedHere(address, env))) return true;
  const allow = allowList(env);
  if (allow.hosts.has(normHost(host))) return true;
  const addr = String(address).replace(/^\[|\]$/g, '');
  return net.isIP(addr) > 0 && allow.ips.check(addr, familyOf(addr));
}

const blockedError = (host) =>
  httpError(
    400,
    `Target ${host} points to an internal address and is blocked. ` +
      'For intentionally internal targets set BELEGBAUM_OUTBOUND_ALLOW.'
  );

/**
 * Resolve host names and allow only public (or released) addresses.
 * @returns {Promise<{ address: string, family: number }>} the first checked address
 */
async function resolvePublic(host) {
  offline.assertOnline();
  const name = normHost(host);
  if (!name) throw httpError(400, 'No target host given.');
  const addresses = net.isIP(name) ? [{ address: name, family: net.isIP(name) }] : await dns.promises.lookup(name, { all: true });
  if (!addresses.length || addresses.some((a) => !isAllowed(name, a.address))) throw blockedError(name);
  return addresses[0];
}

/**
 * `lookup` function for `http(s).request`: resolves, rejects internal targets and passes only checked
 * addresses to the connection (supports `all: true`, as Node uses it for "Happy Eyeballs").
 */
function lookup(hostname, options, callback) {
  try {
    offline.assertOnline();
  } catch (err) {
    return callback(err);
  }
  const opts = typeof options === 'number' ? { family: options } : options || {};
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = /** @type {dns.LookupAddress[]} */ (/** @type {unknown} */ (addresses));
    if (!list.length || list.some((a) => !isAllowed(hostname, a.address))) return callback(blockedError(hostname));
    if (opts.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

/**
 * DNS queries for the check of a sender address (src/senderCheck.js): short time limit, blocked in offline mode. They only read entries;
 * nothing connects to the addresses in them.
 */
function dnsQueries() {
  offline.assertOnline();
  const resolver = new dns.promises.Resolver({ timeout: 2500, tries: 2 });
  return {
    txt: async (name) => (await resolver.resolveTxt(name)).map((parts) => parts.join('')),
    mx: async (name) => (await resolver.resolveMx(name)).map((r) => r.exchange),
    a: (name) => resolver.resolve4(name),
    aaaa: (name) => resolver.resolve6(name),
  };
}

/**
 * Checks a URL entered by the user when saving (without a DNS query): only http(s), no credentials in the
 * URL, no `localhost` and no internal IP as a literal. `lookup` checks the resolved address again on
 * every delivery.
 * @returns {string|null} error message or null
 */
function checkUrl(value, env = process.env) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch (_) {
    return 'Valid http(s) URL required';
  }
  if (!['http:', 'https:'].includes(url.protocol)) return 'Valid http(s) URL required';
  if (url.username || url.password) return 'The URL must not contain credentials.';
  const host = normHost(url.hostname);
  if (!host) return 'Valid http(s) URL required';
  if (guardDisabled(env) || allowList(env).hosts.has(host)) return null;
  if (host === 'localhost' || host.endsWith('.localhost')) return 'Internal targets (localhost) are not allowed.';
  if (net.isIP(host) && !isAllowed(host, host, env)) return 'Internal IP addresses are not allowed as a target.';
  return null;
}

module.exports = { isPrivateAddress, isAllowed, resolvePublic, dnsQueries, lookup, checkUrl, allowList, blockList };
