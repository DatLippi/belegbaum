'use strict';

/** Cash discount (src/cashDiscount.js): terms, split into net and VAT, e-invoice notation, DATEV bookings, credit note. */
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const cd = require('../src/cashDiscount');
const datev = require('../src/datev');
const docs = require('../src/documents');
const { addInvoice, splitAmount } = require('../src/taxReport');
const { calculateTotals, deriveInvoiceStatus } = require('../src/utils');
const { xrechnung } = require('../src/exports');
const { facturxXml } = require('../src/zugferd');
const { toDocShape } = require('../src/pdfService');

test.after(() => db.pool.end());

/** @type {Record<string, any>} */
const on = { cash_discount_enabled: true, cash_discount_percent: 2, cash_discount_days: 10 };
const invoice = (extra = {}) => ({
  number: 'RE-1', invoice_type: 'invoice', invoice_date: '2026-12-28', status: 'sent', total: 119, amount_paid: 0, discount_total: 0,
  exchange_rate: 1, tax_mode: 'standard', client_name: 'Kunde', client_vat_number: '', cash_discount_percent: 2, cash_discount_days: 10, ...extra,
});
const item = (line_total, tax_rate, extra = {}) => ({ line_total, tax_rate, quantity: 1, unit_price: line_total, description: 'X', ...extra });
const split = (inv, items, discount) => {
  const groups = new Map();
  addInvoice(groups, inv, items);
  return splitAmount(groups, Number(inv.exchange_rate), discount);
};

test('offer: 2 % of 119.00 is 2.38, the period crosses the turn of the year', () => {
  assert.deepEqual(cd.discountOffer(invoice()), { percent: 2, days: 10, until: '2027-01-07', amount: 2.38, payable: 116.62, available: true });
  assert.equal(cd.discountOffer(invoice({ amount_paid: 50 })).available, false);
  assert.equal(cd.discountOffer(invoice({ status: 'draft' })).available, false);
  for (const none of [{ cash_discount_percent: null, cash_discount_days: null }, { invoice_type: 'credit' }, { is_deposit: true }, { total: 0 }]) {
    assert.equal(cd.discountOffer(invoice(none)), null);
  }
});

test('terms: company default on creation, stored value on change, limits, switch', () => {
  const fresh = (data, company = on, doc = {}) => cd.readTerms(company, data, { invoice: { invoice_type: 'invoice', ...doc } });
  assert.deepEqual(fresh({}), { percent: 2, days: 10 });
  assert.equal(fresh({}, { ...on, cash_discount_enabled: false }), null);
  assert.equal(fresh({}, on, { is_deposit: true }), null);
  assert.equal(fresh({}, on, { invoice_type: 'credit' }), null);
  assert.equal(fresh({ cash_discount_percent: '' }), null);
  assert.equal(fresh({ cash_discount_percent: null }), null);
  assert.deepEqual(fresh({ cash_discount_percent: '2.25', cash_discount_days: '14' }), { percent: 2.25, days: 14 });
  for (const [percent, days] of [[51, 10], [-1, 10], [2.255, 10], ['x', 10], [2, 0], [2, 1.5], [2, 366], [2, ''], [2, undefined]]) {
    assert.throws(() => fresh({ cash_discount_percent: percent, cash_discount_days: days }), { status: 400 }, `${percent}/${days}`);
  }
  assert.throws(() => fresh({ cash_discount_percent: 2, cash_discount_days: 10 }, {}), { status: 409 });
  assert.throws(() => fresh({ cash_discount_percent: 2, cash_discount_days: 10 }, on, { is_deposit: true }), { status: 400 });

  // Switched off later: the terms on the invoice stay, new ones are refused, removing them works
  const change = (data) => cd.readTerms({}, data, { invoice: invoice(), existing: true });
  assert.deepEqual(change({}), { percent: 2, days: 10 });
  assert.deepEqual(change({ cash_discount_percent: '2', cash_discount_days: '10' }), { percent: 2, days: 10 });
  assert.equal(change({ cash_discount_percent: '' }), null);
  assert.throws(() => change({ cash_discount_percent: 3 }), { status: 409 });
});

