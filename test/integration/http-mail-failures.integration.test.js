'use strict';

/**
 * E2E: mails that the client could not get. An invoice then never counts as sent, a reminder costs nothing and stays due, and the
 * dashboard names both with the cause until they are delivered or settled.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startApp, seedUser, inviteMember } = require('../helpers/httpApp');
const { smtpServer } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let smtp;
let owner;
let company;
let dunning;
let utils;
/** Reply of the mail server by command and address, set by the tests. @type {(command: string, address: string) => string | undefined} */
let answer = () => undefined;

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data;
};
const failures = async (c = owner) => ok(await c.get('/api/mail-failures'));
const mailServer = (host, port = smtp.port) => db.run('UPDATE companies SET smtp_host=?, smtp_port=?, smtp_secure=false WHERE id=?', host, port, company.id);
const invoice = async (id) => ok(await owner.get(`/api/invoices/${id}`)).data;
const fresh = () => db.get('SELECT * FROM companies WHERE id=?', company.id);

async function make(email, { days = null, ...more } = {}) {
  const client = ok(await owner.post('/api/clients', { name: 'Acme GmbH', email }), 201).data;
  const dates = days === null ? {} : { invoice_date: utils.addDays(utils.businessToday(), -90), due_date: utils.addDays(utils.businessToday(), days), status: 'sent' };
  return ok(await owner.post('/api/invoices', { client_id: client.id, items: [{ description: 'Consulting', quantity: 1, unit_price: 100, tax_rate: 0 }], ...dates, ...more }), 201).data;
}

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer({ answer: (...args) => answer(...args) });
  app = await startApp({ BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1' });
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  dunning = require('../../src/dunning');
  utils = require('../../src/utils');
  company = (await seedUser({ email: 'owner@example.org', companyName: 'Muster GmbH' })).company;
  owner = app.client();
  await owner.login('owner@example.org');
});

test.beforeEach(async () => {
  if (!enabled) return;
  answer = () => undefined;
  smtp.mails.length = 0;
  await db.exec('UPDATE email_log SET resolved_at=now() WHERE resolved_at IS NULL; UPDATE invoices SET balance=0 WHERE balance>0;');
  await mailServer('127.0.0.1');
});

test.after(async () => {
  if (smtp) smtp.server.close();
  if (app) await app.close();
});

/** A port on which nothing listens. */
async function closedPort() {
  const server = net.createServer();
  await new Promise((r) => { server.listen(0, '127.0.0.1', () => r(undefined)); });
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  await new Promise((r) => { server.close(r); });
  return port;
}

const CASES = {
  'rejects the address': { set: () => { answer = (c) => (c === 'RCPT' ? '550 no such user' : undefined); }, status: 'failed', cause: 'recipient_rejected' },
  'has a full mailbox': { set: () => { answer = (c) => (c === 'RCPT' ? '452 mailbox full' : undefined); }, status: 'failed', cause: 'recipient_later' },
  'asks to try later': { set: () => { answer = (c) => (c === 'MAIL' ? '451 try again later' : undefined); }, status: 'failed', cause: 'server_later' },
  'rejects the sender': { set: () => { answer = (c) => (c === 'MAIL' ? '553 not yours' : undefined); }, status: 'failed', cause: 'sender_rejected' },
  'rejects the message': { set: () => { answer = (c) => (c === 'DATA' ? '554 spam' : undefined); }, status: 'failed', cause: 'message_rejected' },
  'cannot be reached': { set: async () => mailServer('127.0.0.1', await closedPort()), status: 'failed', cause: 'unreachable' },
  'is at a blocked address': { set: () => mailServer('10.0.0.1'), status: 'failed', cause: 'blocked' },
  'is not set up': { set: () => mailServer(''), status: 'simulated', cause: 'no_server' },
};
for (const [name, { set, status, cause }] of Object.entries(CASES)) {
  test(`the mail server ${name}: the invoice stays a draft and the dashboard says why`, opts, async () => {
    await set();
    const inv = await make('billing@example.org');
    const res = ok(await owner.post(`/api/invoices/${inv.id}/email`, {}));
    assert.deepEqual([res.ok, res.status, res.cause], [false, status, cause]);
    const now = await invoice(inv.id);
    assert.deepEqual([now.status, now.sent_at], ['draft', null]);
    const list = await failures();
    assert.equal(list.total, 1);
    const [note] = list.data;
    assert.deepEqual([note.invoice_id, note.kind, note.status, note.cause, note.invoice_status], [inv.id, 'invoice', status, cause, 'draft']);
    assert.ok(note.error && !/\d{3} |ECONN|127\.0/.test(note.error), `plain words: ${note.error}`);
    assert.equal(res.error, note.error);
  });
}

