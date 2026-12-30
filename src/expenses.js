'use strict';

/** Record an expense from a request; shared by `POST /api/expenses` and taking over a draft (src/expenseDrafts.js). */
const { round, log, assertPeriodOpen, businessToday } = require('./utils');
const cashBook = require('./cashBook');
const { assertOwned } = require('./ownership');
const { httpError } = require('./errorHandler');
const { paymentColumns, paymentMethod } = require('./expensePayment');
const { readVatCase } = require('./vatCase');
const { readBaseAmount } = require('./companyCurrency');

/**
 * Check the input, insert the expense and log it. Returns the ID.
 * @param {any} t transaction: expense, cash book and log belong together
 * @param {any} company
 * @param {number} userId
 * @param {any} b request body
 */
async function createExpense(t, company, userId, b) {
  if (!b.amount) throw httpError(400, 'Amount is required');
  await assertOwned(company.id, { client: b.client_id }, t);
  const expenseDate = b.expense_date || businessToday();
  const payment = paymentColumns(b.payment_date) || { payment_date: null, payment_open: false };
  const vat = readVatCase(b);
  const method = paymentMethod(b.payment_method);
  const currency = b.currency || company.currency || 'EUR';
  const baseAmount = readBaseAmount(company.currency, { amount: round(b.amount), currency }, b.base_amount);
  assertPeriodOpen(company, expenseDate);
  if (payment.payment_date) assertPeriodOpen(company, payment.payment_date);
  const info = await t.run(
    `INSERT INTO expenses (company_id, client_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable, document_number,
       payment_date, payment_open, no_receipt, vat_case, vat_case_rate, payment_method, base_amount)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    company.id,
    b.client_id || null,
    b.vendor || '',
    b.category || '',
    round(b.amount),
    round(b.tax_amount),
    expenseDate,
    currency,
    b.notes || '',
    !!b.billable,
    typeof b.document_number === 'string' ? b.document_number.trim() : '',
    payment.payment_date,
    payment.payment_open,
    !!b.no_receipt,
    vat.vat_case,
    vat.vat_case_rate,
    method,
    baseAmount
  );
  await cashBook.syncExpense(t, company.id, userId, info.lastInsertRowid);
  await log(company.id, userId, 'expense', info.lastInsertRowid, 'created', `Ausgabe über ${round(b.amount)} erfasst`, t);
  return info.lastInsertRowid;
}

module.exports = { createExpense };
