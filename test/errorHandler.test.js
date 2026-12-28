'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createErrorHandler, itemError } = require('../src/errorHandler');

function fakeRes() {
  return {
    headersSent: false,
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

/** @param {any} err @param {{ capture?: (err: any, ctx: any) => void }} [opts] */
function run(err, { capture = () => {} } = {}) {
  const res = fakeRes();
  createErrorHandler({ capture })(err, { id: 'req-1' }, res, () => {});
  return res;
}

test('errorHandler: unique violation of a document number ⇒ 409 in plain words', () => {
  const res = run(Object.assign(new Error('duplicate key value violates unique constraint "invoices_number"'), { code: '23505' }));
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error, /document number/);
});

test('errorHandler: FK violation ⇒ 409, invalid input ⇒ 400', () => {
  assert.equal(run(Object.assign(new Error('x'), { code: '23503' })).statusCode, 409);
  assert.equal(run(Object.assign(new Error('x'), { code: '22P02' })).statusCode, 400);
  assert.equal(run(Object.assign(new Error('x'), { code: '23502' })).statusCode, 400);
});

test('errorHandler: invalid date / number range ⇒ 400 instead of 500, not reported', () => {
  let captured = 0;
  const capture = () => {
    captured++;
  };
  const date = run(Object.assign(new Error('invalid input syntax for type date: "abc"'), { code: '22007' }), { capture });
  assert.equal(date.statusCode, 400);
  assert.equal(date.body.error, 'Invalid date.');
  assert.equal(run(Object.assign(new Error('date/time field value out of range'), { code: '22008' }), { capture }).statusCode, 400);
  assert.equal(run(Object.assign(new Error('numeric field overflow'), { code: '22003' }), { capture }).statusCode, 400);
  assert.equal(captured, 0);
});

test('errorHandler: a deliberate status (423) is passed through and not reported', () => {
  let captured = 0;
  const res = run(Object.assign(new Error('Period locked'), { status: 423 }), { capture: () => { captured++; } });
  assert.equal(res.statusCode, 423);
  assert.equal(res.body.error, 'Period locked');
  assert.equal(captured, 0);
});

test('errorHandler: unknown error ⇒ 500, reported, with request_id', () => {
  const calls = [];
  const res = run(new Error('kaputt'), { capture: (err, ctx) => { calls.push({ err, ctx }); } });
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.request_id, 'req-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ctx.status, 500);
  assert.equal(calls[0].ctx.source, 'http');
});

test('errorHandler: an unexpected error message (e.g. from the database) is not delivered but reported', () => {
  const calls = [];
  const err = new Error('relation "geheime_tabelle" does not exist');
  const res = run(err, { capture: (e) => { calls.push(e); } });
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error, 'Internal server error');
  assert.doesNotMatch(JSON.stringify(res.body), /geheime_tabelle/);
  assert.equal(calls[0], err, 'the original error ends up in monitoring');
});

test('errorHandler: a 5xx thrown on purpose keeps its message (e.g. payment provider)', () => {
  const res = run(Object.assign(new Error('Stripe: Invalid API Key provided'), { status: 502 }));
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error, 'Stripe: Invalid API Key provided');
});

test('errorHandler: a 5xx with its own status (502) stays 502 and is reported', () => {
  let captured = 0;
  const res = run(Object.assign(new Error('Gateway'), { status: 502 }), { capture: () => { captured++; } });
  assert.equal(res.statusCode, 502);
  assert.equal(captured, 1);
});

test('itemError: deliberate messages stay, database errors in bulk actions only translated/generic', () => {
  const calls = [];
  const capture = (e) => { calls.push(e); };
  assert.equal(itemError(new Error('Kein offener Betrag'), { capture }), 'Kein offener Betrag');
  assert.equal(itemError(Object.assign(new Error('Period locked'), { status: 423 }), { capture }), 'Period locked');
  const fk = Object.assign(new Error('update or delete on table "invoices" violates foreign key constraint "payments_invoice_id_fkey"'), { code: '23503' });
  assert.equal(itemError(fk, { capture }), 'The record is still in use and cannot be deleted.');
  assert.equal(calls.length, 0, 'translated input errors are not reported');
  const internal = Object.assign(new Error('relation "geheime_tabelle" does not exist'), { code: '42P01' });
  assert.equal(itemError(internal, { capture }), 'Internal server error');
  assert.equal(calls[0], internal, 'a real server error ends up in monitoring');
});

test('errorHandler: headers already sent ⇒ pass on to Express', () => {
  const res = fakeRes();
  res.headersSent = true;
  let forwarded = null;
  createErrorHandler()(new Error('spät'), { id: 'x' }, res, (e) => (forwarded = e));
  assert.equal(forwarded.message, 'spät');
});