test('some addresses are refused: the invoice counts as sent, the refused address is named', opts, async () => {
  answer = (c, address) => (c === 'RCPT' && address.startsWith('wrong') ? '550 no such user' : undefined);
  const inv = await make('billing@example.org, wrong@example.org');
  const res = ok(await owner.post(`/api/invoices/${inv.id}/email`, {}));
  assert.deepEqual([res.ok, res.status, res.rejected], [true, 'partial', ['wrong@example.org']]);
  assert.match(res.message, /wrong@example\.org/);
  assert.equal((await invoice(inv.id)).status, 'sent');
  const { data: [note] } = await failures();
  assert.deepEqual([note.status, note.rejected, note.cause], ['partial', 'wrong@example.org', 'recipient_rejected']);
  assert.deepEqual(smtp.mails[0].to, ['billing@example.org']);
});

test('sending again with success ends the note, settling too, and a new failure brings it back', opts, async () => {
  answer = (c) => (c === 'RCPT' ? '550 no such user' : undefined);
  const first = await make('a@example.org');
  const second = await make('b@example.org');
  await owner.post(`/api/invoices/${first.id}/email`, {});
  await owner.post(`/api/invoices/${second.id}/email`, {});
  assert.equal((await failures()).total, 2);

  answer = () => undefined;
  assert.equal(ok(await owner.post(`/api/invoices/${first.id}/email`, {})).status, 'sent');
  assert.equal((await invoice(first.id)).status, 'sent');
  const { data: [note], total } = await failures();
  assert.deepEqual([total, note.invoice_id], [1, second.id]);

  const viewer = (await inviteMember(app, owner, { email: 'viewer@example.org', role: 'viewer' })).member;
  assert.equal((await failures(viewer)).total, 1);
  assert.equal((await viewer.post(`/api/mail-failures/${note.id}/settle`, {})).status, 403);
  ok(await owner.post(`/api/mail-failures/${note.id}/settle`, {}));
  assert.equal((await failures()).total, 0);
  assert.equal((await owner.post('/api/mail-failures/999999/settle', {})).status, 404);
  assert.equal((await owner.post('/api/mail-failures/x/settle', {})).status, 404);

  answer = (c) => (c === 'RCPT' ? '550 no such user' : undefined);
  await owner.post(`/api/invoices/${second.id}/email`, {});
  assert.equal((await failures()).total, 1);
});

test('bulk sending: an invoice that did not go out counts as failed', opts, async () => {
  answer = (c, address) => (c === 'RCPT' && address.startsWith('wrong') ? '550 no such user' : undefined);
  const good = await make('billing@example.org');
  const bad = await make('wrong@example.org');
  const { data } = ok(await owner.post('/api/invoices/bulk', { action: 'email', ids: [good.id, bad.id] }));
  assert.deepEqual([data.succeeded, data.failed], [1, 1]);
  assert.match(data.items.find((i) => i.id === bad.id).error, /Adresse abgelehnt/);
});

