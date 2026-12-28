'use strict';

/**
 * Links in system mails (forgot password, confirmation, invitation) must never come from a forged Host header:
 * otherwise a reset token would end up on a foreign domain. In production `portalBaseUrl(req)` takes only
 * `BELEGBAUM_PUBLIC_URL` (503 if it is missing), outside production only local hosts. In production "forgot password"
 * is
 * off without a valid address.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { portalBaseUrl } = require('../src/portalLogin');
const passwordReset = require('../src/passwordReset');

const KEYS = ['NODE_ENV', 'BELEGBAUM_PUBLIC_URL', 'BELEGBAUM_SMTP_HOST'];

/** @param {Record<string, string | undefined>} values @param {() => void} fn */
function withEnv(values, fn) {
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  try {
    for (const k of KEYS) {
      if (values[k] === undefined) delete process.env[k];
      else process.env[k] = values[k];
    }
    fn();
  } finally {
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
}

/** Request with a forged host. */
const evil = /** @type {any} */ ({ protocol: 'https', get: (/** @type {string} */ h) => (h.toLowerCase() === 'host' ? 'angreifer.example' : undefined) });

test('in production the link base only follows BELEGBAUM_PUBLIC_URL, never the Host header', () => {
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'https://belege.example.org/' }, () => {
    assert.equal(portalBaseUrl(evil), 'https://belege.example.org');
  });
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: undefined }, () => {
    assert.throws(() => portalBaseUrl(evil), /BELEGBAUM_PUBLIC_URL/);
  });
});

test('link base outside production: a foreign host falls back to localhost', () => {
  withEnv({ NODE_ENV: 'test', BELEGBAUM_PUBLIC_URL: undefined }, () => {
    const base = portalBaseUrl(evil);
    assert.match(base, /^http:\/\/localhost:\d+$/);
    assert.doesNotMatch(base, /angreifer/);
  });
});

test('in production "forgot password" is off without a valid HTTPS address', () => {
  const smtp = { BELEGBAUM_SMTP_HOST: 'mail.example.org' };
  withEnv({ ...smtp, NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: undefined }, () => assert.equal(passwordReset.enabled(), false));
  withEnv({ ...smtp, NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'http://belege.example.org' }, () => assert.equal(passwordReset.enabled(), false));
  withEnv({ ...smtp, NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'https://belege.example.org' }, () => assert.equal(passwordReset.enabled(), true));
  withEnv({ ...smtp, NODE_ENV: 'test', BELEGBAUM_PUBLIC_URL: undefined }, () => assert.equal(passwordReset.enabled(), true));
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'https://belege.example.org', BELEGBAUM_SMTP_HOST: undefined }, () =>
    assert.equal(passwordReset.enabled(), false));
});
