'use strict';

/** Check of the sender address: SPF, DKIM and DMARC against invented DNS answers. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkSender, domainOf, SELECTOR } = require('../src/senderCheck');

const KEY = `v=DKIM1; k=rsa; p=${'A'.repeat(200)}`;
const fail = (code) => Object.assign(new Error(code), { code });

/** DNS with the given entries; `txt: { name: [...] }`. An Error as a value is thrown, everything else does not exist. */
function dns({ txt = {}, a = {}, aaaa = {}, mx = {} }) {
  const from = (map) => async (name) => {
    const value = map[name];
    if (value instanceof Error) throw value;
    if (!value) throw fail('ENOTFOUND');
    return value;
  };
  return { txt: from(txt), a: from(a), aaaa: from(aaaa), mx: from(mx) };
}
const check = (entries, more = {}) => checkSender({ address: 'billing@example.org', smtpHost: 'smtp.provider.example', ...more }, dns({ a: { 'smtp.provider.example': ['192.0.2.10'] }, ...entries }));
const spf = async (record, entries = {}, more = {}) => (await check({ ...entries, txt: { 'example.org': ['other text', ...[record].flat()], ...entries.txt } }, more)).spf;
const dmarc = async (...records) => (await check({ txt: { '_dmarc.example.org': records } })).dmarc;
const dkim = async (selector, ...records) => (await check({ txt: { [`${selector}._domainkey.example.org`]: records } }, { selector })).dkim;
const verdict = (f) => [f.status, f.code];

test('complete entries: everything is fine', async () => {
  const r = await check({
    txt: {
      'example.org': ['v=spf1 include:_spf.provider.example -all'],
      '_spf.provider.example': ['v=spf1 ip4:192.0.2.0/24 ~all'],
      's2027._domainkey.example.org': [KEY],
      '_dmarc.example.org': ['v=DMARC1; p=quarantine; rua=mailto:dmarc@example.org'],
    },
  }, { selector: 's2027' });
  assert.deepEqual([r.spf, r.dkim, r.dmarc].map(verdict), [['ok', 'spf_ok'], ['ok', 'dkim_ok'], ['ok', 'dmarc_ok']]);
  assert.equal(r.mailbox_provider, false);
  assert.equal(r.domain, 'example.org');
});

test('no entries: SPF and DMARC are missing, DKIM stays uncertain without a selector', async () => {
  const r = await check({});
  assert.deepEqual([r.spf, r.dkim, r.dmarc].map(verdict), [['missing', 'spf_missing'], ['unclear', 'dkim_no_selector'], ['missing', 'dmarc_missing']]);
});

test('SPF: wrong entries', async () => {
  assert.deepEqual(verdict(await spf(['v=spf1 -all', 'v=spf1 mx -all'])), ['wrong', 'spf_several']);
  for (const record of ['v=spf1 ipv4:192.0.2.1 -all', 'v=spf1 ip4:192.0.2.300 -all', 'v=spf1 ip4:192.0.2.0/40 -all', 'v=spf1 include -all', 'v=spf1 include:not_a_host -all']) {
    assert.deepEqual(verdict(await spf(record)), ['wrong', 'spf_syntax'], record);
  }
  assert.deepEqual(verdict(await spf('v=spf1 ip4:192.0.2.10 +all')), ['wrong', 'spf_open']);
  assert.deepEqual(verdict(await spf('v=spf1 ip4:192.0.2.10 all')), ['wrong', 'spf_open']);
  const gone = await spf('v=spf1 include:gone.example -all');
  assert.deepEqual([...verdict(gone), gone.target], ['wrong', 'spf_include', 'gone.example']);
  assert.deepEqual(verdict(await spf('v=spf1 redirect=gone.example')), ['wrong', 'spf_include']);
  const many = Array.from({ length: 11 }, (_, i) => `a:h${i}.example.org`).join(' ');
  assert.deepEqual(verdict(await spf(`v=spf1 ${many} -all`)), ['wrong', 'spf_too_many']);
  assert.deepEqual(verdict(await spf('v=spf1 include:example.org -all')), ['wrong', 'spf_too_many'], 'an entry that includes itself ends');
});

test('SPF: the mail server is found through every way, or honestly not', async () => {
  const ok = ['ok', 'spf_ok'];
  assert.deepEqual(verdict(await spf('v=spf1 ip4:192.0.2.10 -all')), ok);
  assert.deepEqual(verdict(await spf('V=SPF1 a:mail.example.org/24 ~all', { a: { 'smtp.provider.example': ['192.0.2.10'], 'mail.example.org': ['192.0.2.99'] } })), ok);
  assert.deepEqual(verdict(await spf('v=spf1 mx -all', { mx: { 'example.org': ['smtp.provider.example'] } })), ok);
  assert.deepEqual(verdict(await spf('v=spf1 redirect=_spf.provider.example', { txt: { '_spf.provider.example': ['v=spf1 ip4:192.0.2.10 -all'] } })), ok);
  assert.deepEqual(verdict(await spf('v=spf1 redirect=_spf.provider.example.', { txt: { '_spf.provider.example': ['v=spf1 ip4:192.0.2.10 -all'] } })), ok);
  assert.deepEqual(verdict(await spf('v=spf1 include:_spf.provider.example. -all', { txt: { '_spf.provider.example': ['v=spf1 ip4:192.0.2.10 -all'] } })), ok);
  assert.deepEqual(verdict(await spf('v=spf1 ip6:2001:db8::/32 -all', { a: {}, aaaa: { 'smtp.provider.example': ['2001:db8::5'] } })), ok);
  assert.deepEqual(verdict(await spf('v=spf1 ip4:192.0.2.10 -all', {}, { smtpHost: '192.0.2.10' })), ok);

  const other = await spf('v=spf1 ip4:198.51.100.7 -all');
  assert.deepEqual([...verdict(other), other.server], ['unclear', 'spf_not_listed', 'smtp.provider.example']);
  assert.deepEqual(verdict(await spf('v=spf1 -ip4:192.0.2.10 ~all')), ['unclear', 'spf_not_listed']);
  assert.deepEqual(verdict(await spf('v=spf1 exists:%{i}.list.example ptr -all')), ['unclear', 'spf_not_listed'], 'macros are valid');
  assert.deepEqual(verdict(await spf('v=spf1 mx -all', {}, { smtpHost: '' })), ['unclear', 'spf_no_server']);
});

