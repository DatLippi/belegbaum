'use strict';

/**
 * From which day on does a credit note reduce the tax base of its invoice, when the VAT is calculated on supplies?
 *
 * UStAE 17.1 (2) sentence 3 (read 2027-01-02, version of the decree published by the Federal Ministry of Finance): if supplier and client
 * agree on paying back money that was paid, the tax base is only reduced as far as it is really paid back, in the period of the refund. The
 * same applies when the supply is undone after the payment (17.1 (8) sentence 5).
 * The part that the client has not paid yet needs no refund: it counts with the credit note.
 *
 * So on every day the reduction is what was paid back on the credit note, plus the rest of it as far as it is covered by the unpaid part of the
 * invoice. Money that arrives after the credit note shrinks that part: then it has to be paid back first. Offsetting against another invoice
 * equals a payment (UStAE 13.6 (1) sentence 12) and is recorded as one on both documents.
 */
const { round } = require('./utils');

const day = (v) => (v ? String(v).slice(0, 10) : '');
const sum = (list, value) => round(list.reduce((s, x) => s + (Number(value(x)) || 0), 0));

/** Price of the supplies in a document; a dunning fee is no part of it and is paid last. */
const supplies = (doc) => round(Number(doc.total) - (Number(doc.fees) || 0));

/** Paid on a document until the end of `date`: `money` for the supplies and the cash discounts. */
function paidUntil(doc, date) {
  const payments = (doc.payments || []).filter((p) => day(p.payment_date) <= date);
  const discount = sum(payments, (p) => p.cash_discount);
  const money = round(sum(payments, (p) => p.amount) + (Number(doc.legacy_paid) || 0));
  return { money: Math.min(money, Math.max(0, round(supplies(doc) - discount))), discount };
}

/** What one unit of the currency of `doc` is worth in the currency of the invoice. */
const worth = (doc, invoice) => (doc.currency === invoice.currency ? 1 : (Number(doc.exchange_rate) || 1) / (Number(invoice.exchange_rate) || 1));

/**
 * @param {any} credit  with `id`, `invoice_date`, `total`, `fees` and `payments` (refunds)
 * @param {any} invoice  the corrected invoice, the same fields, plus `is_legacy`, `legacy_paid` and `credits` (its other issued credit notes)
 * @param {{ due: string, advances: boolean }} options  `due`: first day on which both the credit note and the supply exist. Until then only refunds of
 *   advance payments count, if those are declared at all (`advances`)
 * @returns {{ steps: { date: string, amount: number, discount: number }[], waiting: number }}  `steps`: the reduction (gross, currency of the credit
 *   note) after each day on which it can change, and the cash discount taken back until then. `waiting`: what will only count when it is paid back
 */
function creditReduction(credit, invoice, { due, advances }) {
  const issued = day(credit.invoice_date);
  const all = [credit, ...(invoice.credits || [])].sort((a, b) => day(a.invoice_date).localeCompare(day(b.invoice_date)) || a.id - b.id);
  // An invoice from another program, or from before version 0.14.0, can be some cents lower than its credit note (PAYABLE in invoiceAmounts.js)
  const tolerance = invoice.is_legacy ? 0.1 : 0.01;
  const on = (date) => {
    const paid = paidUntil(invoice, date);
    let unpaid = date < due ? 0 : Math.max(0, round(supplies(invoice) - paid.discount - paid.money));
    for (const c of all) {
      if (day(c.invoice_date) > date) continue;
      const back = paidUntil(c, date);
      const rest = round(supplies(c) - back.discount - back.money);
      const room = round(unpaid / worth(c, invoice));
      const covered = room > 0 && round(rest - room) <= tolerance ? rest : Math.min(rest, room);
      unpaid = Math.max(0, round(unpaid - covered * worth(c, invoice)));
      if (c === credit) return { date, amount: date < due && !advances ? 0 : round(back.money + covered), discount: back.discount, rest: round(rest - covered) };
    }
    return { date, amount: 0, discount: 0, rest: 0 };
  };
  const dates = [due, ...[invoice, ...all].flatMap((d) => (d.payments || []).map((p) => day(p.payment_date))), ...all.map((c) => day(c.invoice_date))];
  const states = [...new Set(dates.map((d) => (d < issued ? issued : d)))].sort().map(on);
  return { steps: states.map(({ rest: _rest, ...step }) => step), waiting: states[states.length - 1].rest };
}

module.exports = { creditReduction };
