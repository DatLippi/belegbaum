'use strict';

/**
 * Checks the DNS entries of a sender address that decide whether mail lands in the spam folder: SPF (RFC 7208), DKIM (RFC 6376) and
 * DMARC (RFC 7489). Read-only; the queries come from `netGuard.dnsQueries()`.
 *
 * Result per entry: `ok`, `missing`, `wrong` or `unclear`, with a `code` that the interface explains
 * (`public/js/i18n/locales/settings.js`, `email.check.*`). `unclear` is an honest answer: a DKIM key can only be found with its selector,
 * and a provider may send from other servers than the one that takes the mail.
 */
const net = require('net');

/** Selectors of common providers, tried if none is given. A key found this way exists, but need not be the one in use. */
const COMMON_SELECTORS = ['default', 'dkim', 'mail', 'selector1', 'selector2', 'google', 's1', 's2', 'k1', 'key1'];

/** Providers whose addresses belong to them: nobody but the provider can set entries for these domains. */
const MAILBOX_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com', 'gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch', 'web.de', 't-online.de', 'magenta.de', 'freenet.de', 'posteo.de', 'mailbox.org',
  'outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'live.com', 'live.de', 'yahoo.com', 'yahoo.de', 'icloud.com', 'me.com', 'aol.com', 'arcor.de', 'proton.me', 'protonmail.com',
]);

const MAX_LOOKUPS = 10;
/** Upper limit for the whole check, whatever the name servers do. */
const DEADLINE_MS = 20000;

/** @typedef {{ txt: (name: string) => Promise<string[]>, mx: (name: string) => Promise<string[]>, a: (name: string) => Promise<string[]>, aaaa: (name: string) => Promise<string[]> }} Queries */
/** @typedef {{ status: 'ok' | 'missing' | 'wrong' | 'unclear', code: string, name: string, record: string, [extra: string]: any }} Finding */

const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND', 'NODATA', 'NXDOMAIN']);

/** Empty list if there is no entry; every other error means: could not be asked. */
async function ask(query, name) {
  try {
    return await query(name);
  } catch (e) {
    if (NO_RECORD.has(String(e.code))) return [];
    throw Object.assign(e, { dnsFailed: true });
  }
}