test('DKIM: with a selector the answer is certain', async () => {
  assert.deepEqual(verdict(await dkim('s1', KEY)), ['ok', 'dkim_ok']);
  assert.deepEqual(verdict(await dkim('s1', `p=${'B'.repeat(60)}`)), ['ok', 'dkim_ok'], 'the version may be left out');
  assert.deepEqual(verdict(await dkim('s1')), ['missing', 'dkim_missing']);
  assert.deepEqual(verdict(await dkim('s1', 'v=DKIM1; p=')), ['wrong', 'dkim_revoked']);
  assert.deepEqual(verdict(await dkim('s1', KEY, KEY)), ['wrong', 'dkim_several']);
  for (const record of ['v=DKIM1; k=rsa', 'v=DKIM1; p=abc', 'v=DKIM2; p=' + 'A'.repeat(200), 'hello']) assert.deepEqual(verdict(await dkim('s1', record)), ['wrong', 'dkim_syntax'], record);
});

test('DKIM: without a selector a common one is found and named', async () => {
  const { dkim: found } = await check({ txt: { 'selector1._domainkey.example.org': [KEY] } });
  assert.deepEqual([...verdict(found), found.selector], ['ok', 'dkim_found', 'selector1']);
});

test('DMARC: policies, mistakes, and the entry of the domain above', async () => {
  assert.deepEqual(verdict(await dmarc('v=DMARC1; p=reject')), ['ok', 'dmarc_ok']);
  assert.deepEqual(verdict(await dmarc('v=DMARC1;p=none')), ['ok', 'dmarc_none']);
  assert.deepEqual(verdict(await dmarc('v=DMARC1; rua=mailto:x@example.org')), ['wrong', 'dmarc_syntax']);
  assert.deepEqual(verdict(await dmarc('v=DMARC1; p=block')), ['wrong', 'dmarc_syntax']);
  assert.deepEqual(verdict(await dmarc('v=DMARC1; p=none', 'v=DMARC1; p=reject')), ['wrong', 'dmarc_several']);
  assert.deepEqual(verdict(await dmarc('some other text')), ['missing', 'dmarc_missing']);
  const sub = await checkSender({ address: 'x@post.example.org' }, dns({ txt: { '_dmarc.example.org': ['v=DMARC1; p=reject'] } }));
  assert.deepEqual([...verdict(sub.dmarc), sub.dmarc.name], ['ok', 'dmarc_ok', '_dmarc.example.org']);
});

test('a name server that does not answer is not a missing entry', async () => {
  const down = fail('ESERVFAIL');
  const r = await check({ txt: { 'example.org': down, 's1._domainkey.example.org': down, '_dmarc.example.org': down } }, { selector: 's1' });
  for (const f of [r.spf, r.dkim, r.dmarc]) assert.deepEqual(verdict(f), ['unclear', 'dns_failed']);
  assert.deepEqual(verdict(await spf('v=spf1 include:slow.example -all', { txt: { 'slow.example': down } })), ['unclear', 'dns_failed']);
});

test('addresses: domain in ASCII, mailbox providers, selector', async () => {
  assert.equal(domainOf('info@Bäckerei.example'), 'xn--bckerei-5wa.example');
  for (const bad of ['', 'no address', 'x@localhost', 'x@', 'x@exa mple.org', 'x@a..b']) assert.equal(domainOf(bad), '', bad);
  assert.equal((await checkSender({ address: 'shop@gmx.de' }, dns({}))).mailbox_provider, true);
  for (const good of ['s1', 'selector-1', 'a.b', '20270101']) assert.ok(SELECTOR.test(good), good);
  for (const bad of ['a b', '.a', 'a..b', '-a', 'a/b', 'x'.repeat(101)]) assert.ok(!SELECTOR.test(bad), bad);
});

test('offline mode: no query leaves the installation', () => {
  const before = process.env.BELEGBAUM_OFFLINE;
  process.env.BELEGBAUM_OFFLINE = '1';
  try {
    assert.throws(() => require('../src/netGuard').dnsQueries(), (/** @type {any} */ e) => e.offline === true && e.status === 503);
  } finally {
    if (before === undefined) delete process.env.BELEGBAUM_OFFLINE;
    else process.env.BELEGBAUM_OFFLINE = before;
  }
});
