'use strict';

/** E2E: cash book (src/cashBook.js): start, automatic entries, corrections, never below zero, period lock, rights, chain. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let db;
let companyId;
let client;
let today;
let day;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../../src/db');
  const { businessToday, addDays } = require('../../src/utils');
  today = businessToday();
  day = (n) => addDays(today, n);
  companyId = (await seedUser({ email: 'cash-a@test.de', companyName: 'Kasse A' })).company.id;
  await seedUser({ email: 'cash-b@test.de', companyName: 'Kasse B' });
  a = app.client();
  await a.login('cash-a@test.de');
  b = app.client();
  await b.login('cash-b@test.de');
  client = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const invoice = async (total, extra = {}) =>
  ok(await a.post('/api/invoices', { client_id: client, status: 'sent', items: [{ description: 'Leistung', quantity: 1, unit_price: total, tax_rate: 0 }], ...extra }), 201);
const pay = (inv, amount, date, method = 'cash') => a.post('/api/payments', { client_id: client, invoice_id: inv.id, amount, payment_date: date, method });
const rows = () => db.all('SELECT * FROM cash_entries WHERE company_id=? ORDER BY seq', companyId);
const balance = async () => (await db.get('SELECT COALESCE(SUM(amount),0) AS s FROM cash_entries WHERE company_id=?', companyId)).s;
const last = async (n = 1) => (await rows()).slice(-n).map((r) => [r.kind, r.amount]);

test('off by default; cash payments leave no trace before the start', opts, async () => {
  assert.equal((await a.get('/api/cash-book')).status, 409);
  assert.equal((await a.post('/api/cash-book/start', { amount: 1 })).status, 409);
  ok(await a.put('/api/settings/company', { cash_book: true }));
  assert.equal((await b.get('/api/cash-book')).status, 409, 'only for this company');
  assert.equal(ok(await a.get('/api/cash-book')).start, null);
  assert.equal((await a.post('/api/cash-book/entries', { kind: 'private_in', amount: 5 })).status, 409, 'not started');
  ok(await pay(await invoice(40), 40, day(-20)), 201);
  ok(await pay(await invoice(60), 60, day(-5)), 201);
  ok(await a.post('/api/expenses', { amount: 30, expense_date: day(-5), payment_date: day(-5), payment_method: 'cash', vendor: 'Kiosk' }), 201);
  assert.equal((await rows()).length, 0);
});

test('start takes over the cash payments from that day on, once', opts, async () => {
  for (const bad of [{}, { amount: -1 }, { amount: 1.234 }, { amount: 'x' }, { amount: 1, date: day(1) }, { amount: 1, date: '2026-02-30' }, { amount: 1, date: '0026-12-01' }]) {
    assert.equal((await a.post('/api/cash-book/start', bad)).status, 400, JSON.stringify(bad));
  }
  const r = ok(await a.post('/api/cash-book/start', { amount: 100, date: day(-10) }), 201);
  assert.deepEqual([r.start, r.taken_over, r.skipped], [day(-10), 2, []]);
  assert.deepEqual((await rows()).map((x) => [x.seq, x.kind, x.amount]), [[1, 'opening', 100], [2, 'payment', 60], [3, 'expense', -30]]);
  assert.equal((await a.post('/api/cash-book/start', { amount: 1 })).status, 409);
  assert.equal((await a.put('/api/settings/company', { cash_book: false })).status, 409);
  assert.equal((await a.put('/api/settings/company', { currency: 'USD' })).status, 409);
  assert.equal((await a.put('/api/settings/company', { currency: '' })).status, 409);
  ok(await a.put('/api/settings/company', { cash_book: true, currency: 'EUR' }));
});

test('a cash payment is booked, changed and deleted by counter-entries; other methods leave no entry', opts, async () => {
  const start = await balance();
  const inv = await invoice(100);
  const id = ok(await pay(inv, 50, day(-1)), 201).payment_id;
  assert.deepEqual(await last(), [['payment', 50]]);
  const n = (await rows()).length;
  ok(await a.put(`/api/payments/${id}`, { notes: 'nur Notiz' }));
  assert.equal((await rows()).length, n, 'nothing about the money has changed');
  ok(await a.put(`/api/payments/${id}`, { amount: 70 }));
  assert.deepEqual(await last(2), [['payment', 70], ['payment', -50]], 'new entry before the counter-entry');
  ok(await a.put(`/api/payments/${id}`, { method: 'bank_transfer' }));
  assert.deepEqual(await last(), [['payment', -70]]);
  assert.equal(await balance(), start);
  ok(await a.put(`/api/payments/${id}`, { method: 'cash' }));
  assert.equal((await a.del(`/api/payments/${id}`)).status, 200);
  assert.deepEqual(await last(2), [['payment', 70], ['payment', -70]]);
  assert.equal(await balance(), start);
  ok(await pay(inv, 10, today, 'bank_transfer'), 201);
  assert.equal(await balance(), start);
});

test('without an invoice, marked as paid and by CSV import: every way to record a cash payment counts', opts, async () => {
  const start = await balance();
  await invoice(20);
  const spread = ok(await a.post('/api/payments', { client_id: client, amount: 20, payment_date: today, method: 'cash' }), 201);
  assert.ok(spread.applied.length >= 1);
  assert.equal(await balance(), start + 20);
  const marked = await invoice(15);
  ok(await a.post('/api/invoices/bulk', { ids: [marked.id], action: 'mark_paid', method: 'cash', payment_date: today }));
  assert.equal(await balance(), start + 35);
  const imported = await invoice(5);
  const csv = `Rechnungsnummer;Betrag;Datum;Zahlungsart\n${imported.number};5,00;${today};bar`;
  const res = await a.post('/api/import/payments', { csv });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(await balance(), start + 40);
});

test('expenses: only paid in cash, with the day of payment; unknown methods and other currencies are refused', opts, async () => {
  const start = await balance();
  const e = ok(await a.post('/api/expenses', { amount: 12, expense_date: day(-3), payment_date: null, payment_method: 'cash', vendor: 'Post' }), 201);
  assert.equal(await balance(), start, 'not paid yet');
  ok(await a.put(`/api/expenses/${e.id}`, { payment_date: day(-1) }));
  const entry = (await rows()).at(-1);
  assert.deepEqual([entry.kind, entry.amount, entry.entry_date, entry.note, entry.expense_id], ['expense', -12, day(-1), 'Post', e.id]);
  assert.equal((await a.del(`/api/expenses/${e.id}`)).status, 200);
  assert.equal(await balance(), start);
  assert.equal((await a.post('/api/expenses', { amount: 1, payment_method: 'gold' })).status, 400);
  assert.equal((await a.post('/api/expenses', { amount: 1, payment_method: 'cash', currency: 'USD' })).status, 400);
  assert.equal((await a.post('/api/expenses', { amount: 1, payment_method: 'cash', expense_date: day(1) })).status, 400, 'future');
  assert.equal(await balance(), start);
});

test('the balance never falls below zero, also not on a day in the past', opts, async () => {
  const n = (await rows()).length;
  const expenses = (await db.get('SELECT COUNT(*) AS n FROM expenses WHERE company_id=?', companyId)).n;
  assert.equal((await a.post('/api/cash-book/entries', { kind: 'bank_out', amount: 100000 })).status, 409);
  const res = await a.post('/api/expenses', { amount: 100000, payment_method: 'cash' });
  assert.equal(res.status, 409);
  assert.match(res.data.error, /Zu wenig Bargeld/);
  // Enough today, but not on the first day
  const now = await balance();
  assert.ok(now > 110);
  assert.equal((await a.post('/api/cash-book/entries', { kind: 'private_out', amount: 110, date: day(-9) })).status, 409);
  assert.equal((await rows()).length, n, 'nothing half written');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM expenses WHERE company_id=?', companyId)).n, expenses);
});

test('entries by hand, corrections and cash count', opts, async () => {
  const start = await balance();
  for (const bad of [{ kind: 'sale', amount: 5 }, { kind: 'toString', amount: 5 }, { kind: 'private_in', amount: 0 }, { kind: 'private_in', amount: -5 }, { kind: 'private_in', amount: 5, date: day(-11) }]) {
    assert.equal((await a.post('/api/cash-book/entries', bad)).status, 400, JSON.stringify(bad));
  }
  const e = ok(await a.post('/api/cash-book/entries', { kind: 'bank_in', amount: 200, note: 'Automat' }), 201);
  const correct = (id, body, c = a) => c.post(`/api/cash-book/entries/${id}/correct`, body);
  assert.equal((await correct(e.id, { amount: 20 })).status, 400, 'reason missing');
  assert.equal((await correct(e.id, { amount: 200, reason: 'x' })).status, 400, 'unchanged');
  ok(await b.put('/api/settings/company', { cash_book: true }));
  ok(await b.post('/api/cash-book/start', { amount: 0 }), 201);
  assert.equal((await correct(e.id, { amount: 20, reason: 'x' }, b)).status, 404, 'other tenant');
  assert.equal(ok(await correct(e.id, { amount: 20, reason: 'Tippfehler' }), 201).length, 2);
  assert.equal(await balance(), start + 20);
  assert.equal((await correct(e.id, { amount: 1, reason: 'x' })).status, 409, 'only once');
  const [opening, payment] = await rows();
  assert.equal((await correct(payment.id, { amount: 1, reason: 'x' })).status, 409, 'follows its payment');
  assert.equal((await correct(opening.id, { reason: 'x' })).status, 400, 'the opening balance needs an amount');
  ok(await correct(opening.id, { amount: 110, reason: 'Verzählt' }), 201);
  const should = await balance();
  assert.equal(should, start + 30);
  assert.equal((await a.post('/api/cash-book/count', { counted: 1, expected: should + 1 })).status, 409, 'balance changed meanwhile');
  const count = ok(await a.post('/api/cash-book/count', { counted: should - 1.5, expected: should }), 201);
  assert.deepEqual([count.kind, count.amount, count.counted], ['count', -1.5, should - 1.5]);
  assert.equal(ok(await a.post('/api/cash-book/count', { counted: should - 1.5 }), 201).amount, 0);
});

test('report and CSV: running balance, carried forward, counter-entries named', opts, async () => {
  const d = ok(await a.get(`/api/cash-book?period=${day(-10).slice(0, 4)}`));
  assert.equal(d.closing, d.entries.at(-1).balance);
  assert.equal(Math.round((d.opening + d.received - d.paid_out) * 100), Math.round(d.closing * 100));
  assert.ok(d.entries.some((e) => e.reverses_seq === 1) && d.entries.find((e) => e.seq === 1)?.reversed_by_seq);
  for (const bad of ['2026-13', 'x', '1999']) assert.equal((await a.get(`/api/cash-book?period=${bad}`)).status, 400);
  const csv = await a.get(`/api/cash-book?period=${today.slice(0, 7)}&format=csv`);
  assert.match(String(csv.data), /Nr\.;Datum;Art;Beleg/);
});

test('period lock: no entry and no counter-entry before it, a correction carries today’s date', opts, async () => {
  const e = ok(await a.post('/api/cash-book/entries', { kind: 'private_in', amount: 9, date: day(-2) }), 201);
  await db.run('UPDATE companies SET lock_date=? WHERE id=?', day(-2), companyId);
  assert.equal((await a.post('/api/cash-book/entries', { kind: 'private_in', amount: 9, date: day(-2) })).status, 423);
  const [reversal] = ok(await a.post(`/api/cash-book/entries/${e.id}/correct`, { reason: 'Doppelt' }), 201);
  assert.deepEqual([reversal.amount, reversal.entry_date], [-9, today]);
});

test('entries are write-protected, numbered without gaps and each one is in the hash chain', opts, async () => {
  await assert.rejects(db.run('UPDATE cash_entries SET amount=1 WHERE company_id=?', companyId));
  await assert.rejects(db.run('DELETE FROM cash_entries WHERE company_id=?', companyId));
  const all = await rows();
  assert.deepEqual(all.map((r) => r.seq), all.map((_, i) => i + 1));
  const links = await db.all("SELECT entity_id, message FROM audit_chain WHERE company_id=? AND entity='cash_entry' ORDER BY seq", companyId);
  assert.deepEqual(links.map((l) => l.entity_id), all.map((r) => r.id));
  assert.match(links[0].message, /^Kassenbuch Nr\. 1 vom \d{4}-\d\d-\d\d: Anfangsbestand, 100\.00 EUR$/);
  assert.equal(ok(await a.get('/api/audit/verify?deep=1')).ok, true);
});

test('payments at the same time get different numbers and never overdraw the box', opts, async () => {
  const before = await balance();
  const results = await Promise.all(Array.from({ length: 6 }, () => a.post('/api/cash-book/entries', { kind: 'private_out', amount: Math.floor(before / 3) })));
  assert.equal(results.filter((r) => r.status === 201).length, 3);
  assert.equal(results.filter((r) => r.status === 409).length, 3);
  assert.ok((await balance()) >= 0);
});

test('rights: reading needs payments and expenses, writing payments, starting the administration', opts, async () => {
  const user = async (role, permissions) => {
    const email = `cash-${Math.random().toString(36).slice(2)}@test.de`;
    await seedUser({ email, companyId, role });
    if (permissions) await db.run('UPDATE company_users SET permissions=? WHERE company_id=? AND role=? AND user_id=(SELECT MAX(id) FROM users)', JSON.stringify(permissions), companyId, role);
    const c = app.client();
    await c.login(email);
    return c;
  };
  const viewer = await user('viewer');
  const entry = { kind: 'private_in', amount: 1 };
  assert.equal((await viewer.get('/api/cash-book')).status, 200);
  assert.equal((await viewer.post('/api/cash-book/entries', entry)).status, 403);
  const noExpenses = await user('member', { expenses: 'none' });
  assert.equal((await noExpenses.get('/api/cash-book')).status, 403);
  const member = await user('member');
  assert.equal((await member.post('/api/cash-book/entries', entry)).status, 201);
  assert.equal((await member.post('/api/cash-book/start', { amount: 1 })).status, 403);
});

test('removing the sample data also takes a sample expense paid in cash out of the balance', opts, async () => {
  const { company } = await seedUser({ email: 'cash-c@test.de', companyName: 'Kasse C' });
  const c = app.client();
  await c.login('cash-c@test.de');
  ok(await c.put('/api/settings/company', { cash_book: true }));
  ok(await c.post('/api/cash-book/start', { amount: 5000 }), 201);
  const loaded = await c.post('/api/onboard/demo-data', {});
  assert.ok(loaded.status < 300, JSON.stringify(loaded.data));
  const [expense] = ok(await c.get('/api/expenses'));
  ok(await c.put(`/api/expenses/${expense.id}`, { payment_method: 'cash', payment_date: today }));
  const inBox = async () => ok(await c.get('/api/cash-book')).current_balance;
  assert.equal(await inBox(), 5000 - expense.amount);
  assert.equal((await c.del('/api/onboard/demo-data')).status, 200);
  assert.equal(await inBox(), 5000);
  assert.equal(await db.get('SELECT COUNT(*)::int AS n FROM expenses WHERE company_id=?', company.id).then((r) => r.n), 0);
});

test('another currency: what the start left out stays editable, what is booked keeps its currency', opts, async () => {
  await seedUser({ email: 'cash-d@test.de', companyName: 'Kasse D' });
  const c = app.client();
  await c.login('cash-d@test.de');
  const own = ok(await c.post('/api/clients', { name: 'Kunde' }), 201).id;
  const create = async (currency) => ok(await c.post('/api/invoices', { client_id: own, status: 'sent', currency, items: [{ description: 'Leistung', quantity: 1, unit_price: 50, tax_rate: 0 }] }), 201);
  const cash = async (inv) => ok(await c.post('/api/payments', { client_id: own, invoice_id: inv.id, amount: 50, payment_date: today, method: 'cash' }), 201).payment_id;
  const inBox = async () => ok(await c.get('/api/cash-book')).current_balance;
  const usd = await create('USD');
  const left = await cash(usd);
  const abroad = ok(await c.post('/api/expenses', { amount: 7, expense_date: today, payment_method: 'cash', currency: 'USD' }), 201);
  ok(await c.put('/api/settings/company', { cash_book: true }));
  const start = ok(await c.post('/api/cash-book/start', { amount: 100 }), 201);
  assert.deepEqual([start.taken_over, start.skipped.map((s) => s.reason)], [0, ['currency', 'currency']]);
  ok(await c.put(`/api/payments/${left}`, { notes: 'Notiz' }));
  ok(await c.put(`/api/expenses/${abroad.id}`, { notes: 'Notiz' }));
  assert.equal((await c.put(`/api/expenses/${abroad.id}`, { amount: 8 })).status, 400, 'the money itself has changed');
  assert.equal(await inBox(), 100);

  // Booked in EUR: neither the expense nor the invoice may turn into another currency
  const e = ok(await c.post('/api/expenses', { amount: 10, expense_date: today, payment_method: 'cash' }), 201);
  assert.equal((await c.put(`/api/expenses/${e.id}`, { currency: 'USD' })).status, 400);
  const eur = await create('EUR');
  await cash(eur);
  const change = (inv, currency) => c.put(`/api/invoices/${inv.id}`, { client_id: own, currency, items: [{ description: 'Leistung', quantity: 1, unit_price: 50, tax_rate: 0 }] });
  assert.equal((await change(eur, 'USD')).status, 400);
  assert.equal(await inBox(), 140);
  // The other way round the payment now belongs into the cash book
  assert.equal((await change(usd, 'EUR')).status, 200);
  assert.equal(await inBox(), 190);
});

/** Company with an invoice of `total`, paid by bank transfer, and its credit note. */
async function withCredit(name, total = 500) {
  const { company } = await seedUser({ email: `${name}@test.de`, companyName: name });
  const c = app.client();
  await c.login(`${name}@test.de`);
  ok(await c.put('/api/settings/company', { cash_book: true }));
  const own = ok(await c.post('/api/clients', { name: 'Kunde' }), 201).id;
  const inv = ok(await c.post('/api/invoices', { client_id: own, status: 'sent', items: [{ description: 'Leistung', quantity: 1, unit_price: total, tax_rate: 0 }] }), 201);
  const pay = (invoiceId, amount, date, method = 'cash') => c.post('/api/payments', { client_id: own, invoice_id: invoiceId, amount, payment_date: date, method });
  ok(await pay(inv.id, total, day(-5), 'bank_transfer'), 201);
  const credit = ok(await c.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  if (credit.status === 'draft') ok(await c.post(`/api/invoices/${credit.id}/status`, { status: 'sent' }));
  const start = (amount) => c.post('/api/cash-book/start', { amount, date: day(-10) });
  const book = async () => ok(await c.get(`/api/cash-book?period=${today.slice(0, 4)}`));
  const entries = async () => (await db.all('SELECT * FROM cash_entries WHERE company_id=? ORDER BY seq', company.id)).map((e) => [e.kind, e.amount, e.entry_date]);
  /** What version 0.12.0 wrote for the refund `paymentId`. */
  const asBefore = async (paymentId, amount, date) => {
    const { n } = await db.get('SELECT MAX(seq) AS n FROM cash_entries WHERE company_id=?', company.id);
    return (await db.get(
      `INSERT INTO cash_entries (company_id, seq, entry_date, recorded_on, kind, amount, reference, note, payment_id)
       VALUES (?,?,?,?,'payment',?,?,'Kunde',?) RETURNING id`,
      company.id, n + 1, date, date, amount, credit.number, paymentId
    )).id;
  };
  /** Cash book started with 600, which holds a refund of 500 as money received. */
  const wrong = async (opening = 600) => {
    ok(await start(opening), 201);
    const id = ok(await pay(credit.id, 500, day(-3), 'bank_transfer'), 201).payment_id;
    await db.run("UPDATE payments SET method='cash' WHERE id=?", id);
    return { id, entry: await asBefore(id, 500, day(-3)) };
  };
  return { c, company, credit, pay, start, book, entries, asBefore, wrong };
}

test('refund on a credit note: money out of the box when recorded, changed, deleted and taken over', opts, async () => {
  const x = await withCredit('cash-refund');
  ok(await x.start(400), 201);
  const short = await x.pay(x.credit.id, 500, day(-3));
  assert.equal(short.status, 409);
  assert.match(short.data.error, /Zu wenig Bargeld/);
  const id = ok(await x.pay(x.credit.id, 300, day(-3)), 201).payment_id;
  assert.deepEqual((await x.entries()).at(-1), ['refund', -300, day(-3)]);
  const d = await x.book();
  assert.deepEqual([d.current_balance, d.misbooked], [100, []]);
  const csv = String((await x.c.get(`/api/cash-book?period=${day(-3).slice(0, 7)}&format=csv`)).data);
  assert.match(csv, new RegExp(`;Rückzahlung;${x.credit.number};Kunde;;"?300`));
  ok(await x.c.put(`/api/payments/${id}`, { amount: 200 }));
  assert.deepEqual((await x.entries()).slice(-2), [['refund', 300, day(-3)], ['refund', -200, day(-3)]]);
  assert.equal((await x.c.put(`/api/payments/${id}`, { amount: 450 })).status, 409, 'more than the box holds');
  assert.equal((await x.book()).current_balance, 200);
  assert.equal((await x.c.del(`/api/payments/${id}`)).status, 200);
  assert.equal((await x.book()).current_balance, 400);

  const y = await withCredit('cash-refund-start');
  ok(await y.pay(y.credit.id, 500, day(-3)), 201);
  assert.equal((await y.start(499)).status, 409, 'the opening balance cannot be right');
  assert.equal(ok(await y.start(1000), 201).taken_over, 1);
  assert.deepEqual((await y.entries()).at(-1), ['refund', -500, day(-3)]);
  assert.equal((await y.book()).current_balance, 500);
});

test('refund booked as money received by 0.12.0: listed and corrected by counter-entries on its day', opts, async () => {
  const x = await withCredit('cash-old');
  const { id, entry } = await x.wrong();
  let d = await x.book();
  assert.deepEqual([d.current_balance, d.misbooked.map((e) => [e.id, e.amount])], [1100, [[entry, 500]]]);
  assert.equal((await x.c.post(`/api/cash-book/entries/${entry}/correct`, {})).status, 400, 'reason missing');
  assert.equal((await b.post(`/api/cash-book/entries/${entry}/correct`, { reason: 'x' })).status, 404, 'other tenant');
  ok(await x.c.post(`/api/cash-book/entries/${entry}/correct`, { reason: 'Falsch gebucht' }), 201);
  assert.deepEqual((await x.entries()).slice(-2), [['payment', -500, day(-3)], ['refund', -500, day(-3)]]);
  d = await x.book();
  assert.deepEqual([d.current_balance, d.misbooked], [100, []]);
  assert.equal((await x.c.post(`/api/cash-book/entries/${entry}/correct`, { reason: 'x' })).status, 409, 'only once');
  const n = d.entries.length;
  ok(await x.c.put(`/api/payments/${id}`, { notes: 'Notiz' }));
  assert.equal((await x.book()).entries.length, n);
  assert.equal(ok(await x.c.get('/api/audit/verify?deep=1')).ok, true);
});

test('wrong refund: changing the payment corrects it, deleting it leaves nothing behind', opts, async () => {
  const x = await withCredit('cash-old-change');
  const { id } = await x.wrong();
  ok(await x.c.put(`/api/payments/${id}`, { amount: 400 }));
  assert.deepEqual([(await x.book()).current_balance, (await x.book()).misbooked], [200, []]);
  assert.equal((await x.c.del(`/api/payments/${id}`)).status, 200);
  assert.equal((await x.book()).current_balance, 600);

  const y = await withCredit('cash-old-delete');
  const old = await y.wrong();
  assert.equal((await y.c.del(`/api/payments/${old.id}`)).status, 200);
  assert.deepEqual([(await y.book()).current_balance, (await y.book()).misbooked], [600, []]);
});

test('wrong refund: only the result has to be covered, and a note can always be changed', opts, async () => {
  const x = await withCredit('cash-old-short');
  const { id, entry } = await x.wrong(300);
  const n = (await x.entries()).length;
  ok(await x.c.put(`/api/payments/${id}`, { notes: 'Notiz' }));
  assert.equal((await x.entries()).length, n);
  assert.equal((await x.c.post(`/api/cash-book/entries/${entry}/correct`, { reason: 'x' })).status, 409, 'not enough cash');
  ok(await x.c.put(`/api/payments/${id}`, { amount: 100 }));
  assert.deepEqual([(await x.book()).current_balance, (await x.book()).misbooked], [200, []]);
});

test('wrong refund changed or deleted after a cash count: the difference of the count is taken back', opts, async () => {
  const x = await withCredit('cash-old-count-delete');
  const { id } = await x.wrong();
  ok(await x.c.post('/api/cash-book/count', { counted: 100 }), 201);
  assert.equal((await x.c.del(`/api/payments/${id}`)).status, 200);
  assert.equal((await x.book()).current_balance, 600);

  const y = await withCredit('cash-old-count-date');
  const old = await y.wrong();
  ok(await y.c.post('/api/cash-book/count', { counted: 100 }), 201);
  ok(await y.c.put(`/api/payments/${old.id}`, { payment_date: day(-2) }));
  assert.equal((await y.book()).current_balance, 100);
  const n = (await y.entries()).length;
  ok(await y.c.put(`/api/payments/${old.id}`, { payment_date: day(-3) }));
  assert.equal((await y.entries()).length, n);

  // 0.12.0: +500, counted 1100, then changed to 400 by a counter-entry and +400
  const z = await withCredit('cash-old-changed');
  const first = await z.wrong(1600);
  ok(await z.c.post('/api/cash-book/count', { counted: 1100 }), 201);
  await db.run('UPDATE payments SET amount=400 WHERE id=?', first.id);
  const second = await z.asBefore(first.id, 400, day(-3));
  const { n: seq } = await db.get('SELECT MAX(seq) AS n FROM cash_entries WHERE company_id=?', z.company.id);
  await db.run(
    `INSERT INTO cash_entries (company_id, seq, entry_date, recorded_on, kind, amount, payment_id, reverses_id) VALUES (?,?,?,?,'payment',-500,?,?)`,
    z.company.id, seq + 1, day(-3), today, first.id, first.entry
  );
  assert.equal((await z.book()).current_balance, 1000);
  ok(await z.c.post(`/api/cash-book/entries/${second}/correct`, { reason: 'x' }), 201);
  assert.equal((await z.book()).current_balance, 1200);
});

test('wrong refund before a cash count or in a locked period: corrected today, the counted balance stays', opts, async () => {
  const x = await withCredit('cash-old-count');
  const { id, entry } = await x.wrong();
  assert.equal(ok(await x.c.post('/api/cash-book/count', { counted: 100 }), 201).amount, -1000);
  ok(await x.c.post(`/api/cash-book/entries/${entry}/correct`, { reason: 'Falsch gebucht' }), 201);
  assert.deepEqual((await x.entries()).slice(-3), [['count', 1000, today], ['payment', -500, today], ['refund', -500, today]]);
  assert.equal((await x.book()).current_balance, 100);
  const n = (await x.entries()).length;
  ok(await x.c.put(`/api/payments/${id}`, { notes: 'Notiz' }));
  assert.equal((await x.entries()).length, n, 'the refund stays on the day of its correction');
  ok(await x.c.put(`/api/payments/${id}`, { amount: 450 }));
  assert.deepEqual((await x.entries()).slice(-2), [['refund', 500, today], ['refund', -450, today]]);

  const y = await withCredit('cash-old-locked');
  const old = await y.wrong();
  await db.run('UPDATE companies SET lock_date=? WHERE id=?', day(-3), y.company.id);
  assert.equal((await y.c.put(`/api/payments/${old.id}`, { notes: 'x' })).status, 423);
  ok(await y.c.post(`/api/cash-book/entries/${old.entry}/correct`, { reason: 'Falsch gebucht' }), 201);
  assert.deepEqual((await y.entries()).slice(-2), [['payment', -500, today], ['refund', -500, today]]);
  assert.equal((await y.book()).current_balance, 100);
});

test('deleting many expenses at once does not run out of connections', opts, async () => {
  ok(await a.post('/api/cash-book/entries', { kind: 'private_in', amount: 20 }), 201);
  const start = await balance();
  const ids = [];
  for (let i = 0; i < 15; i++) ids.push(ok(await a.post('/api/expenses', { amount: 1, expense_date: today, payment_method: 'cash' }), 201).id);
  const results = await Promise.all(ids.map((id) => a.del(`/api/expenses/${id}`)));
  assert.deepEqual(results.map((r) => r.status), ids.map(() => 200));
  assert.equal(await balance(), start);
});
