'use strict';

/**
 * E2E: reminders, dunning letters and the customer portal ask only for money the client owes. Credit notes and pro forma
 * invoices are never due, and the open amount of an issued credit note is deducted from its invoice.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

require('../helpers/testDb'); // sets PGDATABASE to the test database before src/mailer loads src/db.js
const mailer = require('../../src/mailer');

/** Mails of the current test; watched before the routes take over `sendMail`. */
const sent = [];
const originalSendMail = mailer.sendMail;
mailer.sendMail = async (company, msg) => {
  sent.push({ invoice: msg.entityId, text: msg.text });
  return originalSendMail(company, msg);
};

const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let portal;
let db;
let clientId;
let companyId;
let today;
let addDays;

const ok = (res, status) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const invoice = async (net, due, extra = {}) =>
  ok(await a.post('/api/invoices', { client_id: clientId, status: 'sent', due_date: addDays(today, due), items: [{ description: 'X', quantity: 1, unit_price: net, tax_rate: 0 }], ...extra }), 201);
/**
 * Credit note over the whole invoice, or over `net` only.
 * @param {{ id: number }} inv
 * @param {{ net?: number, status?: string }} [opt]
 */
const credit = async (inv, { net, status = 'sent' } = {}) => {
  const doc = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  if (net) ok(await a.put(`/api/invoices/${doc.id}`, { items: [{ description: 'X', quantity: 1, unit_price: net, tax_rate: 0 }] }), 200);
  if (status !== 'draft') ok(await a.post(`/api/invoices/${doc.id}/status`, { status }), 200);
  return doc;
};
const round2 = (n) => Math.round(n * 100) / 100;
/** Due entries as { invoice id: open amount }. */
const due = async (path) => Object.fromEntries(ok(await a.get(`/api/dunning/${path}`), 200).map((x) => [x.invoice.id, x.invoice.balance]));

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  ({ businessToday: today, addDays } = require('../../src/utils'));
  today = today();
  db = require('../../src/db');
  await require('../helpers/testDb').reset();
  const seeded = await seedUser({ email: 'reminder-a@test.de', companyName: 'Reminder A' });
  companyId = seeded.company.id;
  a = app.client();
  await a.login('reminder-a@test.de');
  const login = { email: 'kunde@reminder.test', password: 'Portal-Kunde-4711' };
  clientId = ok(await a.post('/api/clients', { name: 'Kunde', email: login.email }), 201).id;
  assert.equal((await a.post(`/api/clients/${clientId}/portal`, { enabled: true, password: login.password })).status, 200);
  portal = app.client();
  assert.equal((await portal.post('/api/portal/login', login)).status, 200);
  await db.run("UPDATE companies SET reminder_before_enabled=true, reminder_before_days=5, dunning_interest_rate=9, bank_details='DE00 TEST' WHERE id=?", companyId);
});

test.beforeEach(async () => {
  if (!enabled) return;
  await db.run('DELETE FROM invoice_reminders WHERE company_id=?', companyId);
  sent.length = 0;
  await db.run("UPDATE invoices SET status='cancelled' WHERE company_id=?", companyId);
});

test.after(async () => {
  mailer.sendMail = originalSendMail;
  if (app) await app.close();
});

test('reminder before the due date: not for credit notes, pro forma or credited invoices', opts, async () => {
  const open = await invoice(100, 2);
  const credited = await invoice(200, 2);
  const note = await credit(credited);
  await db.run('UPDATE invoices SET due_date=? WHERE id=?', addDays(today, 2), note.id);
  await invoice(300, 2, { invoice_type: 'proforma' });
  const partly = await invoice(400, 2);
  await credit(partly, { net: 150 });

  assert.deepEqual(await due('preview-reminders'), { [open.id]: 100, [partly.id]: 250 });
  assert.equal(ok(await a.post('/api/dunning/run-reminders', {}), 200).count, 2);
  assert.deepEqual(sent.map((m) => m.invoice).sort((x, y) => x - y), [open.id, partly.id]);
  assert.match(sent.find((m) => m.invoice === partly.id).text, /250,00/, 'the mail names the rest');
});

test('dunning run: a credited invoice is left out, a partly credited one is dunned for the rest', opts, async () => {
  const open = await invoice(100, -20);
  const credited = await invoice(200, -20);
  await credit(credited);
  const partly = await invoice(1000, -20);
  await credit(partly, { net: 400 });
  const drafted = await invoice(300, -20);
  await credit(drafted, { status: 'draft' });

  assert.deepEqual(await due('preview'), { [open.id]: 100, [partly.id]: 600, [drafted.id]: 300 });
  const res = await a.post(`/api/dunning/invoice/${credited.id}`, {});
  assert.equal(res.status, 400, 'nor by hand');

  const run = ok(await a.post('/api/dunning/run', {}), 200);
  assert.equal(run.count, 3);
  const { computeInterest } = require('../../src/dunning');
  assert.equal(run.items.find((x) => x.invoice_id === partly.id).interest, computeInterest(600, 9, 20), 'interest on the rest only');
  assert.equal(sent.some((m) => m.invoice === credited.id), false);
  assert.match(sent.find((m) => m.invoice === partly.id).text, /600,00/);
  const stored = await db.get('SELECT total, balance FROM invoices WHERE id=?', partly.id);
  assert.deepEqual([stored.total, stored.balance].map(Number), [1000, 1000], 'the stored invoice stays as it is');
});

