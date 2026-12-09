'use strict';

/**
 * Offline-Betrieb und Hinweiszeile einer Instanz.
 *
 * `BELEGBAUM_OFFLINE=1` sperrt jede ausgehende Verbindung der Anwendung: Mailversand (SMTP), Postfach-Abruf (IMAP),
 * Online-Zahlungen (Stripe, PayPal), Push, Webhooks und Fehlermeldungen an Sentry. Alles andere – Firmen, Kunden,
 * Angebote, Rechnungen, PDF und E-Rechnung, Ausgaben, Exporte, Backups – arbeitet unverändert.
 * Die Sperre greift an zwei Stellen: in `netGuard` (SMTP, IMAP, Webhooks, Push) und an `fetch` (alle HTTP-Aufrufe).
 * Im Docker-Betrieb mit `deploy/` sperrt zusätzlich das Netz (`internal: true`); der Schalter sorgt dafür, dass die
 * Oberfläche dann eine verständliche Meldung zeigt statt einer Zeitüberschreitung.
 *
 * `BELEGBAUM_HINWEIS="…"` zeigt eine Zeile unten in der Oberfläche, z. B. „Beta-Testlauf · keine Transaktionen möglich“.
 * `BELEGBAUM_SPERRHINWEIS="…"` ist der Text im Pop-up, wenn jemand eine gesperrte Funktion anklickt (Versand, Registrierung).
 * Gesperrte Funktionen bleiben sichtbar; die Antwort trägt `offline: true`, die Oberfläche zeigt dann das Pop-up.
 */

const { httpError } = require('./errorHandler');

const OFFLINE_MESSAGE =
  'Diese Installation baut keine Verbindungen nach außen auf. Mailversand, Postfach-Abruf, Online-Zahlungen, Push und Webhooks sind abgeschaltet.';

/** @param {NodeJS.ProcessEnv} [env] */
function isOffline(env = process.env) {
  return ['1', 'true', 'yes', 'on', 'ja'].includes(String(env.BELEGBAUM_OFFLINE || '').trim().toLowerCase());
}

const offlineError = () => Object.assign(httpError(503, OFFLINE_MESSAGE), { offline: true });

/** Wirft im Offline-Betrieb; vor jedem ausgehenden Aufruf. @param {NodeJS.ProcessEnv} [env] */
function assertOnline(env = process.env) {
  if (isOffline(env)) throw offlineError();
}

/** Ersetzt im Offline-Betrieb das globale `fetch` durch eine Sperre (einmal beim Start). @param {NodeJS.ProcessEnv} [env] */
function install(env = process.env) {
  const current = /** @type {any} */ (globalThis.fetch);
  if (!isOffline(env) || current?.belegbaumOffline) return;
  const blocked = /** @type {any} */ (async () => {
    throw offlineError();
  });
  blocked.belegbaumOffline = true;
  globalThis.fetch = blocked;
}

/** Hinweiszeile (höchstens 200 Zeichen, ohne Zeilenumbrüche). @param {NodeJS.ProcessEnv} [env] */
function notice(env = process.env) {
  return String(env.BELEGBAUM_HINWEIS || '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

const DEFAULT_BLOCKED = 'Diese Funktion ist auf dieser Installation nicht verfügbar.';

/** Text des Pop-ups bei gesperrten Funktionen (höchstens 300 Zeichen). @param {NodeJS.ProcessEnv} [env] */
function blockedText(env = process.env) {
  return String(env.BELEGBAUM_SPERRHINWEIS || '').replace(/\s+/g, ' ').trim().slice(0, 300) || DEFAULT_BLOCKED;
}

module.exports = { isOffline, assertOnline, install, notice, blockedText, OFFLINE_MESSAGE, DEFAULT_BLOCKED };
