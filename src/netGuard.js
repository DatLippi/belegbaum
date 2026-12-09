'use strict';

/**
 * Schutz vor SSRF bei ausgehenden Verbindungen zu Zielen, die Benutzer konfigurieren (Webhooks, SMTP).
 * Abgelehnt werden Loopback-, private, Link-Local- und sonstige nicht öffentliche
 * Adressen. Geprüft wird die tatsächlich aufgelöste IP – die Verbindung geht anschließend genau an diese
 * geprüfte Adresse (kein zweiter DNS-Lookup, damit auch kein DNS-Rebinding).
 *
 * Im Offline-Betrieb (`BELEGBAUM_OFFLINE=1`, siehe offline.js) lehnen `resolvePublic` und `lookup` jedes Ziel ab.
 *
 * Ausnahmen für selbstgehostete Installationen mit bewusst internen Zielen:
 *  - `BELEGBAUM_OUTBOUND_ALLOW=mail.intern,10.0.0.5,192.168.10.0/24` – Hostnamen (exakt, ohne Port),
 *    IP-Adressen oder IPv4-Netze, kommagetrennt.
 *  - `BELEGBAUM_OUTBOUND_ALLOW_PRIVATE=1` – Prüfung ganz abschalten (nur für Einzelmandanten-Installationen).
 */

const dns = require('dns');
const net = require('net');

const { httpError } = require('./errorHandler');
const offline = require('./offline');

/** Nicht öffentliche Netze (IPv4-mapped IPv6 prüft `net.BlockList` automatisch gegen die IPv4-Regeln). */
const BLOCKED = new net.BlockList();
/** @type {Array<[string, number]>} */
const BLOCKED_V4 = [
  ['0.0.0.0', 8], // „dieses Netz“
  ['10.0.0.0', 8], // privat (RFC 1918)
  ['100.64.0.0', 10], // Carrier-Grade-NAT
  ['127.0.0.0', 8], // Loopback
  ['169.254.0.0', 16], // Link-Local (u. a. Cloud-Metadaten 169.254.169.254)
  ['172.16.0.0', 12], // privat (RFC 1918)
  ['192.0.0.0', 24], // IETF-Protokollzuweisungen
  ['192.0.2.0', 24], // Dokumentation
  ['192.168.0.0', 16], // privat (RFC 1918)
  ['198.18.0.0', 15], // Benchmark-Netze
  ['198.51.100.0', 24], // Dokumentation
  ['203.0.113.0', 24], // Dokumentation
  ['224.0.0.0', 4], // Multicast
  ['240.0.0.0', 4], // reserviert inkl. Broadcast
];
/** @type {Array<[string, number]>} */
const BLOCKED_V6 = [
  ['::', 128], // unspezifiziert
  ['::1', 128], // Loopback
  ['64:ff9b::', 96], // NAT64 (kann interne IPv4-Ziele erreichen)
  ['100::', 64], // Discard
  ['2001:db8::', 32], // Dokumentation
  ['fc00::', 7], // Unique Local
  ['fe80::', 10], // Link-Local
  ['fec0::', 10], // Site-Local (veraltet)
  ['ff00::', 8], // Multicast
  // Adressen, die eine IPv4-Adresse einbetten bzw. darüber umgeleitet werden (sonst Umweg zu internen IPv4-Zielen)
  ['64:ff9b:1::', 48], // lokales NAT64
  ['2002::', 16], // 6to4
  ['2001::', 32], // Teredo
];
for (const [prefix, bits] of BLOCKED_V4) BLOCKED.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of BLOCKED_V6) BLOCKED.addSubnet(prefix, bits, 'ipv6');

const familyOf = (ip) => (net.isIPv6(ip) ? 'ipv6' : 'ipv4');

