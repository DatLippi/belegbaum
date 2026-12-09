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

test('errorHandler: Unique-Verletzung bei Belegnummer ⇒ 409 mit Klartext', () => {
  const res = run(Object.assign(new Error('duplicate key value violates unique constraint "invoices_number"'), { code: '23505' }));
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error, /Belegnummer/);
});

test('errorHandler: FK-Verletzung ⇒ 409, Ungültige Eingabe ⇒ 400', () => {
  assert.equal(run(Object.assign(new Error('x'), { code: '23503' })).statusCode, 409);
  assert.equal(run(Object.assign(new Error('x'), { code: '22P02' })).statusCode, 400);
  assert.equal(run(Object.assign(new Error('x'), { code: '23502' })).statusCode, 400);
});

test('errorHandler: ungültiges Datum / Zahlenbereich ⇒ 400 statt 500, nicht gemeldet', () => {
  let captured = 0;
  const capture = () => {
    captured++;
  };
  const date = run(Object.assign(new Error('invalid input syntax for type date: "abc"'), { code: '22007' }), { capture });
  assert.equal(date.statusCode, 400);
  assert.equal(date.body.error, 'Ungültiges Datum.');
  assert.equal(run(Object.assign(new Error('date/time field value out of range'), { code: '22008' }), { capture }).statusCode, 400);
  assert.equal(run(Object.assign(new Error('numeric field overflow'), { code: '22003' }), { capture }).statusCode, 400);
  assert.equal(captured, 0);
});

test('errorHandler: fachlicher Status (423) wird durchgereicht und nicht gemeldet', () => {
  let captured = 0;
  const res = run(Object.assign(new Error('Periode gesperrt'), { status: 423 }), { capture: () => { captured++; } });
  assert.equal(res.statusCode, 423);
  assert.equal(res.body.error, 'Periode gesperrt');
  assert.equal(captured, 0);
});

test('errorHandler: unbekannter Fehler ⇒ 500, gemeldet, mit request_id', () => {
  const calls = [];
  const res = run(new Error('kaputt'), { capture: (err, ctx) => { calls.push({ err, ctx }); } });
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.request_id, 'req-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ctx.status, 500);
  assert.equal(calls[0].ctx.source, 'http');
});

test('errorHandler: unerwartete Fehlermeldung (z. B. aus der DB) wird nicht ausgeliefert, aber gemeldet', () => {
  const calls = [];
  const err = new Error('relation "geheime_tabelle" does not exist');
  const res = run(err, { capture: (e) => { calls.push(e); } });
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error, 'Interner Serverfehler');
  assert.doesNotMatch(JSON.stringify(res.body), /geheime_tabelle/);
  assert.equal(calls[0], err, 'Original-Fehler landet im Monitoring');
});

test('errorHandler: bewusst geworfener 5xx behält seine Meldung (z. B. Zahlungsanbieter)', () => {
  const res = run(Object.assign(new Error('Stripe: Invalid API Key provided'), { status: 502 }));
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error, 'Stripe: Invalid API Key provided');
});

test('errorHandler: 5xx mit eigenem Status (502) bleibt 502 und wird gemeldet', () => {
  let captured = 0;
  const res = run(Object.assign(new Error('Gateway'), { status: 502 }), { capture: () => { captured++; } });
  assert.equal(res.statusCode, 502);
  assert.equal(captured, 1);
});

test('itemError: fachliche Meldungen bleiben, DB-Fehler in Sammelaktionen nur übersetzt/generisch', () => {
  const calls = [];
  const capture = (e) => { calls.push(e); };
  assert.equal(itemError(new Error('Kein offener Betrag'), { capture }), 'Kein offener Betrag');
  assert.equal(itemError(Object.assign(new Error('Periode gesperrt'), { status: 423 }), { capture }), 'Periode gesperrt');
  const fk = Object.assign(new Error('update or delete on table "invoices" violates foreign key constraint "payments_invoice_id_fkey"'), { code: '23503' });
  assert.equal(itemError(fk, { capture }), 'Der Datensatz wird noch verwendet und kann nicht gelöscht werden.');
  assert.equal(calls.length, 0, 'übersetzte Eingabefehler werden nicht gemeldet');
  const internal = Object.assign(new Error('relation "geheime_tabelle" does not exist'), { code: '42P01' });
  assert.equal(itemError(internal, { capture }), 'Interner Serverfehler');
  assert.equal(calls[0], internal, 'echter Serverfehler landet im Monitoring');
});

test('errorHandler: bereits gesendete Header ⇒ an Express weiterreichen', () => {
  const res = fakeRes();
  res.headersSent = true;
  let forwarded = null;
  createErrorHandler()(new Error('spät'), { id: 'x' }, res, (e) => (forwarded = e));
  assert.equal(forwarded.message, 'spät');
});