const HOST = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/i;
const SELECTOR = /^(?=.{1,100}$)[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/i;

/** A name may end with a dot (RFC 7208, 7.1). */
const withoutDot = (name) => name.replace(/\.$/, '');

/** Domain of an email address in ASCII, or an empty string. */
function domainOf(address) {
  const domain = String(address || '').trim().replace(/^.*@/, '').replace(/>$/, '');
  if (!String(address || '').includes('@')) return '';
  const ascii = require('url').domainToASCII(domain).toLowerCase();
  return HOST.test(ascii) ? ascii : '';
}

/* --- SPF --- */

const isSpf = (txt) => /^v=spf1( |$)/i.test(txt);
/** Result of an SPF record that breaks the rules. */
const spfError = (code) => Object.assign(new Error(code), { spf: code });

const inNetwork = (ip, network, bits) => {
  const family = net.isIPv6(ip) ? 6 : 4;
  if (!ip || net.isIP(network) !== family) return false;
  const list = new net.BlockList();
  list.addSubnet(network, bits === undefined ? (family === 6 ? 128 : 32) : bits, family === 6 ? 'ipv6' : 'ipv4');
  return list.check(ip, family === 6 ? 'ipv6' : 'ipv4');
};

const prefix = (text, max) => {
  if (text === undefined) return undefined;
  if (!/^\d{1,3}$/.test(text) || Number(text) > max) throw spfError('spf_syntax');
  return Number(text);
};

/**
 * Follows a record and its includes. Checks the rules completely, even behind a match, so that an error at the end is found too.
 * @returns {Promise<{ listed: boolean, all: string }>} `listed`: one of `ips` may send; `all`: what applies to all other servers
 */
async function walkSpf(record, domain, ips, ctx) {
  let listed = false;
  let all = '';
  let redirect = '';
  const count = () => {
    ctx.lookups += 1;
    if (ctx.lookups > MAX_LOOKUPS) throw spfError('spf_too_many');
  };
  const hosts = async (host) => [...(await ask(ctx.dns.a, host)), ...(ips.some((ip) => net.isIPv6(ip)) ? await ask(ctx.dns.aaaa, host) : [])];
  for (const term of record.trim().split(/ +/).slice(1)) {
    const modifier = /^([a-z][a-z0-9_.-]*)=(.*)$/i.exec(term);
    if (modifier) {
      if (modifier[1].toLowerCase() === 'redirect') redirect = withoutDot(modifier[2]);
      continue;
    }
    const m = /^([+?~-]?)(all|include|a|mx|ptr|ip4|ip6|exists)(?::([^/]*))?(?:\/(\d+))?(?:\/\/(\d+))?$/i.exec(term);
    if (!m) throw spfError('spf_syntax');
    const sign = m[1] || '+';
    const [kind, value] = [m[2].toLowerCase(), m[3]];
    if (kind === 'all') {
      if (value !== undefined || m[4]) throw spfError('spf_syntax');
      all = sign;
      break; // everything behind it is ignored
    }
    let match = false;
    if (kind === 'ip4' || kind === 'ip6') {
      const family = kind === 'ip4' ? 4 : 6;
      if (net.isIP(value || '') !== family) throw spfError('spf_syntax');
      const bits = prefix(m[4], family === 4 ? 32 : 128);
      match = ips.some((ip) => inNetwork(ip, value, bits));
    } else {
      count();
      const target = withoutDot(value || '') || domain;
      if (['include', 'exists'].includes(kind) && !value) throw spfError('spf_syntax');
      // Macros, `exists` and `ptr` depend on the single mail: allowed, but nothing that could be checked here
      if (target.includes('%') || kind === 'exists' || kind === 'ptr') continue;
      if (!HOST.test(target)) throw spfError('spf_syntax');
      if (kind === 'include') {
        const inner = (await ask(ctx.dns.txt, target)).filter(isSpf);
        if (inner.length !== 1) throw Object.assign(spfError('spf_include'), { target });
        match = (await walkSpf(inner[0], target, ips, ctx)).listed;
      } else {
        const names = kind === 'mx' ? (await ask(ctx.dns.mx, target)).slice(0, 10) : [target];
        const [v4, v6] = [prefix(m[4], 32), prefix(m[5], 128)];
        for (const name of names) {
          for (const ip of await hosts(name)) if (ips.some((own) => inNetwork(own, ip, net.isIPv6(ip) ? v6 : v4))) match = true;
        }
      }
    }
    if (match && sign === '+') listed = true;
  }
  if (redirect && !all) {
    count();
    if (redirect.includes('%')) return { listed, all: '-' };
    const inner = HOST.test(redirect) ? (await ask(ctx.dns.txt, redirect)).filter(isSpf) : [];
    if (inner.length !== 1) throw Object.assign(spfError('spf_include'), { target: redirect.slice(0, 253) });
    const next = await walkSpf(inner[0], redirect, ips, ctx);
    return { listed: listed || next.listed, all: next.all };
  }
  return { listed, all };
}

/** @param {Queries} dns @returns {Promise<Finding>} */
async function checkSpf(domain, smtpHost, dns) {
  const found = (await ask(dns.txt, domain)).filter(isSpf);
  const base = { name: domain, record: found.join('\n') };
  if (!found.length) return { ...base, status: 'missing', code: 'spf_missing' };
  if (found.length > 1) return { ...base, status: 'wrong', code: 'spf_several' };
  // Addresses of the mail server, to see whether it may send for this domain
  let ips = [];
  const host = String(smtpHost || '').trim().replace(/\.$/, '');
  if (net.isIP(host)) ips = [host];
  else if (HOST.test(host)) ips = (await Promise.all([dns.a, dns.aaaa].map((q) => ask(q, host).catch(() => [])))).flat();
  try {
    const { listed, all } = await walkSpf(found[0], domain, ips, { dns, lookups: 0 });
    if (all === '+') return { ...base, status: 'wrong', code: 'spf_open' };
    if (listed) return { ...base, status: 'ok', code: 'spf_ok' };
    return { ...base, status: 'unclear', code: host ? 'spf_not_listed' : 'spf_no_server', server: host };
  } catch (e) {
    if (e.spf) return { ...base, status: 'wrong', code: e.spf, target: e.target || '' };
    throw e;
  }
}

/* --- DKIM and DMARC --- */

/** `a=b; c=d` → Map, or `null` if it is not such a list. */
function tags(record) {
  const out = new Map();
  for (const part of record.split(';').map((x) => x.trim()).filter(Boolean)) {
    const m = /^([a-z][a-z0-9_]*)\s*=\s*(.*)$/is.exec(part);
    if (!m || out.has(m[1].toLowerCase())) return null;
    out.set(m[1].toLowerCase(), m[2].trim());
  }
  return out;
}

/** What is wrong with a DKIM key; empty if nothing. */
function dkimFault(record) {
  const t = tags(record);
  if (!t || !t.has('p') || (t.has('v') && t.get('v') !== 'DKIM1')) return 'dkim_syntax';
  const key = t.get('p').replace(/\s+/g, '');
  if (!key) return 'dkim_revoked';
  return /^[a-z0-9+/]+={0,2}$/i.test(key) && key.length >= 40 ? '' : 'dkim_syntax';
}

/** @param {Queries} dns @returns {Promise<Finding>} */
async function checkDkim(domain, selector, dns) {
  const nameOf = (s) => `${s}._domainkey.${domain}`;
  if (selector) {
    const found = await ask(dns.txt, nameOf(selector));
    const base = { name: nameOf(selector), record: found.join('\n'), selector };
    if (!found.length) return { ...base, status: 'missing', code: 'dkim_missing' };
    const fault = found.length > 1 ? 'dkim_several' : dkimFault(found[0]);
    return fault ? { ...base, status: 'wrong', code: fault } : { ...base, status: 'ok', code: 'dkim_ok' };
  }
  const tried = await Promise.all(COMMON_SELECTORS.map(async (s) => ({ s, found: await ask(dns.txt, nameOf(s)).catch(() => []) })));
  const hit = tried.find(({ found }) => found.length === 1 && !dkimFault(found[0]));
  if (hit) return { status: 'ok', code: 'dkim_found', name: nameOf(hit.s), record: hit.found[0], selector: hit.s };
  return { status: 'unclear', code: 'dkim_no_selector', name: nameOf('…'), record: '' };
}

/** @param {Queries} dns @returns {Promise<Finding>} */
async function checkDmarc(domain, dns) {
  const labels = domain.split('.');
  let name = `_dmarc.${domain}`;
  let found = [];
  // A subdomain without an entry of its own uses the one of the domain above it
  for (let i = 0; i <= Math.min(labels.length - 2, 4) && !found.length; i++) {
    const at = `_dmarc.${labels.slice(i).join('.')}`;
    found = (await ask(dns.txt, at)).filter((r) => /^v\s*=\s*DMARC1\s*(;|$)/i.test(r));
    if (found.length) name = at;
  }
  const base = { name, record: found.join('\n') };
  if (!found.length) return { ...base, status: 'missing', code: 'dmarc_missing' };
  if (found.length > 1) return { ...base, status: 'wrong', code: 'dmarc_several' };
  const t = tags(found[0]);
  const policy = (t?.get('p') || '').toLowerCase();
  if (!t || !['none', 'quarantine', 'reject'].includes(policy)) return { ...base, status: 'wrong', code: 'dmarc_syntax' };
  return { ...base, status: 'ok', code: policy === 'none' ? 'dmarc_none' : 'dmarc_ok' };
}

/**
 * @param {{ address: string, smtpHost?: string, selector?: string }} input
 * @param {Queries} dns
 * @returns {Promise<{ domain: string, mailbox_provider: boolean, spf: Finding, dkim: Finding, dmarc: Finding }>}
 */
async function checkSender({ address, smtpHost = '', selector = '' }, dns) {
  const domain = domainOf(address);
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, DEADLINE_MS); });
  /** @param {string} name @param {Promise<Finding>} work @returns {Promise<Finding>} */
  const limited = (name, work) => {
    /** @type {Finding} */
    const failed = { status: 'unclear', code: 'dns_failed', name, record: '' };
    return Promise.race([
      work.catch((e) => { if (e.dnsFailed) return failed; throw e; }),
      late.then(() => failed),
    ]);
  };
  try {
    const [spf, dkim, dmarc] = await Promise.all([
      limited(domain, checkSpf(domain, smtpHost, dns)),
      limited(`${selector || '…'}._domainkey.${domain}`, checkDkim(domain, selector, dns)),
      limited(`_dmarc.${domain}`, checkDmarc(domain, dns)),
    ]);
    return { domain, mailbox_provider: MAILBOX_PROVIDERS.has(domain), spf, dkim, dmarc };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { COMMON_SELECTORS, SELECTOR, domainOf, checkSender };
