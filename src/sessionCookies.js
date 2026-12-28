'use strict';

/** Session cookie options: allow over HTTP only in local development. */
function sessionCookieOptions(maxAge, env = process.env) {
  return { httpOnly: true, sameSite: 'lax', secure: env.NODE_ENV === 'production', maxAge };
}

/**
 * Cookie name: in production with the prefix `__Host-` – the browser then accepts the cookie only with
 * `Secure`, `Path=/` and without `Domain`; a (compromised) subdomain can neither set nor overwrite it
 * ("cookie tossing"). Locally over HTTP the prefix would not work (it requires `Secure`), so the plain name stays
 * there.
 */
function cookieName(base, env = process.env) {
  return env.NODE_ENV === 'production' ? `__Host-${base}` : base;
}

/**
 * Read a cookie. For a transition period the previous name without a prefix is accepted too, so that existing sessions
 * survive the update; they expire with the token at the latest (login 30, portal 7 days).
 */
function readCookie(req, base, env = process.env) {
  const jar = req.cookies || {};
  // No fallback to the name without the __Host- prefix: a subdomain could set it (cookie tossing)
  return jar[cookieName(base, env)] || null;
}

/** Set a cookie; in production also remove the old cookie without a prefix. */
function setCookie(res, base, value, maxAge, env = process.env) {
  const name = cookieName(base, env);
  res.cookie(name, value, sessionCookieOptions(maxAge, env));
  if (name !== base) res.clearCookie(base, clearOptions(env));
}

/** Delete a cookie – under the new and the old name (`__Host-` requires `Secure` for deleting too). */
function clearCookie(res, base, env = process.env) {
  const name = cookieName(base, env);
  res.clearCookie(name, clearOptions(env));
  if (name !== base) res.clearCookie(base, clearOptions(env));
}

function clearOptions(env) {
  const { maxAge: _maxAge, ...opts } = sessionCookieOptions(0, env);
  return opts;
}

module.exports = { sessionCookieOptions, cookieName, readCookie, setCookie, clearCookie };
