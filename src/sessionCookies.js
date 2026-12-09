'use strict';

/** Sitzungs-Cookie-Optionen: nur im lokalen Entwicklungsbetrieb über HTTP erlauben. */
function sessionCookieOptions(maxAge, env = process.env) {
  return { httpOnly: true, sameSite: 'lax', secure: env.NODE_ENV === 'production', maxAge };
}

/**
 * Cookie-Name: In Produktion mit Präfix `__Host-` – der Browser nimmt das Cookie dann nur mit
 * `Secure`, `Path=/` und ohne `Domain` an; eine (kompromittierte) Subdomain kann es weder setzen noch überschreiben
 * („Cookie-Tossing“). Lokal über HTTP ginge das Präfix nicht (verlangt `Secure`), dort bleibt der einfache Name.
 */
function cookieName(base, env = process.env) {
  return env.NODE_ENV === 'production' ? `__Host-${base}` : base;
}

/**
 * Cookie lesen. Übergangsweise wird auch der bisherige Name ohne Präfix angenommen, damit bestehende Sitzungen das
 * Update überstehen; sie laufen spätestens mit dem Token ab (Login 30, Portal 7 Tage).
 */
function readCookie(req, base, env = process.env) {
  const jar = req.cookies || {};
  // Kein Rückfall auf den Namen ohne __Host-Präfix: den könnte eine Subdomain setzen (Cookie-Tossing)
  return jar[cookieName(base, env)] || null;
}

/** Cookie setzen; in Produktion zugleich das alte Cookie ohne Präfix entfernen. */
function setCookie(res, base, value, maxAge, env = process.env) {
  const name = cookieName(base, env);
  res.cookie(name, value, sessionCookieOptions(maxAge, env));
  if (name !== base) res.clearCookie(base, clearOptions(env));
}

/** Cookie löschen – unter neuem und altem Namen (`__Host-` verlangt auch beim Löschen `Secure`). */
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
