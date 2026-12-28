'use strict';

/** Fallback payment route: transfer instructions, confirmed manually by accounting. */
module.exports = {
  id: 'bank_transfer',
  label: 'Überweisung',
  methods: ['bank_transfer'],
  defaultMethods: ['bank_transfer'],
  configFields: [],
  isConfigured() {
    return true;
  },
  instructions(company, invoice) {
    return {
      provider: 'bank_transfer',
      amount: invoice.balance != null ? invoice.balance : invoice.total,
      currency: invoice.currency || company.currency,
      reference: `${invoice.number}`,
      bank_details: company.bank_details || '',
    };
  },
};