for (const [name, set] of Object.entries({
  'a refusing mail server': () => { answer = (c) => (c === 'RCPT' ? '550 no such user' : undefined); },
  'no mail server': () => mailServer(''),
})) {
  test(`reminder with ${name}: no fee, the level stays due, and it can be sent again`, opts, async () => {
    await set();
    const inv = await make('billing@example.org', { days: -40 });
    const { data } = ok(await owner.post('/api/dunning/run', {}));
    assert.deepEqual([data.count, data.failed, data.items[0].fee], [1, 1, 0]);
    assert.equal((await invoice(inv.id)).total, 100);
    const { data: [note] } = await failures();
    assert.deepEqual([note.kind, note.level, note.invoice_id], ['reminder', 2, inv.id]);

    answer = () => undefined;
    await mailServer('127.0.0.1');
    const again = ok(await owner.post(`/api/dunning/invoice/${inv.id}`, {})).data;
    assert.deepEqual([again.status, again.level, again.fee], ['sent', 2, 5]);
    assert.equal((await invoice(inv.id)).total, 105);
    assert.equal((await failures()).total, 0);
  });
}

test('the scheduler tries a failed reminder again after a day, but not once it is settled', opts, async () => {
  answer = (c) => (c === 'RCPT' ? '550 no such user' : undefined);
  const inv = await make('billing@example.org', { days: -40 });
  const run = async () => (await dunning.run(await fresh(), { automatic: true })).count;
  const later = () => db.run("UPDATE email_log SET created_at=created_at - interval '21 hours' WHERE entity_id=?", inv.id);
  assert.equal(await run(), 1);
  assert.equal(await run(), 0, 'not again in the next run');
  await later();
  assert.equal(await run(), 1);
  await later();
  ok(await owner.post(`/api/mail-failures/${(await failures()).data[0].id}/settle`, {}));
  assert.equal(await run(), 0, 'settled: nobody is reminded behind the back of the user');
  assert.equal((await dunning.run(await fresh())).count, 1, 'a run by hand includes it');
});

test('the reminder before the due date is repeated after a failure and can be sent by hand', opts, async () => {
  await db.run('UPDATE companies SET reminder_before_enabled=true, reminder_before_days=3 WHERE id=?', company.id);
  const inv = await make('', { days: 2 });
  const first = await dunning.runBeforeDue(await fresh());
  assert.deepEqual([first.count, first.failed], [1, 1]);
  const { data: [note] } = await failures();
  assert.deepEqual([note.kind, note.cause], ['reminder_before', 'no_address']);
  await db.run('UPDATE clients SET email=? WHERE id=?', 'billing@example.org', inv.client_id);
  assert.equal(ok(await owner.post(`/api/dunning/invoice/${inv.id}`, {})).data.status, 'sent');
  assert.equal((await failures()).total, 0);
  assert.equal((await owner.post(`/api/dunning/invoice/${inv.id}`, {})).status, 400, 'only once');
});

test('sending again never sends a higher level than the user has seen', opts, async () => {
  answer = (c) => (c === 'RCPT' ? '550 no such user' : undefined);
  const inv = await make('billing@example.org', { days: -20 });
  await owner.post(`/api/dunning/invoice/${inv.id}`, {});
  const due = (days) => db.run('UPDATE invoices SET due_date=? WHERE id=?', utils.addDays(utils.businessToday(), days), inv.id);
  const note = async () => (await failures()).data[0];
  assert.deepEqual([(await note()).level, (await note()).next.level], [1, 1]);
  await due(-40);
  assert.deepEqual([(await note()).level, (await note()).next.level, (await note()).next.fee], [1, 2, 5]);
  answer = () => undefined;
  assert.equal((await owner.post(`/api/dunning/invoice/${inv.id}`, { level: 1 })).status, 409);
  assert.deepEqual([smtp.mails.length, (await invoice(inv.id)).total], [0, 100]);
  assert.equal(ok(await owner.post(`/api/dunning/invoice/${inv.id}`, { level: 2 })).data.status, 'sent');
});

