'use strict';

/**
 * E2E: the DATEV booking batch contains the issued documents of the period with gross amounts, names what is missing,
 * and uses the accounts from the settings. Also: a dunning fee keeps the deposit deduction of a final invoice.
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
  company = (await seedUser({ email: 'datev-a@test.de', companyName: 'Datev A' })).company;
  await seedUser({ email: 'datev-b@test.de', companyName: 'Datev B' });
  a = app.client();
  await a.login('datev-a@test.de');
  client = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
  const b = app.client();
  await b.login('datev-b@test.de');
  await b.post('/api/expenses', { amount: 999, vendor: 'Fremd', expense_date: '2026-01-10' });
});

test.after(async () => {
  if (app) await app.close();
});

const line = (unit_price, tax_rate) => ({ description: 'Leistung', quantity: 1, unit_price, tax_rate });
const post = async (body) => {
  const res = await a.post('/api/invoices', { client_id: client, status: 'sent', ...body });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
};
const batch = async (from, to) => {
  const res = await a.get(`/api/exports/datev.csv?from=${from}&to=${to}`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { res, lines: res.data.trim().split('\r\n').slice(2).map((l) => l.split(';')) };
};

test('issued invoices, credit note, foreign currency and expenses; no drafts, pro forma or cancelled invoices', opts, async () => {
  const inv = await post({ invoice_date: '2026-01-10', items: [line(1000, 19), line(100, 7)] });
  const usd = await post({ invoice_date: '2026-01-11', currency: 'USD', exchange_rate: 0.5, items: [line(200, 19)] });
  const credit = await post({ invoice_date: '2026-01-12', invoice_type: 'credit', items: [line(100, 19)] });
  await post({ invoice_date: '2026-01-13', status: 'draft', items: [line(5000, 19)] });
  await post({ invoice_date: '2026-01-13', invoice_type: 'proforma', items: [line(5000, 19)] });
  const cancelled = await post({ invoice_date: '2026-01-13', items: [line(5000, 19)] });
  assert.equal((await a.post(`/api/invoices/${cancelled.id}/status`, { status: 'cancelled' })).status, 200);
  await post({ invoice_date: '2026-02-01', items: [line(5000, 19)] });
  const odd = await post({ invoice_date: '2026-01-14', items: [line(100, 20)] });
  await a.post('/api/expenses', { amount: 119, tax_amount: 19, vendor: 'Papierhaus', category: 'Bürobedarf', expense_date: '2026-01-15', document_number: 'R 77' });
  await a.post('/api/expenses', { amount: 10, vendor: 'Overseas', currency: 'USD', expense_date: '2026-01-16' });

  const { res, lines } = await batch('2026-01-01', '2026-01-31');
  assert.match(res.headers.get('content-disposition'), /EXTF_Buchungsstapel_2026-01-01_2026-01-31\.csv/);
  assert.deepEqual(lines.map((f) => [f[0], f[1], f[6], f[7], f[8], f[9], f[10]]), [
    ['1190,00', '"S"', '1410', '8400', '', '1001', `"${inv.number}"`],
    ['107,00', '"S"', '1410', '8300', '', '1001', `"${inv.number}"`],
    ['119,00', '"S"', '1410', '8400', '', '1101', `"${usd.number}"`],
    ['119,00', '"H"', '1410', '8400', '', '1201', `"${credit.number}"`],
    ['119,00', '"H"', '1610', '4900', '"9"', '1501', '"R-77"'],
  ]);

  const check = (await a.get('/api/exports/datev/check?from=2026-01-01&to=2026-01-31')).data.data;
  assert.equal(check.bookings, 5);
  assert.equal(check.numbers_missing, true);
  assert.deepEqual(check.skipped.map((s) => [s.type, s.number, s.reason]), [['invoice', odd.number, 'tax_rate'], ['expense', 'Overseas', 'currency']]);
});

test('settings: chart, own accounts and numbers; invalid values and periods over two years are refused', opts, async () => {
  const save = (body) => a.put('/api/settings/company', body);
  assert.equal((await save({ datev_chart: '05' })).status, 400);
  assert.equal((await save({ datev_account_expense: '49x' })).status, 400);
  assert.equal((await save({ datev_account_expense: '0000' })).status, 400);
  assert.equal((await save({ datev_chart: '04', datev_account_debit: '10000', datev_consultant_number: '29098', datev_client_number: '55003' })).status, 200);
  const { lines } = await batch('2026-02-01', '2026-02-28');
  assert.deepEqual(lines.map((f) => [f[0], f[6], f[7]]), [['5950,00', '10000', '4400']]);
  assert.equal((await a.get('/api/exports/datev/check?from=2026-02-01&to=2026-02-28')).data.data.numbers_missing, false);
  for (const url of ['/api/exports/datev.csv', '/api/exports/datev/check']) {
    assert.equal((await a.get(`${url}?from=2025-12-01&to=2026-01-31`)).status, 400);
  }
});

test('dunning fee on a final invoice: the discount still leaves the deposit deduction alone', opts, async () => {
  const { db } = require('../helpers/testDb');
  const { addFee } = require('../../src/dunning');
  const quote = (await a.post('/api/quotes', { client_id: client, discount: 100, is_amount_discount: true, items: [line(1000, 19)] })).data.data;
  const deposit = (await a.post(`/api/quotes/${quote.id}/deposit`, { percent: 50 })).data.data;
  await a.post(`/api/invoices/${deposit.id}/status`, { status: 'sent' });
  await addFee(deposit.id, 7);
  const final = (await a.post(`/api/quotes/${quote.id}/convert`)).data.data;
  const deductions = () => db.all('SELECT deposit_invoice_id, line_total FROM invoice_items WHERE invoice_id=? AND deposit_invoice_id IS NOT NULL ORDER BY sort_order', final.id);
  const before = await deductions();
  // 1,000 less 100 = 900, half of it is the deposit; its own fee of 7 stays owed there and is not deducted
  assert.deepEqual(before.map((d) => Number(d.line_total)), [-450]);
  assert.equal(Number(final.total), 535.5);
  await addFee(final.id, 5);
  assert.deepEqual(await deductions(), before);
  const after = await db.get('SELECT subtotal, discount_total FROM invoices WHERE id=? AND company_id=?', final.id, company.id);
  assert.equal(Number(after.discount_total), 100);
  assert.equal(Number(after.subtotal), Number(final.subtotal) + 5);
});

test('dunning fee on a reverse charge invoice: posted to the account for 0 %, not as an EU service', opts, async () => {
  const { addFee } = require('../../src/dunning');
  const eu = (await a.post('/api/clients', { name: 'EU Kunde', country: 'AT', vat_number: 'ATU12345678' })).data.data.id;
  const inv = await post({ client_id: eu, invoice_date: '2026-04-10', tax_mode: 'reverse_charge', discount: 10, items: [line(1000, 0)] });
  await addFee(inv.id, 5);
  const { lines } = await batch('2026-04-01', '2026-04-30');
  // Chart 04 since the settings test; 1,000 less 10 % = 900
  assert.deepEqual(lines.map((f) => [f[0], f[1], f[7], f[39]]), [['900,00', '"S"', '4336', '"ATU12345678"'], ['5,00', '"S"', '4200', '']]);
});
