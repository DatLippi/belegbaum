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

test('buildStatementBuffer: gültiges PDF mit Belegen und Zahlungen', async () => {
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

test('buildStatementBuffer: leere Listen funktionieren', async () => {
  const buf = await buildStatementBuffer({ company, client, invoices: [], payments: [] });
  assert.equal(buf.slice(0, 5).toString(), '%PDF-');
});
