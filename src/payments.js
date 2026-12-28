'use strict';

/**
 * Payment methods (`payments.method`) and transfer instructions.
 * Online payments (Stripe, PayPal, SEPA) go through `src/onlinePayments.js`,
 * the providers themselves are plugins in `src/integrations/`.
 */

const gateways = require('./integrations');

/** Payment methods for recorded payments (`payments.method`). */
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
