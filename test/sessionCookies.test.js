'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sessionCookieOptions } = require('../src/sessionCookies');

test('Produktions-Sitzungscookies sind HttpOnly, SameSite und Secure', () => {
  const opts = sessionCookieOptions(86400000, { NODE_ENV: 'production' });
  assert.deepEqual(opts, { httpOnly: true, sameSite: 'lax', secure: true, maxAge: 86400000 });
});

test('Lokale HTTP-Entwicklung kann Session-Cookies weiter verwenden', () => {
  assert.equal(sessionCookieOptions(1000, { NODE_ENV: 'development' }).secure, false);
  assert.equal(sessionCookieOptions(1000, {}).secure, false);
});

test('Cookie-Namen: __Host-Präfix in Produktion, alter Name wird übergangsweise gelesen', () => {
  const { cookieName, readCookie, setCookie, clearCookie } = require('../src/sessionCookies');
  const prod = { NODE_ENV: 'production' };
  assert.equal(cookieName('belegbaum_token', prod), '__Host-belegbaum_token');
  assert.equal(cookieName('belegbaum_token', {}), 'belegbaum_token');

  assert.equal(readCookie({ cookies: { '__Host-belegbaum_token': 'neu', belegbaum_token: 'alt' } }, 'belegbaum_token', prod), 'neu');
  assert.equal(readCookie({ cookies: { belegbaum_token: 'alt' } }, 'belegbaum_token', prod), null, 'kein Cookie ohne __Host-Präfix (Cookie-Tossing)');
  assert.equal(readCookie({}, 'belegbaum_token', prod), null);

  const calls = [];
  const res = {
    cookie: (name, value, opts) => calls.push(['set', name, value, opts]),
    clearCookie: (name, opts) => calls.push(['clear', name, opts]),
  };
  setCookie(res, 'belegbaum_token', 'jwt', 1000, prod);
  assert.deepEqual(calls[0], ['set', '__Host-belegbaum_token', 'jwt', { httpOnly: true, sameSite: 'lax', secure: true, maxAge: 1000 }]);
  assert.deepEqual(calls[1], ['clear', 'belegbaum_token', { httpOnly: true, sameSite: 'lax', secure: true }], 'altes Cookie wird entfernt');
  calls.length = 0;
  clearCookie(res, 'belegbaum_token', prod);
  assert.deepEqual(calls.map((c) => c[1]), ['__Host-belegbaum_token', 'belegbaum_token']);
  calls.length = 0;
  setCookie(res, 'belegbaum_token', 'jwt', 1000, {});
  assert.deepEqual(calls.map((c) => c[0] + ':' + c[1]), ['set:belegbaum_token'], 'lokal: kein Präfix, kein Aufräumen');
});
