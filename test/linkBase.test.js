'use strict';

/**
 * Links in Systemmails (Passwort vergessen, Bestätigung, Einladung) dürfen nie aus einem gefälschten Host-Header
 * stammen: sonst landete ein Reset-Token auf einer fremden Domain. `portalBaseUrl(req)` nimmt in Produktion nur
 * `BELEGBAUM_PUBLIC_URL` (fehlt sie, 503), außerhalb der Produktion nur lokale Hosts. „Passwort vergessen“ ist in
 * Produktion ohne gültige Adresse aus.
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

/** Anfrage mit gefälschtem Host. */
const evil = /** @type {any} */ ({ protocol: 'https', get: (/** @type {string} */ h) => (h.toLowerCase() === 'host' ? 'angreifer.example' : undefined) });

test('Link-Basis folgt in Produktion nur BELEGBAUM_PUBLIC_URL, nie dem Host-Header', () => {
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'https://belege.example.org/' }, () => {
    assert.equal(portalBaseUrl(evil), 'https://belege.example.org');
  });
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: undefined }, () => {
    assert.throws(() => portalBaseUrl(evil), /BELEGBAUM_PUBLIC_URL/);
  });
});

test('Link-Basis außerhalb der Produktion: fremder Host fällt auf localhost zurück', () => {
  withEnv({ NODE_ENV: 'test', BELEGBAUM_PUBLIC_URL: undefined }, () => {
    const base = portalBaseUrl(evil);
    assert.match(base, /^http:\/\/localhost:\d+$/);
    assert.doesNotMatch(base, /angreifer/);
  });
});

test('Passwort vergessen ist in Produktion ohne gültige HTTPS-Adresse aus', () => {
  const smtp = { BELEGBAUM_SMTP_HOST: 'mail.example.org' };
  withEnv({ ...smtp, NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: undefined }, () => assert.equal(passwordReset.enabled(), false));
  withEnv({ ...smtp, NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'http://belege.example.org' }, () => assert.equal(passwordReset.enabled(), false));
  withEnv({ ...smtp, NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'https://belege.example.org' }, () => assert.equal(passwordReset.enabled(), true));
  withEnv({ ...smtp, NODE_ENV: 'test', BELEGBAUM_PUBLIC_URL: undefined }, () => assert.equal(passwordReset.enabled(), true));
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'https://belege.example.org', BELEGBAUM_SMTP_HOST: undefined }, () =>
    assert.equal(passwordReset.enabled(), false));
});
