'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const gateways = require('../src/integrations');
const payments = require('../src/payments');

test('Gateway-Registry enthält Stripe, PayPal und Überweisung', () => {
  const ids = gateways.list().map((g) => g.id);
  assert.ok(ids.includes('stripe'));
  assert.ok(ids.includes('paypal'));
  assert.ok(ids.includes('bank_transfer'));
  assert.equal(gateways.get('gibtsnicht'), null);
});

test('Treiber deklarieren Methoden, Konfigurationsfelder und Bereitschaft', () => {
  const bank = gateways.get('bank_transfer');
  assert.deepEqual(bank.methods, ['bank_transfer']);
  assert.equal(bank.isConfigured({}), true);
  assert.deepEqual(bank.configFields, []);

  const stripe = gateways.get('stripe');
  assert.deepEqual(stripe.defaultMethods, ['credit_card']);
  assert.deepEqual(stripe.currencies.sepa, ['EUR']);
  assert.equal(stripe.isConfigured({}), false);
  assert.equal(stripe.isConfigured({ secret_key: 'sk_test_x' }), true);

  const paypal = gateways.get('paypal');
  assert.deepEqual(paypal.methods, ['paypal']);
  assert.equal(paypal.isConfigured({ client_id: 'id' }), false);
  assert.equal(paypal.isConfigured({ client_id: 'id', client_secret: 'secret' }), true);
});

test('bankInstructions über die Fassade', () => {
  const info = payments.bankInstructions(
    { currency: 'EUR', bank_details: 'IBAN DE00' },
    { number: 'RE-1', balance: 50, total: 100, currency: 'EUR' }
  );
  assert.equal(info.provider, 'bank_transfer');
  assert.equal(info.amount, 50);
  assert.equal(info.reference, 'RE-1');
  assert.equal(info.bank_details, 'IBAN DE00');
});

test('Fassade stellt Zahlungsarten und Bezeichnungen bereit', () => {
  assert.ok(payments.METHODS.includes('sepa'));
  assert.ok(payments.METHODS.includes('paypal'));
  assert.equal(payments.METHOD_LABEL.credit_card, 'Kreditkarte');
});

test('BELEGBAUM_GATEWAYS beschränkt die angebotenen Anbieter', (t) => {
  const vorher = process.env.BELEGBAUM_GATEWAYS;
  t.after(() => { if (vorher === undefined) delete process.env.BELEGBAUM_GATEWAYS; else process.env.BELEGBAUM_GATEWAYS = vorher; });

  delete process.env.BELEGBAUM_GATEWAYS;
  assert.deepEqual(gateways.list().map((g) => g.id).sort(), ['bank_transfer', 'paypal', 'stripe']);

  process.env.BELEGBAUM_GATEWAYS = ' Bank_Transfer ';
  assert.deepEqual(gateways.list().map((g) => g.id), ['bank_transfer']);
  assert.equal(gateways.allowed('stripe'), false);
  assert.equal(gateways.allowed('paypal'), false);
  // ältere Zahlungsvorgänge behalten ihre Bezeichnung
  assert.equal(gateways.get('stripe').id, 'stripe');
});
