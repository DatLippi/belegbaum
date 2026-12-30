'use strict';

/**
 * E2E: credit notes are stored with positive amounts and reduce revenue and open items everywhere: dashboard, fixed
 * reports, client, customer portal and account statement. Drafts and pro forma invoices are neither revenue nor open.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let db;
let today;
let addDays;
const clients = {};
const docs = {};

const ok = (res, status) => {
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data.data;
};
const invoice = async (name, net, extra = {}) =>
  ok(await a.post('/api/invoices', { client_id: clients[name], status: 'sent', items: [{ description: 'X', quantity: 1, unit_price: net, tax_rate: 0 }], ...extra }), 201);
const pay = async (name, doc, amount) => assert.equal((await a.post('/api/payments', { client_id: clients[name], invoice_id: doc.id, amount })).status, 201);
const credit = async (inv, status = 'sent') => {
  const doc = ok(await a.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  if (status !== 'draft') ok(await a.post(`/api/invoices/${doc.id}/status`, { status }), 200);
  return doc;
};
const report = async (path) => (await a.get(`/api/reports/${path}`)).data.data;
const dashboard = async () => (await a.get('/api/dashboard')).data.data;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  ({ businessToday: today, addDays } = require('../../src/utils'));
  today = today();
  db = require('../../src/db');
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'credit-a@test.de', companyName: 'Credit A' });
  a = app.client();
  await a.login('credit-a@test.de');
  for (const name of ['Euro', 'Dollar', 'Paid', 'Partial', 'Open']) clients[name] = ok(await a.post('/api/clients', { name }), 201).id;

  // Invoice and full credit note, both unpaid: in euro and in a foreign currency
  docs.euro = await invoice('Euro', 1000, { due_date: addDays(today, -40) });
  docs.euroCredit = await credit(docs.euro);
  docs.dollar = await invoice('Dollar', 200, { due_date: addDays(today, -10), currency: 'USD', exchange_rate: 0.5 });
  docs.dollarCredit = await credit(docs.dollar);
  // Credit note after the payment: the company owes the client the money
  docs.paid = await invoice('Paid', 500, { due_date: addDays(today, -5) });
  await pay('Paid', docs.paid, 500);
  docs.paidCredit = await credit(docs.paid);
  // Partly paid: 100 of the credit note settle the invoice, 200 go back to the client
  docs.partial = await invoice('Partial', 300, { due_date: addDays(today, -5) });
  await pay('Partial', docs.partial, 200);
  docs.partialCredit = await credit(docs.partial);
  // Really open; the draft credit note, the draft and the pro forma invoice do not count
  docs.open = await invoice('Open', 900, { due_date: addDays(today, -100) });
  await credit(docs.open, 'draft');
  await invoice('Open', 50, { status: 'draft' });
  await invoice('Open', 7000, { invoice_type: 'proforma', due_date: addDays(today, -3) });
});

test.after(async () => {
  if (app) await app.close();
});

test('dashboard: credit notes reduce open items and top clients', opts, async () => {
  const d = await dashboard();
  assert.equal(d.kpis.openBalance, 200, '900 open, 500 and 200 owed to clients');
  assert.equal(d.kpis.overdue, 900, 'money owed to one client does not hide what another one owes');
  assert.equal(d.kpis.draftTotal, 50 - 900);
  assert.equal(d.kpis.totalRevenue, 700);
  assert.deepEqual(d.topClients.map((c) => [c.name, Number(c.total)]), [['Open', 900]]);
  const sent = d.statusCounts.find((s) => s.status === 'sent');
  // 1000 - 1000 + 100 - 100 - 500 - 300 + 900; the pro forma invoice is counted, but not summed up
  assert.deepEqual([Number(sent.count), Number(sent.total)], [8, 100]);
});

test('open items: the credit note settles its invoice in the same age bracket, the rest is never overdue', opts, async () => {
  const d = await report('aged-receivables');
  assert.deepEqual(d.buckets, { current: -700, d1_30: 0, d31_60: 0, d61_90: 0, over90: 900 });
  assert.equal(d.total, 200);
  assert.equal(d.count, 8);
  const rows = Object.fromEntries(d.rows.map((r) => [r.id, [r.invoice_type, Number(r.total), Number(r.balance), r.days_overdue, r.bucket]]));
  assert.deepEqual(rows[docs.euro.id], ['invoice', 1000, 1000, 40, 'd31_60']);
  assert.deepEqual(rows[docs.euroCredit.id], ['credit', -1000, -1000, 0, 'd31_60']);
  assert.deepEqual(rows[docs.dollarCredit.id], ['credit', -200, -200, 0, 'd1_30'], 'currency of the document');
  assert.deepEqual(rows[docs.paidCredit.id], ['credit', -500, -500, 0, 'current']);
  assert.equal(d.rows[0].id, docs.open.id, 'oldest first');
  assert.equal(d.rows[2].id, docs.euroCredit.id, 'next to its invoice');
});

test('sales by client: credit notes reduce revenue, drafts and pro forma invoices do not count', opts, async () => {
  const d = await report('sales-by-client');
  const rows = Object.fromEntries(d.rows.map((r) => [r.name, [Number(r.invoice_count), r.total, r.paid, r.balance]]));
  assert.deepEqual(rows, { Open: [1, 900, 0, 900], Euro: [1, 0, 0, 0], Dollar: [1, 0, 0, 0], Paid: [1, 0, 500, -500], Partial: [1, 0, 200, -200] });
});

test('client, portal and account statement show the balance less credit notes', opts, async () => {
  const listed = Object.fromEntries((await a.get('/api/clients')).data.data.map((c) => [c.name, Number(c.open_balance)]));
  assert.deepEqual(listed, { Open: 900, Euro: 0, Dollar: 0, Paid: -500, Partial: -200 });
  const detail = ok(await a.get(`/api/clients/${clients.Paid}`), 200);
  assert.deepEqual([detail.open_balance, detail.total_invoiced, detail.total_paid].map(Number), [-500, 0, 500]);
  const open = ok(await a.get(`/api/clients/${clients.Open}`), 200);
  assert.deepEqual([open.open_balance, open.total_invoiced].map(Number), [900, 900]);

  // Foreign currency: all sums in the company currency
  const usd = await invoice('Dollar', 80, { currency: 'USD', exchange_rate: 0.5 });
  assert.equal(Number(ok(await a.get(`/api/clients/${clients.Dollar}`), 200).open_balance), 40);
  ok(await a.post(`/api/invoices/${usd.id}/status`, { status: 'cancelled' }), 200);

  const login = { email: 'partial@kunde.test', password: 'Portal-Kunde-4711' };
  assert.equal((await a.put(`/api/clients/${clients.Partial}`, { name: 'Partial', email: login.email })).status, 200);
  assert.equal((await a.post(`/api/clients/${clients.Partial}/portal`, { enabled: true, password: login.password })).status, 200);
  const portal = app.client();
  assert.equal((await portal.post('/api/portal/login', login)).status, 200);
  const { open: portalOpen, total, paid } = ok(await portal.get('/api/portal/summary'), 200);
  assert.deepEqual([portalOpen, total, paid], [-200, 0, 200]);
});

/** Text of a compressed PDF from pdfkit, one line per text run. */
function pdfText(buf) {
  const raw = buf.toString('latin1');
  return [...raw.matchAll(/stream\r?\n/g)]
    .map((m) => m.index + m[0].length)
    .flatMap((start) => {
      try {
        return [zlib.inflateSync(buf.subarray(start, raw.indexOf('endstream', start))).toString('latin1')];
      } catch (_) {
        return []; // not a compressed text stream
      }
    })
    .flatMap((s) => [...s.matchAll(/\[([^\]]*)\] TJ/g)])
    .map((x) => [...x[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''));
}
const statement = async (name) => {
  const headers = { cookie: [...a.cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
  const res = await fetch(`${app.base}/api/clients/${clients[name]}/statement.pdf`, { headers });
  assert.equal(res.status, 200);
  return pdfText(Buffer.from(await res.arrayBuffer()));
};

test('account statement: credit notes are deducted, a refund is not', opts, async () => {
  const before = await statement('Paid');
  assert.deepEqual(before.slice(before.indexOf('Offener Saldo')).slice(0, 2), ['Offener Saldo', '-500,00 EUR']);
  assert.ok(before.includes('Gutschrift'));
  assert.equal((await statement('Open')).filter((l) => l.includes('7.000')).length, 0, 'no pro forma invoice');
});

test('a paid out credit note reduces the revenue received', opts, async () => {
  await pay('Paid', docs.paidCredit, 500);
  const pdf = await statement('Paid');
  assert.equal(pdf[pdf.indexOf('Offener Saldo') + 1], '0,00 EUR');
  assert.equal(pdf.filter((l) => l === '-500,00 EUR').length, 2, 'payment and credit note; the refund is positive');
  const d = await dashboard();
  assert.equal(d.kpis.totalRevenue, 200);
  assert.equal(d.kpis.revenueMonth, 200, '500 + 200 received, 500 paid back; a part payment counts when it arrives');
  assert.equal(d.revenueByMonth.at(-1).revenue, 200);
  assert.equal(d.kpis.openBalance, 700);
  const pl = await report(`profit-loss?year=${today.slice(0, 4)}`);
  assert.equal(pl.totals.revenue, 200);
  const { paid } = await db.get("SELECT COUNT(*)::int AS paid FROM invoices WHERE status='paid'");
  assert.equal(paid, 2, 'the stored documents keep their positive amounts');
});

test('several credit notes for one invoice settle it only once', opts, async () => {
  clients.Twice = ok(await a.post('/api/clients', { name: 'Twice' }), 201).id;
  const before = await dashboard();
  const inv = await invoice('Twice', 1000, { due_date: addDays(today, -70) });
  const first = await credit(inv);
  ok(await a.post(`/api/invoices/${first.id}/status`, { status: 'cancelled' }), 200);
  await credit(inv);
  ok(await a.post(`/api/invoices/${first.id}/status`, { status: 'sent' }), 200);
  const after = await dashboard();
  assert.equal(after.kpis.overdue, before.kpis.overdue);
  assert.equal(after.kpis.openBalance, before.kpis.openBalance - 1000);
  const { buckets } = await report('aged-receivables');
  assert.equal(buckets.d61_90, 0);
});

test('an invoice with a negative total and its credit note cancel out', opts, async () => {
  clients.Negative = ok(await a.post('/api/clients', { name: 'Negative' }), 201).id;
  const before = await report('aged-receivables');
  const inv = await invoice('Negative', -100, { due_date: addDays(today, -40) });
  const doc = await credit(inv);
  await db.run('UPDATE invoices SET due_date=? WHERE id=?', addDays(today, -40), doc.id);
  const after = await report('aged-receivables');
  assert.deepEqual(after.buckets, before.buckets);
  assert.equal(after.rows.find((r) => r.id === doc.id).days_overdue, 0);
});

test('money received on a pro forma invoice counts as paid, its total not as a claim', opts, async () => {
  clients.Pro = ok(await a.post('/api/clients', { name: 'Pro' }), 201).id;
  const doc = await invoice('Pro', 1000, { invoice_type: 'proforma' });
  assert.equal((await report('sales-by-client')).rows.some((r) => r.name === 'Pro'), false);
  await pay('Pro', doc, 400);
  const d = ok(await a.get(`/api/clients/${clients.Pro}`), 200);
  assert.deepEqual([d.open_balance, d.total_invoiced, d.total_paid].map(Number), [0, 0, 400]);
  const row = (await report('sales-by-client')).rows.find((r) => r.name === 'Pro');
  assert.deepEqual([Number(row.invoice_count), row.total, row.paid, row.balance], [0, 0, 400, 0]);
  const pdf = await statement('Pro');
  assert.ok(pdf.includes('Proforma-Rechnung'));
  assert.equal(pdf[pdf.indexOf('Offener Saldo') + 1], '0,00 EUR');
});