test('a single dunning letter names the rest too', opts, async () => {
  const partly = await invoice(1000, -20);
  await credit(partly, { net: 400 });
  ok(await a.post(`/api/dunning/invoice/${partly.id}`, {}), 200);
  assert.match(sent[0].text, /600,00/);
});

test('a credit note that was paid out or cancelled does not settle its invoice', opts, async () => {
  const refunded = await invoice(100, -20);
  const note = await credit(refunded);
  assert.equal((await a.post('/api/payments', { client_id: clientId, invoice_id: note.id, amount: 100 })).status, 201);
  const cancelled = await invoice(200, -20);
  await credit(cancelled, { status: 'cancelled' });
  assert.deepEqual(await due('preview'), { [refunded.id]: 100, [cancelled.id]: 200 });
});

test('a dunning fee added after a full credit note is not demanded', opts, async () => {
  const { addFee } = require('../../src/dunning');
  const credited = await invoice(1000, -40);
  await credit(credited);
  await addFee(credited.id, 5);
  const partly = await invoice(1000, -40);
  await credit(partly, { net: 400 });
  await addFee(partly.id, 5);
  assert.deepEqual(await due('preview'), { [partly.id]: 605 });
});

test('default interest is charged on the open principal only, in preview and mail alike', opts, async () => {
  const { addFee } = require('../../src/dunning');
  await db.run('UPDATE companies SET dunning_interest_rate=11.02 WHERE id=?', companyId);
  try {
    const pay = async (inv, amount) => ok(await a.post('/api/payments', { client_id: clientId, invoice_id: inv.id, amount }), 201);
    const dunned = async () => {
      const inv = await invoice(1000, -30);
      await addFee(inv.id, 5);
      return inv;
    };
    // 11.02 % for 30 days. On 1,005.00 it would be 9.10
    const plain = await dunned();
    // Paid before the fee: 1,000 - 400 = 600
    const before = await invoice(1000, -30);
    await pay(before, 400);
    await addFee(before.id, 5);
    // Paid after the fee: 200 count towards the invoice, 800 are left. On 805.00 it would be 7.29
    const after = await dunned();
    await pay(after, 200);
    // The whole invoice is paid, only the fee is open
    const feeOnly = await dunned();
    await pay(feeOnly, 1000);
    // Part of the fee is paid too
    const partOfFee = await dunned();
    await pay(partOfFee, 1002);
    // Two fees
    const twice = await dunned();
    await addFee(twice.id, 10);
    // 400 credited, the fee stays
    const credited = await dunned();
    await credit(credited, { net: 400 });
    // 400 and the fee credited
    const feeCredited = await dunned();
    const note = ok(await a.post(`/api/invoices/${feeCredited.id}/credit`, {}), 201);
    assert.equal(note.total, 1005);
    ok(await a.put(`/api/invoices/${note.id}`, { items: note.items.map((it) => (it.discount_exempt ? it : { ...it, unit_price: 400 })) }), 200);
    ok(await a.post(`/api/invoices/${note.id}/status`, { status: 'sent' }), 200);

    const expected = {
      [plain.id]: [1005, 9.06], [before.id]: [605, 5.43], [after.id]: [805, 7.25], [feeOnly.id]: [5, 0], [partOfFee.id]: [3, 0],
      [twice.id]: [1015, 9.06], [credited.id]: [605, 5.43], [feeCredited.id]: [600, 5.43],
    };
    const preview = ok(await a.get('/api/dunning/preview'), 200);
    assert.deepEqual(Object.fromEntries(preview.map((x) => [x.invoice.id, [x.invoice.balance, x.interest]])), expected);

    const run = ok(await a.post('/api/dunning/run', {}), 200);
    // Without a mail server the run stops after a few failures
    for (const r of run.items) assert.equal(r.interest, expected[r.invoice_id][1]);
    const rest = preview.filter((x) => !run.items.some((r) => r.invoice_id === x.invoice.id));
    for (const x of rest) ok(await a.post(`/api/dunning/invoice/${x.invoice.id}`, {}), 200);
    for (const [id, [, interest]] of Object.entries(expected)) {
      const { text } = sent.find((m) => String(m.invoice) === id);
      const named = /Verzugszinsen von ([\d,]+) EUR/.exec(text);
      assert.equal(named ? Number(named[1].replace(',', '.')) : 0, interest, text);
    }
  } finally {
    await db.run('UPDATE companies SET dunning_interest_rate=9 WHERE id=?', companyId);
  }
});

