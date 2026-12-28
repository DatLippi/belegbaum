'use strict';

/** E2E: small business (§ 19 UStG) – setting, new and existing documents, deposits, recurring, credit note, import, DATEV. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let c;
let client;
let today;
const items = [{ description: 'Beratung', quantity: 10, unit_price: 100, tax_rate: 19 }];
const sums = (d) => [d.tax_mode, d.subtotal, d.tax_total, d.total];
const scheme = (body) => c.put('/api/settings/company', body);
const ok = (res, status = 201) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../helpers/testDb').db;
  await require('../helpers/testDb').reset();
  today = require('../../src/utils').businessToday();
  await seedUser({ email: 'inhaber@test.de', companyName: 'Atelier Muster' });
  c = app.client();
  await c.login('inhaber@test.de');
  client = ok(await c.post('/api/clients', { name: 'Kunde AG', email: 'kunde@test.de' }));
});

test.beforeEach(async () => {
  if (enabled) await scheme({ small_business: false, small_business_from: '', small_business_until: '' });
});

test.after(async () => {
  if (app) await app.close();
});

test('setting: off by default, checked, logged in the hash chain', opts, async () => {
  assert.equal(ok(await c.get('/api/settings/company'), 200).small_business, false);
  assert.equal((await scheme({ small_business_from: '2026-02-30' })).status, 400);
  assert.equal((await scheme({ small_business_from: '2026-07-01', small_business_until: '2026-06-30' })).status, 400);
  const saved = ok(await scheme({ small_business: true, small_business_from: '2026-01-01' }), 200);
  assert.deepEqual([saved.small_business, saved.small_business_from, saved.small_business_until], [true, '2026-01-01', null]);
  const entry = await db.get("SELECT message FROM activity_log WHERE action='small_business' ORDER BY id DESC LIMIT 1");
  assert.match(entry.message, /aus → an \(ab 2026-01-01, bis unbegrenzt\)/);
  assert.equal((await c.put(`/api/clients/${client.id}`, { tax_mode: 'small_business' })).status, 400);
  assert.equal((await c.post('/api/invoices', { client_id: client.id, items, tax_mode: 'other' })).status, 400);
});

test('new documents carry no VAT, existing ones stay as they are', opts, async () => {
  const before = ok(await c.post('/api/invoices', { client_id: client.id, items }));
  const issued = ok(await c.post('/api/invoices', { client_id: client.id, items, status: 'sent' }));
  assert.deepEqual(sums(before), ['standard', 1000, 190, 1190]);
  await scheme({ small_business: true });

  assert.deepEqual(sums(ok(await c.post('/api/invoices', { client_id: client.id, items }))), ['small_business', 1000, 0, 1000]);
  assert.deepEqual(sums(ok(await c.post('/api/quotes', { client_id: client.id, items }))), ['small_business', 1000, 0, 1000]);
  assert.deepEqual(sums(ok(await c.get(`/api/invoices/${issued.id}`), 200)), ['standard', 1000, 190, 1190]);

  // The credit note corrects the invoice as it was issued: 1,190 with VAT, not 1,000; bulk actions may issue it
  const credit = ok(await c.post(`/api/invoices/${issued.id}/credit`, {}));
  assert.deepEqual(sums(credit), ['standard', 1000, 190, 1190]);
  assert.equal((await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [credit.id] })).data.data.succeeded, 1);

  // The old draft is not issued in bulk with VAT; with the new tax mode it is
  const bulk = () => c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [before.id] });
  assert.equal((await bulk()).data.data.failed, 1);
  assert.deepEqual(sums(ok(await c.put(`/api/invoices/${before.id}`, { items, tax_mode: 'small_business' }), 200)), ['small_business', 1000, 0, 1000]);
  assert.equal((await bulk()).data.data.succeeded, 1);

  // The other way round: an exempt draft is not issued in bulk once the exemption no longer applies
  const exempt = ok(await c.post('/api/invoices', { client_id: client.id, items }));
  await scheme({ small_business: false });
  const late = (await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [exempt.id] })).data.data;
  assert.deepEqual([late.succeeded, late.failed], [0, 1]);
  assert.equal(ok(await c.get('/api/audit/verify?deep=1'), 200).ok, true);
});

test('change during the year: the date of supply decides', opts, async () => {
  await scheme({ small_business: true, small_business_until: '2026-06-30' });
  const mode = async (body) => ok(await c.post('/api/invoices', { client_id: client.id, items, ...body })).tax_mode;
  assert.equal(await mode({ invoice_date: '2026-07-05', service_from: '2026-06-01', service_to: '2026-06-30' }), 'small_business');
  assert.equal(await mode({ invoice_date: '2026-07-05', service_from: '2026-07-01' }), 'standard');
  assert.equal(await mode({ invoice_date: '2026-06-30' }), 'small_business');
  assert.equal(await mode({ invoice_date: '2026-07-01' }), 'standard');
  const auto = async (date) => ok(await c.get(`/api/clients/${client.id}/tax-mode?date=${date}`), 200).tax_mode;
  assert.deepEqual([await auto('2026-06-30'), await auto('2026-07-01')], ['small_business', 'standard']);
  assert.equal((await c.get(`/api/clients/${client.id}/tax-mode?date=2026-13-01`)).status, 400);
});

test('deposit and final invoice keep the scheme of the quote: 1,000 less 300 = 700', opts, async () => {
  await scheme({ small_business: true });
  const quote = ok(await c.post('/api/quotes', { client_id: client.id, items }));
  const deposit = ok(await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 30 }));
  assert.deepEqual(sums(deposit), ['small_business', 300, 0, 300]);
  await c.post(`/api/invoices/${deposit.id}/status`, { status: 'sent' });
  await scheme({ small_business: false });
  const converted = await c.post(`/api/quotes/${quote.id}/convert`, {});
  assert.ok([200, 201].includes(converted.status), JSON.stringify(converted.data));
  const final = converted.data.data;
  assert.deepEqual(sums(final), ['small_business', 700, 0, 700]);
  assert.equal((await c.put(`/api/invoices/${final.id}`, { items, tax_mode: 'standard' })).status, 400);
});

test('a deposit with VAT cannot be deducted from an exempt final invoice', opts, async () => {
  const quote = ok(await c.post('/api/quotes', { client_id: client.id, items }));
  const deposit = ok(await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 30 }));
  await c.post(`/api/invoices/${deposit.id}/status`, { status: 'sent' });
  await scheme({ small_business: true });
  const final = ok(await c.post('/api/invoices', { client_id: client.id, items }));
  assert.ok(!ok(await c.get(`/api/invoices/${final.id}`), 200).available_deposits.some((d) => d.id === deposit.id));
  assert.equal((await c.post(`/api/invoices/${final.id}/apply-deposits`, { deposit_ids: [deposit.id] })).status, 400);
});

test('a deposit keeps the tax mode of its quote, so that the quote can still be converted', opts, async () => {
  const quote = ok(await c.post('/api/quotes', { client_id: client.id, items }));
  const deposit = ok(await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 30 }));
  await scheme({ small_business: true });
  assert.equal((await c.put(`/api/invoices/${deposit.id}`, { items: deposit.items, tax_mode: 'small_business' })).status, 400);
  assert.deepEqual(sums(ok(await c.put(`/api/invoices/${deposit.id}`, { items: deposit.items, notes: 'Danke' }), 200)), ['standard', 300, 57, 357]);
  await c.post(`/api/invoices/${deposit.id}/status`, { status: 'sent' });
  const final = (await c.post(`/api/quotes/${quote.id}/convert`, {})).data.data;
  assert.deepEqual(sums(final), ['standard', 700, 133, 833]);
});

test('an older quote without a stored tax mode keeps its VAT after the switch', opts, async () => {
  const quote = ok(await c.post('/api/quotes', { client_id: client.id, items }));
  await db.run('UPDATE quotes SET tax_mode=NULL WHERE id=?', quote.id);
  const first = ok(await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 10 }));
  await scheme({ small_business: true });
  const second = ok(await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 20 }));
  assert.deepEqual([sums(first), sums(second)], [['standard', 100, 19, 119], ['standard', 200, 38, 238]]);
  assert.deepEqual(sums(ok(await c.put(`/api/quotes/${quote.id}`, { items, notes: 'neu' }), 200)), ['standard', 1000, 190, 1190]);
  for (const d of [first, second]) await c.post(`/api/invoices/${d.id}/status`, { status: 'sent' });
  assert.deepEqual(sums((await c.post(`/api/quotes/${quote.id}/convert`, {})).data.data), ['standard', 700, 133, 833]);
});

test('recurring invoices follow the scheme, the template keeps its rate; the dunning fee adds no VAT', opts, async () => {
  const recurring = require('../../src/recurring');
  const { addFee } = require('../../src/dunning');
  const run = async () => {
    const company = await db.get('SELECT * FROM companies ORDER BY id LIMIT 1');
    const { created } = await recurring.runDue(company);
    return ok(await c.get(`/api/invoices/${created[0].invoice_id}`), 200);
  };
  const template = { client_id: client.id, frequency: 'monthly', start_date: today, items };
  await scheme({ small_business: true });
  ok(await c.post('/api/recurring', template));
  const exempt = await run();
  assert.deepEqual(sums(exempt), ['small_business', 1000, 0, 1000]);
  await addFee(exempt.id, 5);
  assert.deepEqual(sums(ok(await c.get(`/api/invoices/${exempt.id}`), 200)), ['small_business', 1005, 0, 1005]);
  await db.run('UPDATE recurring_invoices SET next_run_date=?', today);
  await scheme({ small_business: false });
  assert.deepEqual(sums(await run()), ['standard', 1000, 190, 1190]);
});

test('CSV import: an empty rate means no VAT, VAT named in the file stays with a warning', opts, async () => {
  await scheme({ small_business: true });
  const csv = 'Rechnungsnummer;Kunde;Datum;Beschreibung;Menge;Einzelpreis;Steuersatz\nA1;Kunde AG;2026-03-01;Arbeit;1;100;\nA2;Kunde AG;2026-03-01;Arbeit;1;100;19';
  const res = ok(await c.post('/api/import/invoices', { csv }), 200);
  assert.deepEqual([res.created, res.warnings.length, res.warnings[0].row], [2, 1, 2]);
  const docs = [];
  for (const d of res.documents) docs.push(sums(ok(await c.get(`/api/invoices/${d.id}`), 200)));
  assert.deepEqual(docs, [['small_business', 100, 0, 100], ['standard', 100, 19, 119]]);
});

test('VAT report and DATEV: no input tax while the exemption applies', opts, async () => {
  for (const expense_date of ['2025-06-30', '2025-07-01']) ok(await c.post('/api/expenses', { vendor: 'Büro GmbH', category: 'office', amount: 119, tax_amount: 19, expense_date }));
  const inputTax = async () => ok(await c.get('/api/reports/tax-summary?from=2025-01-01&to=2025-12-31'), 200).expenseTax;
  assert.equal(await inputTax(), 38);
  await scheme({ small_business: true, small_business_until: '2025-06-30' });
  assert.equal(await inputTax(), 19);
  await scheme({ small_business_until: '' });
  assert.equal(await inputTax(), 0);
});