test('a reminder note ends when it no longer makes sense: after the due date, or with an open credit note over the amount', opts, async () => {
  await db.run('UPDATE companies SET reminder_before_enabled=true, reminder_before_days=3 WHERE id=?', company.id);
  const before = await make('', { days: 1 });
  await owner.post(`/api/dunning/invoice/${before.id}`, {});
  assert.deepEqual((await failures()).data[0].next.level, 0);
  await db.run('UPDATE companies SET reminder_before_enabled=false WHERE id=?', company.id);
  assert.equal((await failures()).data[0].next, null, 'switched off: nothing to send again');
  await db.run('UPDATE invoices SET due_date=? WHERE id=?', utils.addDays(utils.businessToday(), -1), before.id);
  assert.equal((await failures()).total, 0);

  const owed = await make('', { days: -40 });
  await owner.post(`/api/dunning/invoice/${owed.id}`, {});
  assert.equal((await failures()).total, 1);
  const credit = ok(await owner.post(`/api/invoices/${owed.id}/credit`, {}), 201).data;
  await owner.post(`/api/invoices/${credit.id}/status`, { status: 'sent' });
  assert.equal((await failures()).total, 0);
});

test('notes of a cancelled invoice and reminders of a paid one disappear', opts, async () => {
  answer = (c) => (c === 'RCPT' ? '550 no such user' : undefined);
  const paid = await make('a@example.org', { days: -40 });
  const cancelled = await make('b@example.org');
  await owner.post(`/api/dunning/invoice/${paid.id}`, {});
  await owner.post(`/api/invoices/${cancelled.id}/email`, {});
  assert.equal((await failures()).total, 2);
  ok(await owner.post('/api/payments', { client_id: paid.client_id, invoice_id: paid.id, amount: 100, payment_date: utils.businessToday() }), 201);
  ok(await owner.post(`/api/invoices/${cancelled.id}/status`, { status: 'sent' }));
  ok(await owner.post(`/api/invoices/${cancelled.id}/status`, { status: 'cancelled' }));
  assert.equal((await failures()).total, 0);
});

test('check of the sender address: uses the saved address, needs the administration right, and a valid selector', opts, async (t) => {
  const asked = [];
  const none = async (name) => { asked.push(name); throw Object.assign(new Error('x'), { code: 'ENODATA' }); };
  t.mock.method(require('../../src/netGuard'), 'dnsQueries', () => ({ txt: none, a: none, aaaa: none, mx: none }));
  await db.run('UPDATE companies SET mail_from=? WHERE id=?', 'billing@example.org', company.id);
  const { data } = ok(await owner.post('/api/email/sender-check', { selector: 'selector1._domainkey.example.org' }));
  assert.deepEqual([data.address, data.domain, data.spf.status, data.dkim.code, data.dmarc.status], ['billing@example.org', 'example.org', 'missing', 'dkim_missing', 'missing']);
  assert.ok(asked.includes('selector1._domainkey.example.org'));
  assert.equal((await owner.post('/api/email/sender-check', { selector: 'a b' })).status, 400);
  const member = (await inviteMember(app, owner, { email: 'member@example.org', role: 'member' })).member;
  assert.equal((await member.post('/api/email/sender-check', {})).status, 403);
  await db.run('UPDATE companies SET mail_from=? WHERE id=?', 'nobody', company.id);
  assert.equal((await owner.post('/api/email/sender-check', {})).status, 400);

  process.env.BELEGBAUM_OFFLINE = '1';
  try {
    const before = asked.length;
    const res = await owner.post('/api/email/sender-check', {});
    assert.deepEqual([res.status, res.data.offline, asked.length], [503, true, before]);
    assert.equal((await owner.post('/api/dunning/run', {})).status, 503);
  } finally {
    delete process.env.BELEGBAUM_OFFLINE;
  }
});
