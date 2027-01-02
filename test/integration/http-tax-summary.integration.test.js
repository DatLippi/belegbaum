'use strict';

/**
 * E2E: the VAT report shows the same amounts per tax rate as the invoices (document discount in percent and as an
 * amount, deposits, credit note, foreign currency); DATEV export and report builder agree with them.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let company;
let client;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  company = (await seedUser({ email: 'tax-a@test.de', companyName: 'Steuer A' })).company;
  await seedUser({ email: 'tax-b@test.de', companyName: 'Steuer B' });
  a = app.client();
  await a.login('tax-a@test.de');
  client = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
  const b = app.client();
  await b.login('tax-b@test.de');
  const other = (await b.post('/api/clients', { name: 'Fremd' })).data.data.id;
  await b.post('/api/invoices', { client_id: other, status: 'sent', invoice_date: '2026-01-10', items: [line(9999, 19)] });
});

test.after(async () => {
  if (app) await app.close();
});

const line = (unit_price, tax_rate, extra = {}) => ({ description: 'Leistung', quantity: 1, unit_price, tax_rate, ...extra });
const post = async (body) => {
  const res = await a.post('/api/invoices', { client_id: client, status: 'sent', ...body });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
};
const summary = async (from, to) => (await a.get(`/api/reports/tax-summary?from=${from}&to=${to}`)).data.data;
const rowsOf = (d) => d.rows.map((r) => [Number(r.tax_rate), r.net, r.tax]);

test('percent discount: report, DATEV export and report builder agree with the invoice', opts, async () => {
  const inv = await post({ invoice_date: '2026-01-10', discount: 10, items: [line(1000, 19)] });
  assert.equal(inv.tax_total, 171);
  const d = await summary('2026-01-01', '2026-01-31');
  assert.deepEqual(rowsOf(d), [[19, 900, 171]], 'other companies do not count');
  assert.deepEqual(d.totals, { net: 900, tax: 171 });

  const datev = (await a.get('/api/exports/datev.csv?from=2026-01-01&to=2026-01-31')).data;
  // One gross amount on the automatic account for 19 %: 900 + 171
  const amounts = datev.split('\r\n').filter((l) => l.includes(inv.number)).map((l) => l.split(';')).map((f) => [f[0], f[1], f[7]]);
  assert.deepEqual(amounts, [['1071,00', '"S"', '8400']]);

  const built = await a.post('/api/reports/builder/run', {
    definition: { entity: 'invoice_items', group_by: ['tax_rate'], metrics: [{ fn: 'sum', field: 'net' }, { fn: 'sum', field: 'tax' }], from: '2026-01-01', to: '2026-01-31' },
  });
  assert.deepEqual(built.data.data.map((r) => [r.tax_rate, Number(r.sum_net), Number(r.sum_tax)]), [['19', 900, 171]]);
});

test('amount discount over two tax rates, foreign currency, no drafts or pro forma', opts, async () => {
  // 30 off 400 = 7.5 %: 277.50 / 52.73 and 92.50 / 6.48; USD: (200 - 10 %) x 0.5 = 90 / 17.10
  await post({ invoice_date: '2026-02-10', discount: 30, is_amount_discount: true, items: [line(300, 19), line(100, 7)] });
  await post({ invoice_date: '2026-02-11', discount: 10, currency: 'USD', exchange_rate: 0.5, items: [line(200, 19)] });
  await post({ invoice_date: '2026-02-12', status: 'draft', items: [line(5000, 19)] });
  await post({ invoice_date: '2026-02-12', invoice_type: 'proforma', items: [line(5000, 19)] });
  const d = await summary('2026-02-01', '2026-02-28');
  assert.deepEqual(rowsOf(d), [[7, 92.5, 6.48], [19, 367.5, 69.83]]);
  assert.deepEqual(d.totals, { net: 460, tax: 76.31 });

  // The same result when the invoices are read in several batches
  const { vatByRate } = require('../../src/taxReport');
  assert.deepEqual((await vatByRate(company.id, '2026-02-01', '2026-02-28', 1)).map((r) => [r.tax_rate, r.net, r.tax]), rowsOf(d));
});

test('deposit and final invoice add up to the quote; a credit note takes the discount back', opts, async () => {
  const today = require('../../src/utils').businessToday();
  const sent = (id) => a.post(`/api/invoices/${id}/status`, { status: 'sent' });
  const quote = (await a.post('/api/quotes', { client_id: client, discount: 10, items: [line(1000, 19)] })).data.data;
  const deposit = (await a.post(`/api/quotes/${quote.id}/deposit`, { percent: 50 })).data.data;
  await sent(deposit.id);
  assert.deepEqual(rowsOf(await summary(today, today)), [[19, 450, 85.5]]);
  const final = (await a.post(`/api/quotes/${quote.id}/convert`)).data.data;
  await sent(final.id);
  assert.deepEqual(rowsOf(await summary(today, today)), [[19, 900, 171]]);

  const inv = await post({ invoice_date: today, discount: 20, items: [line(500, 19)] });
  assert.deepEqual(rowsOf(await summary(today, today)), [[19, 1300, 247]]);
  const credit = (await a.post(`/api/invoices/${inv.id}/credit`, {})).data.data;
  await sent(credit.id);
  assert.deepEqual(rowsOf(await summary(today, today)), [[19, 900, 171]]);
});

test('dunning fee: not discounted, also after editing and in the credit note; report, DATEV and builder agree', opts, async () => {
  const { addFee } = require('../../src/dunning');
  // Fixed discount of 100 on 1,000: 900 + 171 = 1,071; the fee of 5 comes on top
  const inv = await post({ invoice_date: '2025-05-10', discount: 100, is_amount_discount: true, items: [line(1000, 19)] });
  assert.equal(inv.total, 1071);
  await addFee(inv.id, 5);
  const amounts = (d) => [d.discount_total, d.tax_total, d.total];
  const charged = (await a.get(`/api/invoices/${inv.id}`)).data.data;
  assert.deepEqual(amounts(charged), [100, 171, 1076]);
  assert.deepEqual(charged.items.map((it) => it.discount_exempt), [false, true]);

  const range = 'from=2025-05-01&to=2025-05-31';
  assert.deepEqual(rowsOf(await summary('2025-05-01', '2025-05-31')), [[0, 5, 0], [19, 900, 171]]);
  const datev = (await a.get(`/api/exports/datev.csv?${range}`)).data.split('\r\n').filter((l) => l.includes(inv.number)).map((l) => l.split(';'));
  assert.deepEqual(datev.map((f) => [f[0], f[7]]), [['1071,00', '8400'], ['5,00', '8200']]);
  const built = await a.post('/api/reports/builder/run', {
    definition: { entity: 'invoice_items', group_by: ['tax_rate'], metrics: [{ fn: 'sum', field: 'net' }], from: '2025-05-01', to: '2025-05-31' },
  });
  assert.deepEqual(built.data.data.map((r) => [r.tax_rate, Number(r.sum_net)]).sort(), [['0', 5], ['19', 900]]);

  const edited = await a.put(`/api/invoices/${inv.id}`, { discount: 100, is_amount_discount: true, items: charged.items });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.deepEqual(amounts(edited.data.data), [100, 171, 1076]);
  // A client that does not know the field keeps the fee; false or another description removes the exemption
  const put = async (change) => amounts((await a.put(`/api/invoices/${inv.id}`, {
    discount: 100, is_amount_discount: true,
    items: charged.items.map(({ discount_exempt, ...it }) => (discount_exempt ? { ...it, ...change } : it)),
  })).data.data);
  assert.deepEqual(await put({}), [100, 171, 1076]);
  // Discount at 19 %: 100 × 1000 / 1005 = 99.50, so 900.50 net × 19 % = 171.095 → 171.10
  assert.equal((await put({ description: 'Beratung' }))[1], 171.1, 'spread over 1,005');
  assert.deepEqual(await put({ discount_exempt: true }), [100, 171, 1076]);
  assert.equal((await put({ discount_exempt: false }))[1], 171.1);
  assert.deepEqual(await put({ discount_exempt: true }), [100, 171, 1076]);
  await addFee(inv.id, 10);
  assert.deepEqual(amounts((await a.get(`/api/invoices/${inv.id}`)).data.data), [100, 171, 1086], 'a second fee');
  assert.deepEqual(amounts((await a.post(`/api/invoices/${inv.id}/credit`, {})).data.data), [100, 171, 1086]);
});

test('a credit note takes the exchange rate of its invoice: both cancel out in the report, DATEV and report builder', opts, async () => {
  const { db } = require('../helpers/testDb');
  const inv = await post({ invoice_date: '2025-06-10', currency: 'USD', exchange_rate: 0.854321, items: [line(200, 19)] });
  const credit = (await a.post(`/api/invoices/${inv.id}/credit`, {})).data.data;
  assert.deepEqual([credit.currency, Number(credit.exchange_rate), credit.total], ['USD', 0.854321, 238]);
  await db.run("UPDATE invoices SET invoice_date='2025-06-20', status='sent' WHERE id=?", credit.id);

  assert.deepEqual(rowsOf(await summary('2025-06-01', '2025-06-30')), [[19, 0, 0]]);
  // 238 x 0.854321 = 203.33
  const range = 'from=2025-06-01&to=2025-06-30';
  const datev = (await a.get(`/api/exports/datev.csv?${range}`)).data.trim().split('\r\n').slice(2).map((l) => l.split(';'));
  assert.deepEqual(datev.map((f) => [f[0], f[1], f[10]]), [['203,33', '"S"', `"${inv.number}"`], ['203,33', '"H"', `"${credit.number}"`]]);
  assert.deepEqual((await a.get(`/api/exports/datev/check?${range}`)).data.data.skipped, []);
  const built = await a.post('/api/reports/builder/run', {
    definition: { entity: 'invoice_items', group_by: ['tax_rate'], metrics: [{ fn: 'sum', field: 'net' }], from: '2025-06-01', to: '2025-06-30' },
  });
  assert.deepEqual(built.data.data.map((r) => Number(r.sum_net)), [0]);

  // Without a rate on the invoice the credit note has none either, and DATEV names both
  const bare = await post({ invoice_date: '2025-07-10', currency: 'USD', items: [line(200, 19)] });
  const bareCredit = (await a.post(`/api/invoices/${bare.id}/credit`, {})).data.data;
  await db.run("UPDATE invoices SET invoice_date='2025-07-20', status='sent' WHERE id=?", bareCredit.id);
  const { skipped } = (await a.get('/api/exports/datev/check?from=2025-07-01&to=2025-07-31')).data.data;
  assert.deepEqual(skipped.map((s) => [s.number, s.reason]), [[bare.number, 'currency'], [bareCredit.number, 'currency']]);
});

test('changing the currency without a new rate drops the old exchange rate; other changes keep it', opts, async () => {
  const inv = await post({ invoice_date: '2025-08-10', currency: 'USD', exchange_rate: 0.5, items: [line(200, 19)] });
  const credit = (await a.post(`/api/invoices/${inv.id}/credit`, {})).data.data;
  const put = async (body) => {
    const res = await a.put(`/api/invoices/${credit.id}`, { items: [line(200, 19)], ...body });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return [res.data.data.currency, Number(res.data.data.exchange_rate)];
  };
  assert.deepEqual(await put({}), ['USD', 0.5]);
  assert.deepEqual(await put({ currency: 'USD' }), ['USD', 0.5]);
  assert.deepEqual(await put({ currency: 'CHF', exchange_rate: 0.9 }), ['CHF', 0.9]);
  assert.deepEqual(await put({ currency: 'EUR' }), ['EUR', 1]);
});

test('quotes do not know lines without the document discount', opts, async () => {
  const res = await a.post('/api/quotes', { client_id: client, discount: 10, items: [line(1000, 19, { discount_exempt: true })] });
  assert.equal(res.data.data.discount_total, 100);
});

test('invoices for supplies in another period are named in the report and in the DATEV check; the amounts stay by invoice date', opts, async () => {
  const inv = await post({ invoice_date: '2024-02-05', service_from: '2024-01-01', service_to: '2024-01-31', items: [line(1000, 19)] });
  await post({ invoice_date: '2024-02-06', items: [line(100, 19)] });
  await post({ invoice_date: '2024-02-07', status: 'draft', service_from: '2024-01-15', items: [line(100, 19)] });
  const [january, february, both] = [await summary('2024-01-01', '2024-01-31'), await summary('2024-02-01', '2024-02-29'), await summary('2024-01-01', '2024-02-29')];
  const none = { count: 0, numbers: [] };
  const one = { count: 1, numbers: [inv.number] };
  const noCredits = { credited: none, refunded: none };
  assert.deepEqual([rowsOf(january), rowsOf(february)], [[], [[19, 1100, 209]]]);
  assert.deepEqual([january.other_period, february.other_period, both.other_period], [{ issued: none, supplied: one, ...noCredits }, { issued: one, supplied: none, ...noCredits }, { issued: none, supplied: none, ...noCredits }]);
  const review = async () => (await a.get('/api/exports/datev/check?from=2024-02-01&to=2024-02-29')).data.data.review;
  assert.deepEqual(await review(), [{ type: 'invoice', id: inv.id, number: inv.number, reason: 'service_month' }]);
  await a.put('/api/settings/company', { vat_on_receipts: true });
  assert.deepEqual(await review(), [], 'on receipts the payment counts');
  await a.put('/api/settings/company', { vat_on_receipts: false });
});

test('a credit note for a paid invoice is named where its refund falls in another period; the amounts stay by its own date', opts, async () => {
  const pay = async (doc, amount, payment_date) => assert.equal((await a.post('/api/payments', { client_id: client, invoice_id: doc.id, amount, payment_date })).status, 201);
  const creditOf = async (invoice, date) => {
    const credit = (await a.post(`/api/invoices/${invoice.id}/credit`, {})).data.data;
    assert.equal((await a.put(`/api/invoices/${credit.id}`, { invoice_date: date, items: credit.items })).status, 200);
    assert.equal((await a.post(`/api/invoices/${credit.id}/status`, { status: 'sent' })).status, 200);
    return credit;
  };
  const paid = await post({ invoice_date: '2023-04-14', items: [line(250, 19)] });
  await pay(paid, 297.5, '2023-04-28');
  const unpaid = await post({ invoice_date: '2023-04-14', items: [line(100, 19)] });
  const credit = await creditOf(paid, '2023-06-11');
  await creditOf(unpaid, '2023-06-12');
  const none = { count: 0, numbers: [] };
  const one = { count: 1, numbers: [credit.number] };
  const june = () => summary('2023-06-01', '2023-06-30');
  const review = async (month) => (await a.get(`/api/exports/datev/check?from=2023-${month}-01&to=2023-${month}-30`)).data.data.review;
  assert.deepEqual((await june()).other_period, { issued: none, supplied: none, credited: one, refunded: none }, 'not paid back yet');
  await pay(credit, 297.5, '2023-07-16');
  const [now, july, both] = [await june(), await summary('2023-07-01', '2023-07-31'), await summary('2023-06-01', '2023-07-31')];
  assert.deepEqual([rowsOf(now), rowsOf(july)], [[[19, -350, -66.5]], []]);
  assert.deepEqual([now, july, both].map((r) => [r.other_period.credited, r.other_period.refunded]), [[one, none], [none, one], [none, none]]);
  assert.deepEqual([await review('06'), await review('07')], [[{ type: 'invoice', id: credit.id, number: credit.number, reason: 'refund_month' }], []]);
  await a.put('/api/settings/company', { vat_on_receipts: true });
  assert.deepEqual([(await june()).other_period.credited, await review('06')], [none, []], 'on receipts the payment counts');
  await a.put('/api/settings/company', { vat_on_receipts: false });
});
