'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildStatementBuffer } = require('../src/statements');

const company = {
  name: 'Muster GmbH',
  email: 'a@b.de',
  currency: 'EUR',
  address1: 'Str. 1',
  postal_code: '10115',
  city: 'Berlin',
};
const client = { name: 'Kunde AG', address1: 'Weg 1', postal_code: '20095', city: 'Hamburg', country: 'DE' };

test('buildStatementBuffer: valid PDF with documents and payments', async () => {
  const buf = await buildStatementBuffer({
    company,
    client,
    invoices: [
      { number: 'RE-1', invoice_type: 'invoice', invoice_date: '2026-01-05', total: 119, balance: 119 },
      { number: 'GU-1', invoice_type: 'credit', invoice_date: '2026-01-10', total: -20, balance: -20 },
    ],
    payments: [{ number: 'ZA-1', payment_date: '2026-01-12', amount: 50 }],
  });
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.slice(0, 5).toString(), '%PDF-');
  assert.ok(buf.length > 800);
});

test('buildStatementBuffer: money without an invoice reduces the open balance', async (t) => {
  const written = [];
  const text = require('pdfkit').prototype.text;
  t.mock.method(require('pdfkit').prototype, 'text', function record(value, ...rest) {
    written.push(value);
    return text.call(this, value, ...rest);
  });
  await buildStatementBuffer({
    company,
    client,
    invoices: [{ number: 'RE-1', invoice_type: 'invoice', invoice_date: '2026-01-05', total: 100, balance: 100, currency: 'EUR' }],
    payments: [{ number: 'ZA-1', payment_date: '2026-01-12', amount: 119, invoice_id: 7, currency: 'EUR' }, { number: 'ZA-2', payment_date: '2026-01-12', amount: 31, invoice_id: null, currency: null }],
  });
  assert.equal(written[written.indexOf('Offener Saldo') + 1], '69,00 EUR');
});

test('buildStatementBuffer: empty lists work', async () => {
  const buf = await buildStatementBuffer({ company, client, invoices: [], payments: [] });
  assert.equal(buf.slice(0, 5).toString(), '%PDF-');
});