/** true, wenn die IP nicht öffentlich ist (oder gar keine gültige IP). */
function isPrivateAddress(ip) {
  const addr = String(ip || '').replace(/^\[|\]$/g, '');
  if (!net.isIP(addr)) return true;
  if (BLOCKED.check(addr, familyOf(addr))) return true;
  // IPv4-kompatible IPv6-Adressen (::a.b.c.d bzw. ::7f00:1) wie die eingebettete IPv4-Adresse behandeln
  const v4 = embeddedV4(addr);
  return !!v4 && BLOCKED.check(v4, 'ipv4');
}

/** Eingebettete IPv4 aus einer IPv4-kompatiblen IPv6-Adresse (erste 96 Bit null) oder null. */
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

/** Hostnamen ohne abschließenden Punkt und in Kleinbuchstaben (für den Abgleich mit der Allowlist). */
const normHost = (host) => String(host || '').trim().replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** Allowlist aus BELEGBAUM_OUTBOUND_ALLOW: Hostnamen sowie IP-Adressen/Netze. */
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

const guardDisabled = (env = process.env) => env.BELEGBAUM_OUTBOUND_ALLOW_PRIVATE === '1';

/** Darf zu `address` (aufgelöste IP) für den konfigurierten Host `host` verbunden werden? */
function isAllowed(host, address, env = process.env) {
  if (guardDisabled(env) || !isPrivateAddress(address)) return true;
  const allow = allowList(env);
  if (allow.hosts.has(normHost(host))) return true;
  const addr = String(address).replace(/^\[|\]$/g, '');
  return net.isIP(addr) > 0 && allow.ips.check(addr, familyOf(addr));
}

const blockedError = (host) =>
  httpError(
    400,
    `Ziel ${host} verweist auf eine interne Adresse und ist gesperrt. ` +
      'Für bewusst interne Ziele BELEGBAUM_OUTBOUND_ALLOW setzen.'
  );

/**
 * Hostnamen auflösen und nur öffentliche (bzw. freigegebene) Adressen zulassen.
 * @returns {Promise<{ address: string, family: number }>} die erste geprüfte Adresse
 */
async function resolvePublic(host) {
  offline.assertOnline();
  const name = normHost(host);
  if (!name) throw httpError(400, 'Kein Zielhost angegeben.');
  const addresses = net.isIP(name) ? [{ address: name, family: net.isIP(name) }] : await dns.promises.lookup(name, { all: true });
  if (!addresses.length || addresses.some((a) => !isAllowed(name, a.address))) throw blockedError(name);
  return addresses[0];
}

/**
 * `lookup`-Funktion für `http(s).request`: löst auf, lehnt interne Ziele ab und liefert nur geprüfte
 * Adressen an die Verbindung (unterstützt `all: true`, wie es Node für „Happy Eyeballs“ nutzt).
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
 * Prüft eine vom Benutzer eingegebene URL beim Speichern (ohne DNS-Abfrage): nur http(s), keine
 * Zugangsdaten in der URL, kein `localhost` und keine interne IP als Literal. Die aufgelöste Adresse
 * prüft `lookup` bei jeder Zustellung erneut.
 * @returns {string|null} Fehlermeldung oder null
 */
function checkUrl(value, env = process.env) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch (_) {
    return 'Gültige http(s)-URL erforderlich';
  }
  if (!['http:', 'https:'].includes(url.protocol)) return 'Gültige http(s)-URL erforderlich';
  if (url.username || url.password) return 'Die URL darf keine Zugangsdaten enthalten.';
  const host = normHost(url.hostname);
  if (!host) return 'Gültige http(s)-URL erforderlich';
  if (guardDisabled(env) || allowList(env).hosts.has(host)) return null;
  if (host === 'localhost' || host.endsWith('.localhost')) return 'Interne Ziele (localhost) sind nicht erlaubt.';
  if (net.isIP(host) && !isAllowed(host, host, env)) return 'Interne IP-Adressen sind als Ziel nicht erlaubt.';
  return null;
}

module.exports = { isPrivateAddress, isAllowed, resolvePublic, lookup, checkUrl, allowList };
