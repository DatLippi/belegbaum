'use strict';

/**
 * Offline mode and notice line of an instance.
 *
 * `BELEGBAUM_OFFLINE=1` blocks every outgoing connection of the application: sending mail (SMTP), fetching mailboxes
 * (IMAP), online payments (Stripe, PayPal), push, webhooks and error reports to Sentry. Everything else – companies,
 * clients, quotes, invoices, PDF and e-invoice, expenses, exports, backups – works unchanged.
 * The block takes effect in two places: in `netGuard` (SMTP, IMAP, webhooks, push) and on `fetch` (all HTTP calls).
 * In Docker operation with `deploy/` the network blocks as well (`internal: true`); the switch makes sure that the
 * interface then shows an understandable message instead of a timeout.
 *
 * `BELEGBAUM_HINWEIS="…"` shows a line at the bottom of the interface, e.g. "Beta test run · no transactions possible".
 * `BELEGBAUM_SPERRHINWEIS="…"` is the text in the pop-up when someone clicks a blocked function (sending,
 * registration).
 * Blocked functions stay visible; the response carries `offline: true`, and the interface then shows the pop-up.
 */

const { httpError } = require('./errorHandler');

const OFFLINE_MESSAGE =
  'Diese Installation baut keine Verbindungen nach außen auf. Mailversand, Postfach-Abruf, Online-Zahlungen, Push und Webhooks sind abgeschaltet.';

/** @param {NodeJS.ProcessEnv} [env] */
function isOffline(env = process.env) {
  return ['1', 'true', 'yes', 'on', 'ja'].includes(String(env.BELEGBAUM_OFFLINE || '').trim().toLowerCase());
}

const offlineError = () => Object.assign(httpError(503, OFFLINE_MESSAGE), { offline: true });

/** Throws in offline mode; before every outgoing call. @param {NodeJS.ProcessEnv} [env] */
function assertOnline(env = process.env) {
  if (isOffline(env)) throw offlineError();
}

/** In offline mode replaces the global `fetch` with a block (once on start). @param {NodeJS.ProcessEnv} [env] */
function install(env = process.env) {
  const current = /** @type {any} */ (globalThis.fetch);
  if (!isOffline(env) || current?.belegbaumOffline) return;
  const blocked = /** @type {any} */ (async () => {
    throw offlineError();
  });
  blocked.belegbaumOffline = true;
  globalThis.fetch = blocked;
}

/** Notice line (at most 200 characters, without line breaks). @param {NodeJS.ProcessEnv} [env] */
function notice(env = process.env) {
  return String(env.BELEGBAUM_HINWEIS || '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

const DEFAULT_BLOCKED = 'Diese Funktion ist auf dieser Installation nicht verfügbar.';

/** Text of the pop-up for blocked functions (at most 300 characters). @param {NodeJS.ProcessEnv} [env] */
function blockedText(env = process.env) {
  return String(env.BELEGBAUM_SPERRHINWEIS || '').replace(/\s+/g, ' ').trim().slice(0, 300) || DEFAULT_BLOCKED;
}

module.exports = { isOffline, assertOnline, install, notice, blockedText, OFFLINE_MESSAGE, DEFAULT_BLOCKED };