test('foreign currency: deducted in the currency of the invoice, also with the rate of older credit notes', opts, async () => {
  const usd = await invoice(100, -20, { currency: 'USD', exchange_rate: 0.5 });
  const note = await credit(usd, { net: 40 });
  await db.run('UPDATE invoices SET exchange_rate=1 WHERE id=?', note.id);
  assert.deepEqual(await due('preview'), { [usd.id]: 60 });
  // Credit note in the company currency: 10 EUR are 20 USD
  await db.run("UPDATE invoices SET currency='EUR', total=10, balance=10 WHERE id=?", note.id);
  assert.deepEqual(await due('preview'), { [usd.id]: 80 });
});

test('customer portal: only what is owed can be paid', opts, async () => {
  const open = await invoice(100, 10);
  const credited = await invoice(200, 10);
  const note = await credit(credited);
  const proforma = await invoice(300, 10, { invoice_type: 'proforma' });
  const partly = await invoice(400, 10);
  const partNote = await credit(partly, { net: 150 });

  const rows = ok(await portal.get('/api/portal/invoices'), 200);
  assert.deepEqual(
    Object.fromEntries(rows.map((r) => [r.id, r.payable])),
    { [open.id]: 100, [credited.id]: 0, [note.id]: 0, [proforma.id]: 0, [partly.id]: 250, [partNote.id]: 0 }
  );
  assert.equal(ok(await a.get(`/api/clients/${clientId}`), 200).invoices.find((i) => i.id === note.id).invoice_type, 'credit');
  await db.run('UPDATE invoices SET due_date=? WHERE id=?', addDays(today, -1), credited.id);
  const covered = ok(await portal.get('/api/portal/invoices'), 200).find((r) => r.id === credited.id);
  assert.equal(covered.effective_status, 'sent', 'covered by the credit note: not overdue');
  ok(await a.put('/api/gateways/bank_transfer', { enabled: true }), 200);
  const pay = (doc) => portal.post(`/api/portal/invoices/${doc.id}/pay`, { method: 'bank_transfer' });
  assert.equal(ok(await pay(partly), 200).amount, 250);
  assert.equal(ok(await pay(open), 200).amount, 100);
  for (const doc of [credited, note, proforma]) assert.equal((await pay(doc)).status, 400);
});

test('invoice from version 0.13.1, a cent higher than its tax rates: the fee changes nothing else, a credit note covers it', opts, async () => {
  const items = [{ description: 'X', quantity: 1, unit_price: 10.02, tax_rate: 19 }, { description: 'Y', quantity: 1, unit_price: 10.06, tax_rate: 7 }];
  const old = async () => {
    const doc = await invoice(0, -40, { items });
    assert.equal(doc.total, 22.68);
    await db.run('UPDATE invoices SET tax_total=2.61, total=22.69, balance=22.69 WHERE id=?', doc.id);
    return doc;
  };
  const dunned = await old();
  await require('../../src/dunning').addFee(dunned.id, 5);
  const after = ok(await a.get(`/api/invoices/${dunned.id}`), 200);
  assert.deepEqual([after.subtotal, after.tax_total, after.total, after.balance], [25.08, 2.61, 27.69, 27.69]);

  const credited = await old();
  assert.equal((await due('preview'))[credited.id], 22.69);
  const note = await credit(credited);
  assert.equal(ok(await a.get(`/api/invoices/${note.id}`), 200).total, 22.68);
  assert.equal((await due('preview'))[credited.id], undefined, 'nobody is dunned for the last cent');
  const open = ok(await a.get('/api/reports/aged-receivables'), 200).total;
  await db.run("UPDATE invoices SET status='cancelled' WHERE id IN (?,?)", credited.id, note.id);
  assert.equal(ok(await a.get('/api/reports/aged-receivables'), 200).total, open, 'the two documents left nothing in the open items');

  // Correcting a note must not reopen a paid invoice, whichever way its cent went
  for (const total of [22.67, 22.69]) {
    const paid = await old();
    await db.run('UPDATE invoices SET tax_total=?, total=?, balance=? WHERE id=?', total - 20.08, total, total, paid.id);
    ok(await a.post('/api/payments', { client_id: clientId, invoice_id: paid.id, amount: total }), 201);
    const saved = ok(await a.put(`/api/invoices/${paid.id}`, { notes: 'Bestellung 7', items }), 200);
    assert.deepEqual([saved.status, saved.total, saved.balance, saved.notes], ['paid', total, 0, 'Bestellung 7']);
  }
});

test('a dunning fee leaves the other items alone, also with a unit price of three decimals', opts, async () => {
  // 100 × 0.125 = 12.50; the unit price is stored as 0.13, recalculating the item would give 13.00
  const doc = await invoice(0, -40, { items: [{ description: 'Schraube', quantity: 100, unit_price: 0.125, tax_rate: 19 }] });
  assert.equal(doc.items[0].line_total, 12.5);
  await require('../../src/dunning').addFee(doc.id, 5);
  const after = ok(await a.get(`/api/invoices/${doc.id}`), 200);
  assert.deepEqual(after.items.map((it) => [it.id === doc.items[0].id, it.line_total]), [[true, 12.5], [false, 5]]);
  assert.equal(after.total, round2(doc.total + 5));
});