test('half a cent is rounded up as in the database; dunning fees stay without a discount', () => {
  assert.deepEqual([cd.discountOffer(invoice({ total: 51.25 })).amount, cd.discountOffer(invoice({ total: 51.25 })).payable], [1.03, 50.22]);
  const reminded = invoice({ total: 124, cash_discount_exempt: 5, terms: '' });
  const { amount, payable } = cd.discountOffer(reminded);
  assert.deepEqual([amount, payable], [2.38, 121.62]);
  assert.equal(cd.einvoiceTerms(reminded), '#SKONTO#TAGE=10#PROZENT=2.00#BASISBETRAG=119.00#\n');
  const items = [item(100, 19), item(5, 0, { discount_exempt: true }), item(-10, 19, { discount_exempt: true, deposit_invoice_id: 7 })];
  assert.equal(cd.feeTotal(items), 5);
  assert.equal(cd.withoutFees(items).length, 2);
});

test('payment terms without deduction: no usual discount, an explicit one is kept; same rule and amounts in the browser', async () => {
  const fresh = (data, company = {}) => cd.readTerms({ ...on, ...company }, data, { invoice: { invoice_type: 'invoice' } });
  assert.equal(fresh({ terms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.' }), null);
  assert.equal(fresh({}, { invoice_terms: 'Payable within 14 days without deduction.' }), null);
  assert.deepEqual(fresh({ terms: 'Zahlbar in 30 Tagen' }, { invoice_terms: 'ohne Abzug' }), { percent: 2, days: 10 });
  assert.deepEqual(fresh({ terms: 'ohne Abzug', cash_discount_percent: 2, cash_discount_days: 10 }), { percent: 2, days: 10 });

  const source = require('node:fs').readFileSync(require.resolve('../public/js/cashDiscount.js'), 'utf8');
  assert.ok(source.includes(String(cd.excludesDiscount).split('=> ')[1]), 'both files need the same expression');
});

test('split into net and VAT (UStAE 10.3 (1)): one rate, two rates, document discount, foreign currency, exempt', () => {
  // 2.38 at 19 %: 2.00 + 0.38
  assert.deepEqual(split(invoice(), [item(100, 19)], 2.38), [{ rate: 19, net: 2, tax: 0.38 }]);
  // 1,190 + 107 = 1,297; 2 % = 25.94: 20.00 + 3.80 and 2.00 + 0.14
  assert.deepEqual(split(invoice(), [item(1000, 19), item(100, 7)], 25.94), [{ rate: 19, net: 20, tax: 3.8 }, { rate: 7, net: 2, tax: 0.14 }]);
  // 1,000 less 10 % = 900 + 171 = 1,071; 2 % = 21.42: 18.00 + 3.42
  assert.deepEqual(split(invoice({ discount_total: 100 }), [item(1000, 19)], 21.42), [{ rate: 19, net: 18, tax: 3.42 }]);
  // 2.38 in a currency with the rate 0.5 = 1.19: 1.00 + 0.19
  assert.deepEqual(split(invoice({ exchange_rate: 0.5 }), [item(100, 19)], 2.38), [{ rate: 19, net: 1, tax: 0.19 }]);
  assert.deepEqual(split(invoice(), [item(100, 0)], 2), [{ rate: 0, net: 2, tax: 0 }]);
});

test('status: money and discount together settle the invoice', () => {
  assert.equal(deriveInvoiceStatus(invoice({ amount_paid: 116.62, cash_discount_taken: 2.38 })), 'paid');
  assert.equal(deriveInvoiceStatus(invoice({ amount_paid: 116.62 })), 'partial');
});

test('e-invoice: notation of BT-20 (BR-DE-18) after the free text, ending with a line break', () => {
  // XR-SKONTO-REGEX of the KoSIT Schematron
  const rule = /(^|\r?\n)#(SKONTO)#TAGE=([0-9]+#PROZENT=[0-9]+\.[0-9]{2})(#BASISBETRAG=-?[0-9]+\.[0-9]{2})?#$/;
  const terms = cd.einvoiceTerms(invoice({ terms: 'Auftrag #12\r\n#SKONTO#TAGE=3#PROZENT=9.00#\nzahlbar in 30 Tagen' }));
  assert.equal(terms, 'Auftrag 12\nzahlbar in 30 Tagen\n#SKONTO#TAGE=10#PROZENT=2.00#\n');
  for (const line of terms.split('\n').filter((l) => l.startsWith('#'))) assert.match(line, rule);
  assert.equal(cd.einvoiceTerms(invoice({ terms: '' })), '#SKONTO#TAGE=10#PROZENT=2.00#\n');
  const none = { cash_discount_percent: null, cash_discount_days: null };
  assert.equal(cd.einvoiceTerms(invoice({ ...none, terms: ' #1 ' })), ' #1 ');
  assert.equal(cd.einvoiceTerms(invoice({ ...none, terms: ' ' })), '');

  const company = { name: 'A', currency: 'EUR' };
  const doc = invoice({ terms: 'Danke' });
  assert.match(xrechnung(doc, company, { name: 'B' }, [item(100, 19)]), /<cbc:Note>Danke\n#SKONTO#TAGE=10#PROZENT=2\.00#\n<\/cbc:Note>/);
  assert.match(facturxXml(doc, company, { name: 'B' }, [item(100, 19)]), /<ram:Description>Danke\n#SKONTO#TAGE=10#PROZENT=2\.00#\n<\/ram:Description>/);
});

test('PDF: terms and discount taken reach the document', () => {
  const shape = toDocShape({ ...invoice({ amount_paid: 116.62, cash_discount_taken: 2.38 }), items: [item(100, 19)] }, 'invoice');
  assert.equal(shape.cash_discount.payable, 116.62);
  assert.equal(shape.cash_discount_taken, 2.38);
  assert.equal(shape.balance, 0);
});

test('DATEV: discount granted to receivables, account per rate and tax mode, both charts', () => {
  const booked = (extra, items, amount, company = {}) => {
    const inv = invoice({ payment_date: '2027-01-05', invoice_number: 'RE-1', ...extra });
    const r = datev.discountBookings({ ...inv, parts: split(inv, items, amount) }, datev.accountsOf(company));
    return r.reason || r.bookings.map((b) => [b.gross, b.account, b.contra, b.date, b.vatId]);
  };
  const day = '2027-01-05';
  assert.deepEqual(booked({}, [item(1000, 19), item(100, 7)], 25.94), [[-23.8, '1410', '8736', day, ''], [-2.14, '1410', '8731', day, '']]);
  assert.deepEqual(booked({}, [item(100, 19)], 2.38, { datev_chart: '04' }), [[-2.38, '1210', '4736', day, '']]);
  // Five digits: accounts are filled up like the others
  assert.deepEqual(booked({}, [item(100, 19)], 2.38, { datev_account_revenue: '84000' }), [[-2.38, '14100', '87360', day, '']]);
  assert.deepEqual(booked({ tax_mode: 'reverse_charge' }, [item(100, 0)], 2), [[-2, '1410', '8741', day, '']]);
  assert.deepEqual(booked({ tax_mode: 'reverse_charge', client_vat_number: 'FR12345678901' }, [item(100, 0)], 2), [[-2, '1410', '8742', day, 'FR12345678901']]);
  assert.deepEqual(booked({ tax_mode: 'intra_eu', client_vat_number: 'FR12345678901' }, [item(100, 0)], 2), [[-2, '1410', '8743', day, 'FR12345678901']]);
  assert.deepEqual(booked({ tax_mode: 'small_business' }, [item(100, 0)], 2), [[-2, '1410', '8730', day, '']]);
  assert.equal(booked({}, [item(100, 16)], 2), 'tax_rate');
  assert.equal(booked({ currency: 'USD' }, [item(100, 19)], 2), 'currency');
});

test('credit note: the discount taken is left out, so that its VAT is not corrected twice', () => {
  const lines = (taken, items) => docs.discountCreditLines({ locale: 'de' }, { ...invoice(), cash_discount_taken: taken, items });
  assert.deepEqual(lines(0, [item(100, 19)]), []);
  const [one, ...rest] = lines(2.38, [item(100, 19)]);
  assert.deepEqual([one.quantity, one.unit_price, one.tax_rate, one.discount_exempt, rest.length], [-1, 2, 19, true, 0]);
  assert.equal(one.description, 'abzgl. Skonto zu Rechnung RE-1');
  assert.deepEqual(lines(25.94, [item(1000, 19), item(100, 7)]).map((l) => [l.unit_price, l.tax_rate]), [[20, 19], [2, 7]]);

  // 4.33 + 0.82 = 5.15 less 0.10: the credit note is over the 5.05 paid
  let off = 0;
  let count = 0;
  for (let cents = 100; cents <= 100000; cents += 37) {
    const items = [item(cents / 100, 19)];
    const { total } = calculateTotals(items);
    const taken = cd.discountOffer(invoice({ total })).amount;
    const credit = calculateTotals([...items, ...docs.discountCreditLines({ locale: 'de' }, { ...invoice({ total }), cash_discount_taken: taken, items })]).total;
    const diff = Math.round((credit - (total - taken)) * 100);
    assert.ok(Math.abs(diff) <= 1, `${total}: ${credit}`);
    if (diff) off++;
    count++;
  }
  // At 19 % no net amount leads to 19 of 119 totals; there the cent remains
  assert.ok(off / count < 0.18, `${off} of ${count}`);
});
