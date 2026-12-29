'use strict';

/** Bank statements over HTTP: CAMT import, transactions already stored, suggestions and confirmed matches. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: enabled ? false : 'BELEGBAUM_TEST_DB=1 and a test database required' };
const camt = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'bank', 'camt053-v02.xml'), 'utf8');

let app;
let db;
let a;
let b;
let company;
let client;

const ok = (r, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.data));
  return r.data.data;
};
const invoice = async (number, over = {}) => ok(await a.post('/api/invoices', {
  client_id: client, number, status: 'sent', invoice_date: '2026-01-02', due_date: '2026-01-16',
  items: [{ description: 'Work', quantity: 1, unit_price: 100, tax_rate: 19 }], ...over,
}), 201);
const stored = async () => ok(await a.get('/api/banks'));
const importCsv = async (lines) => ok(await a.post('/api/banks/import', { csv: `Date;Amount;Name;Reference\n${lines}` }), 201);
const suggestions = async () => ok(await a.get('/api/banks/suggestions'));

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../../src/db');
  ({ company } = await seedUser({ email: 'bank-a@test.de' }));
  await seedUser({ email: 'bank-b@test.de' });
  a = app.client();
  b = app.client();
  await a.login('bank-a@test.de');
  await b.login('bank-b@test.de');
  client = ok(await a.post('/api/clients', { name: 'Müller & Söhne GmbH' }), 201).id;
});
test.after(async () => {
  if (enabled) await app.close();
});

test('CAMT: dry run stores nothing, the import once, the same file again nothing', opts, async () => {
  const dry = ok(await a.post('/api/banks/import?dry_run=1', { xml: camt }));
  assert.deepEqual([dry.created, dry.imported, dry.total_in, dry.total_out, dry.accounts], [5, 0, 419, 124.9, ['DE02120300000000202051']]);
  assert.equal(dry.warnings[0].message, 'Noch nicht gebucht, übersprungen');
  assert.equal((await stored()).length, 0);
  assert.equal(ok(await a.post('/api/banks/import', { xml: camt }), 201).imported, 5);
  const again = ok(await a.post('/api/banks/import', { xml: camt }), 201);
  assert.deepEqual([again.imported, again.duplicates.length, again.total_in], [0, 5, 0]);
  assert.equal((await stored()).length, 5);
  assert.equal((await stored())[0].account, 'DE02120300000000202051');
});

test('the same booking from a CSV file is known; picked by its index it is imported all the same', opts, async () => {
  const csv = 'Date;Amount;Name;Reference\n2026-01-05;119,00;Mueller;Credit Rechnung RE-2026-0001 vielen Dank\n2026-01-05;7,00;New;New';
  const res = ok(await a.post('/api/banks/import?dry_run=1', { csv }));
  assert.deepEqual([res.created, res.duplicates.map((d) => d.amount)], [1, [119]]);
  const all = ok(await a.post('/api/banks/import?dry_run=1', { csv, include_duplicates: [res.duplicates[0].index] }));
  assert.deepEqual([all.created, all.duplicates], [2, []]);
  assert.equal((await a.post('/api/banks/import?dry_run=1', { csv, include_duplicates: true })).status, 400);
  assert.equal(ok(await b.post('/api/banks/import?dry_run=1', { csv })).created, 2, 'other companies do not count');
});

test('a CAMT file above 2 MB is accepted, other requests of that size are not', opts, async () => {
  const xml = camt.replace('</Document>', `<!--${'x'.repeat(2.5 * 1024 * 1024)}--></Document>`);
  assert.equal((await a.post('/api/banks/import?dry_run=1', { xml })).status, 200);
  assert.equal((await a.post('/api/banks/import/columns', { csv: xml })).status, 413);
});

test('two imports of one file at the same time store it once', opts, async () => {
  const before = (await stored()).length;
  const csv = 'Date;Amount;Name;Reference\n2026-01-20;-5,00;Bank;Fee\n2026-01-20;-5,00;Bank;Fee';
  const runs = await Promise.all([1, 2, 3].map(() => a.post('/api/banks/import', { csv })));
  assert.equal(runs.reduce((n, r) => n + ok(r, 201).imported, 0), 2);
  assert.equal((await stored()).length, before + 2);
});

test('unreadable files: 400 with a message', opts, async () => {
  assert.equal((await a.post('/api/banks/import', { xml: '<Invoice/>' })).status, 400);
  assert.equal((await a.post('/api/banks/import', { xml: '<!DOCTYPE x><Document/>' })).status, 400);
  assert.equal((await a.post('/api/banks/import', { xml: '' })).status, 400);
});

test('suggestions name their reasons and book nothing until confirmed', opts, async () => {
  const inv = await invoice('RE-2026-0001');
  const [s] = (await suggestions()).filter((x) => x.amount === 119);
  assert.equal(s.sure, true);
  assert.deepEqual([s.suggestions[0].invoice_id, s.suggestions[0].reasons], [inv.id, ['number', 'amount', 'client']]);
  assert.equal(ok(await a.get(`/api/invoices/${inv.id}`)).balance, 119);
  assert.deepEqual(ok(await b.get('/api/banks/suggestions')), []);

  const foreign = ok(await b.post('/api/banks/match', { matches: [{ transaction_id: s.transaction_id, invoice_id: inv.id }] }));
  assert.deepEqual([foreign.matched_count, foreign.skipped[0].invoice], [0, null], 'another company cannot book it');

  const res = ok(await a.post('/api/banks/match', { matches: [{ transaction_id: s.transaction_id, invoice_id: inv.id }] }));
  assert.deepEqual([res.matched_count, res.skipped], [1, []]);
  assert.equal(ok(await a.get(`/api/invoices/${inv.id}`)).status, 'paid');
  const log = await db.get("SELECT message FROM activity_log WHERE company_id=? AND entity='payment' ORDER BY id DESC LIMIT 1", company.id);
  assert.match(log.message, /per Bankabgleich auf Rechnung RE-2026-0001/);
  const chain = await a.get('/api/audit/verify?deep=1');
  assert.equal(chain.data.ok ?? chain.data.data.ok, true, JSON.stringify(chain.data));
});

test('confirming several: one failure does not stop the others', opts, async () => {
  const [one, two] = [await invoice('RE-2026-0010'), await invoice('RE-2026-0011')];
  await importCsv('2026-02-01;119,00;X;RE-2026-0010\n2026-02-01;119,00;Y;RE-2026-0011\n2026-02-02;119,00;Z;RE-2026-0010');
  const id = async (name) => (await stored()).find((t) => t.counterparty === name).id;
  const res = ok(await a.post('/api/banks/match', { matches: [
    { transaction_id: await id('X'), invoice_id: one.id },
    { transaction_id: await id('Z'), invoice_id: one.id },
    { transaction_id: await id('Y'), invoice_id: two.id },
  ] }));
  assert.deepEqual([res.matched.map((m) => m.invoice), res.skipped.map((m) => m.error)], [['RE-2026-0010', 'RE-2026-0011'], ['Die Rechnung ist nicht offen.']]);
  const [z] = (await suggestions()).filter((s) => s.counterparty === 'Z');
  assert.equal(z, undefined, 'nothing left that fits');
});

test('deleting the payment opens the bank transaction again', opts, async () => {
  const inv = await invoice('RE-2026-0015');
  await importCsv('2026-02-10;119,00;D;RE-2026-0015');
  const find = async () => (await stored()).find((t) => t.counterparty === 'D');
  const { id } = await find();
  assert.equal((await a.post(`/api/banks/${id}/match`, { invoice_id: inv.id })).status, 200);
  assert.equal((await a.del(`/api/payments/${(await find()).matched_payment_id}`)).status, 200);
  assert.deepEqual([(await find()).status, (await find()).matched_payment_id], ['open', null]);
  assert.equal((await a.post(`/api/banks/${id}/match`, { invoice_id: inv.id })).status, 200);
});

test('two payments booked on one invoice at the same time never exceed it', opts, async () => {
  const inv = await invoice('RE-2026-0020');
  await importCsv('2026-03-01;119,00;P1;same\n2026-03-01;119,00;P2;same');
  const ids = (await stored()).filter((t) => /^P\d$/.test(t.counterparty)).map((t) => t.id);
  await Promise.all(ids.map((id) => a.post(`/api/banks/${id}/match`, { invoice_id: inv.id })));
  const after = ok(await a.get(`/api/invoices/${inv.id}`));
  assert.deepEqual([after.payments.length, after.balance], [1, 0]);
});

test('auto-match books only what is beyond doubt', opts, async () => {
  const [x, y] = [await invoice('RE-2026-0030'), await invoice('RE-2026-0031')];
  await importCsv('2026-04-01;119,00;Müller Söhne;Danke\n2026-04-02;119,00;;RE-2026-0031');
  const auto = ok(await a.post('/api/banks/auto-match'));
  assert.deepEqual(auto.matched.map((m) => m.invoice), ['RE-2026-0031'], 'the name alone fits two invoices');
  assert.deepEqual([ok(await a.get(`/api/invoices/${x.id}`)).status === 'paid', ok(await a.get(`/api/invoices/${y.id}`)).status], [false, 'paid']);
});

test('an invoice in another currency is not suggested', opts, async () => {
  await invoice('US-1', { currency: 'USD' });
  await importCsv('2026-05-01;119,00;;US-1');
  assert.ok(!(await suggestions()).some((s) => s.suggestions.some((i) => i.number === 'US-1')));
});

test('input of a confirmation is checked; without the right for invoices no suggestions', opts, async () => {
  for (const matches of [undefined, [], 'x', [{}], [{ transaction_id: '1', invoice_id: 1 }], Array(501).fill({ transaction_id: 1, invoice_id: 1 })]) {
    assert.equal((await a.post('/api/banks/match', { matches })).status, 400);
  }
  const { token } = ok(await a.post('/api/api-tokens', { password: 'geheim123', name: 'bank only', scopes: { payments: 'write' } }), 201);
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal((await app.client().get('/api/banks', { headers })).status, 200);
  assert.equal((await app.client().get('/api/banks/suggestions', { headers })).status, 403);
  assert.equal((await app.client().post('/api/banks/match', { matches: [{ transaction_id: 1, invoice_id: 1 }] }, { headers })).status, 403);
});
