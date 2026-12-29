'use strict';

/** Record an expense from a request; shared by `POST /api/expenses` and taking over a draft (src/expenseDrafts.js). */
const { round, log, assertPeriodOpen, businessToday } = require('./utils');
const { assertOwned } = require('./ownership');
const { httpError } = require('./errorHandler');
const { paymentColumns } = require('./expensePayment');
const { readVatCase } = require('./vatCase');

/**
 * Check the input, insert the expense and log it. Returns the ID.
 * @param {any} q `db` or a transaction
 * @param {any} company
 * @param {number} userId
 * @param {any} b request body
 */
async function createExpense(q, company, userId, b) {
  if (!b.amount) throw httpError(400, 'Amount is required');
  await assertOwned(company.id, { client: b.client_id }, q);
  const expenseDate = b.expense_date || businessToday();
  const payment = paymentColumns(b.payment_date) || { payment_date: null, payment_open: false };
  const vat = readVatCase(b);
  assertPeriodOpen(company, expenseDate);
  if (payment.payment_date) assertPeriodOpen(company, payment.payment_date);
  const info = await q.run(
    `INSERT INTO expenses (company_id, client_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable, document_number,
       payment_date, payment_open, no_receipt, vat_case, vat_case_rate)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    company.id,
    b.client_id || null,
    b.vendor || '',
    b.category || '',
    round(b.amount),
    round(b.tax_amount),
    expenseDate,
    b.currency || company.currency || 'EUR',
    b.notes || '',
    !!b.billable,
    typeof b.document_number === 'string' ? b.document_number.trim() : '',
    payment.payment_date,
    payment.payment_open,
    !!b.no_receipt,
    vat.vat_case,
    vat.vat_case_rate
  );
  await log(company.id, userId, 'expense', info.lastInsertRowid, 'created', `Ausgabe über ${round(b.amount)} erfasst`, q);
  return info.lastInsertRowid;
}

module.exports = { createExpense };
