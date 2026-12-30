'use strict';

/**
 * Maps an error to an HTTP response: known PostgreSQL error codes → understandable 4xx, `err.status`
 * is respected (e.g. 423 for the period lock). `report` = real server error (5xx) for monitoring.
 *
 * Unexpected errors (without a deliberately set status) reveal no internals – such as database messages with
 * table/column names. Details are in monitoring under the request_id.
 * 5xx thrown on purpose (httpError with a status, e.g. "Stripe: …", pg_dump errors) keep their message.
 *
 * @param {any} err
 * @returns {{ status: number, message: string, report: boolean }}
 */
function classifyError(err) {
  const msg = String(err.message || '');
  if (err.code === '23505' || msg.includes('duplicate key value')) {
    const message = msg.includes('number')
      ? 'This document number is already taken. Please choose a different number.'
      : 'A record with these values already exists.';
    return { status: 409, message, report: false };
  }
  if (err.code === '23503' || msg.includes('foreign key constraint')) {
    return { status: 409, message: 'The record is still in use and cannot be deleted.', report: false };
  }
  if (err.code === '22P02' || err.code === '23502') return { status: 400, message: 'Invalid input values.', report: false };
  // An invalid date (22007/22008) or a number out of range (22003) is an input error
  if (err.code === '22007' || err.code === '22008') return { status: 400, message: 'Invalid date.', report: false };
  if (err.code === '22003') return { status: 400, message: 'Number out of the permitted range.', report: false };
  // body-parser: do not deliver internal parser messages
  if (err.type === 'entity.parse.failed') return { status: 400, message: 'Invalid JSON body.', report: false };
  if (err.type === 'entity.too.large') return { status: 413, message: 'Request too large.', report: false };
  // multer: limits (file size, number and size of the fields) as 413, otherwise an input error
  if (err.name === 'MulterError') {
    return String(err.code || '').startsWith('LIMIT_')
      ? { status: 413, message: 'Request too large.', report: false }
      : { status: 400, message: 'Invalid input values.', report: false };
  }
  if (err.status && Number.isInteger(err.status) && err.status < 500) {
    return { status: err.status, message: err.message || 'Request not allowed.', report: false };
  }
  const explicit = !!err.status && Number.isInteger(err.status);
  return {
    status: explicit ? err.status : 500,
    message: explicit && err.message ? err.message : 'Internal server error',
    report: true,
  };
}

/**
 * Extra fields of a conflict (409): `code` and `current` (the current record, `src/concurrency.js`) or `code` and `unallocated` (the
 * part of a payment that fits no open invoice, `src/routes/payments.js`). Only these fields and only for 409 – other errors never
 * deliver foreign data.
 */
function conflictDetails(err, status) {
  if (status !== 409 || !err || !err.details || typeof err.details !== 'object') return {};
  const { code, current, unallocated } = err.details;
  if (code === 'unallocated') return { code, unallocated };
  return code === 'conflict' ? { code, current } : {};
}

/**
 * Central Express error handler. Only real server errors (5xx) are reported to `capture` – 4xx are
 * domain answers.
 *
 * @param {{ capture?: (err: any, ctx: { req: any, status: number, source: string }) => void }} [opts]
 */
function createErrorHandler({ capture = (err) => console.error(err) } = {}) {
  return function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);
    // Blocked function (offline mode): not a server error, the interface shows a pop-up
    if (err && err.offline) return res.status(503).json({ error: err.message, offline: true });
    const { status, message, report } = classifyError(err);
    if (!report) return res.status(status).json({ error: message, ...conflictDetails(err, status) });
    capture(err, { req, status, source: 'http' });
    res.status(status).json({ error: message, request_id: req.id });
  };
}

/**
 * Message for a single entry whose errors a route collects itself (bulk actions report per document).
 * Domain errors (`throw new Error('…')` without a code) stay in plain text. Database and system errors
 * (`err.code`) are translated as in the central handler or only output generically, and real server errors
 * are reported to monitoring.
 *
 * @param {any} err
 * @param {{ req?: any, capture?: (err: any, ctx: any) => any }} [opts]
 */
function itemError(err, { req = null, capture = undefined } = {}) {
  if (!err || !err.code || (Number.isInteger(err.status) && err.status < 500)) return String((err && err.message) || 'Error');
  const { status, message, report } = classifyError(err);
  if (report) {
    const send = capture || require('./monitoring').captureError;
    Promise.resolve(send(err, { req, status, source: 'http' })).catch(() => {});
  }
  return message;
}

/**
 * Creates an error with an HTTP status (4xx/5xx) – the central place for all routers and services.
 * @param {number} status
 * @param {string} message
 * @returns {Error}
 */
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

module.exports = { createErrorHandler, classifyError, itemError, httpError };
