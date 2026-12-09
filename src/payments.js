'use strict';

/**
 * Zahlungsarten (`payments.method`) und Überweisungsanweisung.
 * Online-Zahlungen (Stripe, PayPal, SEPA) laufen über `src/onlinePayments.js`,
 * die Anbieter selbst sind Plugins in `src/integrations/`.
 */

const gateways = require('./integrations');

/** Zahlungsarten für erfasste Zahlungen (`payments.method`). */
const METHODS = ['bank_transfer', 'cash', 'credit_card', 'paypal', 'sepa', 'check', 'other'];
const METHOD_LABEL = {
  bank_transfer: 'Banküberweisung',
  cash: 'Bar',
  credit_card: 'Kreditkarte',
  paypal: 'PayPal',
  sepa: 'SEPA-Lastschrift',
  check: 'Scheck',
  other: 'Sonstiges',
};

function bankInstructions(company, invoice) {
  return gateways.get('bank_transfer').instructions(company, invoice);
}

module.exports = { METHODS, METHOD_LABEL, bankInstructions };
