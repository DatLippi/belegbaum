'use strict';

/**
 * Why a mail did not arrive, in a form that users understand.
 *
 * Status of a mail (`email_log.status`): `sent`; `partial` (the mail server refused some of several addresses); `failed`;
 * `simulated` (no mail server set up, nothing was sent). Only `sent` and `partial` count as delivered.
 * A mail server can also accept a mail and return it later; that answer goes to the mailbox of the sender and is not seen here.
 */

/** Causes in plain words (German: src/locales/errors.de.js). */
const CAUSES = {
  no_server: 'No mail server is set up, so nothing was sent.',
  no_address: 'No email address is stored for this client.',
  bad_address: 'The email address of the client is not valid.',
  recipient_rejected: 'The mail server rejected the address. It may be misspelled or no longer exist.',
  recipient_later: 'The mail server does not accept mail for this address at the moment, for example because the mailbox is full.',
  sender_rejected: 'The mail server does not allow the sender address. It usually has to belong to the mailbox used for signing in.',
  message_rejected: 'The mail server refused the message, for example as spam or because it is too large.',
  auth: 'Signing in to the mail server failed. The user name or the password is probably wrong.',
  tls: 'The secure connection to the mail server failed. The port or the SSL/TLS setting is probably wrong.',
  unreachable: 'The mail server did not answer. It may be down, or the server name or port is wrong.',
  unknown_host: 'The mail server was not found. Its name is probably wrong.',
  blocked: 'The mail server has an internal address that this installation does not allow.',
  server_later: 'The mail server does not accept the mail at the moment. Try again later.',
  offline: 'This installation makes no outbound connections, so nothing was sent.',
  other: 'The mail could not be sent.',
};

/** Causes that lie with the mail server or its settings and therefore affect every mail, not only the one to this address. */
const SERVER_CAUSES = ['sender_rejected', 'auth', 'tls', 'unreachable', 'unknown_host', 'blocked', 'server_later', 'other'];

const delivered = (status) => status === 'sent' || status === 'partial';

/** In words; unknown and older causes get the general sentence. */
const causeText = (cause) => (Object.hasOwn(CAUSES, cause) ? CAUSES[cause] : CAUSES.other);

const isTemporary = (code) => code >= 400 && code < 500;

/** Cause for an error of `netGuard` or nodemailer. @param {any} err */
function causeOf(err) {
  const code = String(err?.code || '');
  const response = Number(err?.responseCode) || 0;
  if (err?.offline) return 'offline';
  if (err?.status === 400) return 'blocked';
  if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'EDNS'].includes(code)) return 'unknown_host';
  if (isTemporary(response) && !err.rejected?.length) return 'server_later';
  if (code === 'EAUTH' || code === 'ENOAUTH' || code === 'EOAUTH2' || response === 530 || response === 535) return 'auth';
  if (code === 'EENVELOPE') {
    if (err.command === 'DATA') return 'message_rejected';
    if (err.rejected?.length) return rejectionCause(err.rejectedErrors || [err]);
    return response ? 'sender_rejected' : 'bad_address';
  }
  if (code === 'ETLS' || code === 'EREQUIRETLS' || /^(ERR_SSL|ERR_TLS|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/.test(code) || /certificate|wrong version number|SSL routines/i.test(String(err?.message || ''))) return 'tls';
  if (response >= 400) return 'message_rejected';
  if (['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EPROTOCOL'].includes(code)) return 'unreachable';
  return 'other';
}

/** One address that is refused for good needs a correction, so it decides. @param {any[]} errors */
const rejectionCause = (errors) => (errors.length && errors.every((e) => isTemporary(Number(e?.responseCode) || 0)) ? 'recipient_later' : 'recipient_rejected');

module.exports = { CAUSES, SERVER_CAUSES, delivered, causeText, causeOf, rejectionCause };
