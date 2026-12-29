'use strict';

/** Finds the credit notes of an invoice: the dunning run, reminders, push and the customer portal look them up per invoice. */
module.exports = {
  id: '0062_credit_note_index',
  async up(exec) {
    await exec('CREATE INDEX IF NOT EXISTS idx_invoices_credit_for ON invoices(credit_for_invoice_id) WHERE credit_for_invoice_id IS NOT NULL;');
  },
};
