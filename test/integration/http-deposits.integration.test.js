'use strict';

/**
 * E2E: deposit/progress invoices – create by percentage/amount, limits, several tax rates,
 * application in the final invoice (conversion + afterwards), protection of applied deposits,
 * period lock, tenant separation, roles, PDF title, XRechnung and GoBD check.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let c;
let company;
let client;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, `${msg || ''} expected ${b}, received ${a}`);

/** Read text from a (compressed) pdfkit PDF: unpack streams, decode TJ hex strings. */
function pdfText(buf) {
  const raw = buf.toString('latin1');
  const parts = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      parts.push(zlib.inflateSync(buf.subarray(start, end)).toString('latin1'));
    } catch (_) {
      /* not a Flate stream (e.g. an image) */
    }
    re.lastIndex = end;
  }
  return parts
    .join('\n')
    .split('\n')
    .flatMap((l) => [...l.matchAll(/\[([^\]]*)\] TJ/g)])
    .map((x) => [...x[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''))
    .join('\n');
}

async function newQuote(items, extra = {}) {
  const res = await c.post('/api/quotes', { client_id: client.id, items, ...extra });
  assert.equal(res.status, 201);
  return res.data.data;
}
const send = async (id) => assert.equal((await c.post(`/api/invoices/${id}/status`, { status: 'sent' })).status, 200);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  company = (await seedUser({ email: 'anzahlung@test.de', companyName: 'Anzahlung GmbH' })).company;
  await seedUser({ email: 'anzahlung-viewer@test.de', companyId: company.id, role: 'viewer' });
  c = app.client();
  await c.login('anzahlung@test.de');
  client = (await c.post('/api/clients', { name: 'Bauherr AG', email: 'bau@test.de' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

const MIXED = [
  { description: 'Montage', quantity: 1, unit_price: 1000, tax_rate: 19 },
  { description: 'Fachbuch', quantity: 2, unit_price: 100, tax_rate: 7 },
];

test('deposit by percentage and amount, several tax rates, limits, the conversion deducts it', opts, async () => {
  const quote = await newQuote(MIXED);
  assert.equal(quote.subtotal, 1200);
  assert.equal(quote.total, 1404);

  // 30 % → 360 net, proportionally 300 (19 %) + 60 (7 %)
  const r1 = await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 30 });
  assert.equal(r1.status, 201, JSON.stringify(r1.data));
  const dep1 = r1.data.data;
  assert.equal(dep1.is_deposit, true);
  assert.equal(dep1.invoice_type, 'invoice');
  assert.equal(dep1.status, 'draft');
  assert.equal(dep1.deposit_quote_id, quote.id);
  assert.equal(dep1.deposit_quote_number, quote.number);
  assert.equal(dep1.client_id, client.id);
  assert.equal(dep1.subtotal, 360);
  assert.equal(dep1.items.length, 2);
  const byRate = Object.fromEntries(dep1.items.map((it) => [it.tax_rate, it]));
  assert.equal(byRate[19].unit_price, 300);
  assert.equal(byRate[7].unit_price, 60);
  assert.match(byRate[19].description, new RegExp(`Anzahlung 30 % auf Angebot ${quote.number}, USt 19 %`));
  assert.equal(dep1.tax_total, 61.2);
  assert.equal(dep1.total, 421.2);

  // amount 600 net → 500 + 100
  const dep2 = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 600 })).data.data;
  assert.equal(dep2.subtotal, 600);
  assert.equal(dep2.total, 702);
  assert.match(dep2.items[0].description, /Anzahlung 50 %/);

  // Limits: > 100 %, more than the rest (240), 0, both/none
  assert.equal((await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 150 })).status, 400);
  const over = await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 300 });
  assert.equal(over.status, 400);
  assert.match(over.data.error, /übersteigt/);
  assert.equal((await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 0 })).status, 400);
  assert.equal((await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 10, amount: 10 })).status, 400);
  assert.equal((await c.post(`/api/quotes/${quote.id}/deposit`, {})).status, 400);

  // The third deposit stays a draft → is not applied on conversion
  const dep3 = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 120 })).data.data;

  // The quote stays unchanged, the detail lists deposits
  const q = (await c.get(`/api/quotes/${quote.id}`)).data.data;
  assert.notEqual(q.status, 'converted');
  assert.equal(q.total, 1404);
  assert.equal(q.deposits.length, 3);
  assert.equal(q.deposit_remaining, 120);

  await send(dep1.id);
  await send(dep2.id);
  // A paid deposit can still be applied
  assert.equal((await c.post('/api/payments', { client_id: client.id, invoice_id: dep1.id, amount: 421.2 })).status, 201);

  const conv = await c.post(`/api/quotes/${quote.id}/convert`);
  assert.equal(conv.status, 200, JSON.stringify(conv.data));
  const fin = conv.data.data;
  assert.deepEqual(conv.data.deposits_applied.map((d) => d.id).sort(), [dep1.id, dep2.id].sort());
  assert.deepEqual(conv.data.deposits_skipped.map((d) => d.id), [dep3.id]);
  assert.match(conv.data.notice, new RegExp(dep3.number));

  const deductions = fin.items.filter((it) => it.deposit_invoice_id);
  assert.equal(deductions.length, 4, 'one deduction line per deposit and tax rate');
  for (const it of deductions) {
    assert.equal(it.quantity, -1);
    assert.ok(it.unit_price > 0, 'no negative unit price (BR-27)');
    assert.match(it.description, /^abzgl\. Anzahlung /);
  }
  assert.equal(fin.subtotal, 240);
  near(fin.tax_total, 204 - 61.2 - 102, 'tax');
  near(fin.total, quote.total - dep1.total - dep2.total, 'total = quote − deposits');
  assert.equal(fin.applied_deposits.length, 2);

  const d1 = (await c.get(`/api/invoices/${dep1.id}`)).data.data;
  assert.equal(d1.deposit_applied_to, fin.id);
  assert.equal(d1.deposit_applied_to_number, fin.number);
  assert.equal((await c.get(`/api/quotes/${quote.id}`)).data.data.status, 'converted');

  // A draft deposit can only be applied after it has been sent
  let avail = (await c.get(`/api/invoices/${fin.id}`)).data.data.available_deposits;
  assert.equal(avail.length, 0);
  const draftApply = await c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [dep3.id] });
  assert.equal(draftApply.status, 400);
  assert.match(draftApply.data.error, /Entwurf/);
  await send(dep3.id);
  avail = (await c.get(`/api/invoices/${fin.id}`)).data.data.available_deposits;
  assert.deepEqual(avail.map((d) => d.id), [dep3.id]);
  const applied = await c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [dep3.id] });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.equal(applied.data.data.subtotal, 120);
  near(applied.data.data.total, fin.total - dep3.total);
  assert.equal(applied.data.data.applied_deposits.length, 3);

  // Applying twice is impossible
  const twice = await c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [dep1.id] });
  assert.equal(twice.status, 400);
  assert.match(twice.data.error, /bereits angerechnet/);
  assert.equal((await c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [] })).status, 400);
  assert.equal((await c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [fin.id] })).status, 400, 'not a deposit invoice');

  // Editing the final invoice: deductions are kept, also in a round trip with deduction lines in the body
  const before = (await c.get(`/api/invoices/${fin.id}`)).data.data;
  const regular = before.items.filter((it) => !it.deposit_invoice_id);
  let put = await c.put(`/api/invoices/${fin.id}`, { ...before, items: regular });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.data.items.length, before.items.length);
  assert.equal(put.data.data.total, before.total);
  put = await c.put(`/api/invoices/${fin.id}`, { ...before, items: before.items });
  assert.equal(put.data.data.items.length, before.items.length, 'no duplicate deduction lines');
  assert.equal(put.data.data.total, before.total);
  const otherClient = (await c.post('/api/clients', { name: 'Anderer Kunde' })).data.data;
  assert.equal((await c.put(`/api/invoices/${fin.id}`, { ...before, client_id: otherClient.id, items: regular })).status, 400);

  // Protection of applied deposits
  const put409 = await c.put(`/api/invoices/${dep1.id}`, { client_id: client.id, items: [{ description: 'x', quantity: 1, unit_price: 1, tax_rate: 19 }] });
  assert.equal(put409.status, 409);
  assert.match(put409.data.error, new RegExp(fin.number));
  assert.equal((await c.del(`/api/invoices/${dep1.id}`)).status, 409);
  assert.equal((await c.post(`/api/invoices/${dep1.id}/status`, { status: 'cancelled' })).status, 409);
  assert.equal((await c.post(`/api/invoices/${dep1.id}/credit`)).status, 409);
  const bulk = await c.post('/api/invoices/bulk', { action: 'delete', ids: [dep2.id] });
  assert.equal(bulk.data.data.failed, 1);
  assert.equal((await c.get(`/api/invoices/${dep2.id}`)).status, 200);
  // A status change without cancellation stays possible (e.g. "viewed")
  assert.equal((await c.post(`/api/invoices/${dep2.id}/status`, { status: 'viewed' })).status, 200);

  // XRechnung: final invoice with deductions and references, deposit with type 386
  const xml = (await c.get(`/api/invoices/${fin.id}/xrechnung`)).data;
  assert.match(xml, /<cbc:InvoiceTypeCode>380<\/cbc:InvoiceTypeCode>/);
  assert.doesNotMatch(xml, /<cbc:PriceAmount[^>]*>-/);
  assert.ok(xml.includes(`<cbc:ID>${dep1.number}</cbc:ID>`), 'BillingReference to the deposit');
  const finNow = (await c.get(`/api/invoices/${fin.id}`)).data.data;
  const payable = Number(/<cbc:PayableAmount[^>]*>([-\d.]+)</.exec(xml)[1]);
  near(payable, finNow.total, 'PayableAmount');
  const depXml = (await c.get(`/api/invoices/${dep1.id}/xrechnung`)).data;
  assert.match(depXml, /<cbc:InvoiceTypeCode>386<\/cbc:InvoiceTypeCode>/);

  // PDF title and deduction lines
  const depPdf = await c.get(`/api/invoices/${dep1.id}/pdf`, { raw: true });
  assert.equal(depPdf.status, 200);
  const depText = pdfText(depPdf.data);
  assert.ok(depText.includes('Anzahlungsrechnung'), depText.slice(0, 300));
  const finText = pdfText((await c.get(`/api/invoices/${fin.id}/pdf`, { raw: true })).data);
  assert.ok(!finText.includes('Anzahlungsrechnung'));
  assert.ok(finText.includes('abzgl. Anzahlung'), 'deduction lines in the PDF');
  assert.ok(finText.includes('MwSt. 19 %') && finText.includes('MwSt. 7 %'), 'tax breakdown per rate');
});

test('the document discount does not affect deduction lines: final invoice = quote − deposit', opts, async () => {
  const quote = await newQuote([{ description: 'Anlage', quantity: 1, unit_price: 1000, tax_rate: 19 }], { discount: 10 });
  assert.equal(quote.total, 1071);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 50 })).data.data;
  assert.equal(dep.subtotal, 450);
  assert.equal(dep.total, 535.5);
  await send(dep.id);
  const fin = (await c.post(`/api/quotes/${quote.id}/convert`)).data.data;
  assert.equal(fin.subtotal, 550);
  assert.equal(fin.discount_total, 100);
  assert.equal(fin.tax_total, 85.5);
  assert.equal(fin.total, 535.5);

  const xml = (await c.get(`/api/invoices/${fin.id}/xrechnung`)).data;
  assert.match(xml, /<cbc:AllowanceTotalAmount currencyID="EUR">100.00</);
  assert.match(xml, /<cbc:TaxExclusiveAmount currencyID="EUR">450.00</);
  assert.match(xml, /<cbc:PayableAmount currencyID="EUR">535.50</);
});

test('cancelling the final invoice frees the deposits; reactivating is blocked', opts, async () => {
  const quote = await newQuote([{ description: 'Leistung', quantity: 1, unit_price: 500, tax_rate: 19 }]);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 100 })).data.data;
  await send(dep.id);
  const fin = (await c.post(`/api/quotes/${quote.id}/convert`)).data.data;
  assert.equal((await c.get(`/api/invoices/${dep.id}`)).data.data.deposit_applied_to, fin.id);

  assert.equal((await c.post(`/api/invoices/${fin.id}/status`, { status: 'cancelled' })).status, 200);
  assert.equal((await c.get(`/api/invoices/${dep.id}`)).data.data.deposit_applied_to, null);
  const back = await c.post(`/api/invoices/${fin.id}/status`, { status: 'sent' });
  assert.equal(back.status, 409);

  // A released deposit can be applied in a new final invoice
  const fresh = (await c.post('/api/invoices', { client_id: client.id, items: [{ description: 'Leistung', quantity: 1, unit_price: 500, tax_rate: 19 }] })).data.data;
  const res = await c.post(`/api/invoices/${fresh.id}/apply-deposits`, { deposit_ids: [dep.id] });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.total, 476);
  // Something that is not a draft can no longer be added to
  await send(fresh.id);
  const dep2 = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 50 }));
  assert.equal(dep2.status, 400, 'the quote has already been converted');

  // An issued final invoice cannot be deleted (GoBD) – cancelling it releases the deposit
  assert.equal((await c.del(`/api/invoices/${fresh.id}`)).status, 409);
  assert.equal((await c.get(`/api/invoices/${dep.id}`)).data.data.deposit_applied_to, fresh.id);
  assert.equal((await c.post(`/api/invoices/${fresh.id}/status`, { status: 'cancelled' })).status, 200);
  assert.equal((await c.get(`/api/invoices/${dep.id}`)).data.data.deposit_applied_to, null);
});

/** A sent deposit over 200 net (238 gross) for a quote of 1,000 net. */
async function sentDeposit() {
  const quote = await newQuote([{ description: 'Leistung', quantity: 1, unit_price: 1000, tax_rate: 19 }]);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 200 })).data.data;
  await send(dep.id);
  return { quote, dep };
}
const draftInvoice = async () =>
  (await c.post('/api/invoices', { client_id: client.id, items: [{ description: 'Leistung', quantity: 1, unit_price: 1000, tax_rate: 19 }] })).data.data;
const creditFor = async (id) => {
  const r = await c.post(`/api/invoices/${id}/credit`);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.data;
};
const detail = async (id) => (await c.get(`/api/invoices/${id}`)).data.data;
const offered = async (finalId, depId) => (await detail(finalId)).available_deposits.some((d) => d.id === depId);

test('a deposit credited in full, or with a credit note in draft, is neither offered nor applied, until the credit note is gone', opts, async () => {
  const { quote, dep } = await sentDeposit();
  const fin = await draftInvoice();
  assert.equal(await offered(fin.id, dep.id), true);

  // A draft counts like everywhere else: issued later, it would credit what the final invoice has deducted
  const draft = await creditFor(dep.id);
  const apply = () => c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [dep.id] });
  const refused = async (credit) => {
    assert.equal(await offered(fin.id, dep.id), false);
    const r = await apply();
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.ok(r.data.error.includes(dep.number) && r.data.error.includes(`Gutschrift ${credit.number}`), r.data.error);
    assert.equal((await detail(fin.id)).total, 1190);
  };
  await refused(draft);
  assert.equal((await c.del(`/api/invoices/${draft.id}`)).status, 200);
  assert.equal(await offered(fin.id, dep.id), true);

  // Credited and paid back, as in the case that was reported
  assert.equal((await c.post('/api/payments', { client_id: client.id, invoice_id: dep.id, amount: 238 })).status, 201);
  const credit = await creditFor(dep.id);
  await send(credit.id);
  await refused(credit);
  const paid = await c.post('/api/payments', { client_id: client.id, invoice_id: credit.id, amount: 238 });
  assert.equal(paid.status, 201);
  await refused(credit);
  assert.equal((await detail(dep.id)).credit_note_number, credit.number);
  assert.equal((await c.get(`/api/quotes/${quote.id}`)).data.data.deposits[0].credit_note_number, credit.number);
});

test('converting a quote leaves out deposits credited in full and says so', opts, async () => {
  const { quote, dep } = await sentDeposit();
  const second = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 300 })).data.data;
  await send(second.id);
  const credit = await creditFor(dep.id);
  await send(credit.id);
  const conv = await c.post(`/api/quotes/${quote.id}/convert`);
  assert.equal(conv.status, 200, JSON.stringify(conv.data));
  assert.equal(conv.data.data.subtotal, 700);
  assert.deepEqual(conv.data.deposits_applied.map((d) => d.id), [second.id]);
  assert.deepEqual(conv.data.deposits_skipped.map((d) => [d.id, d.credit_note_number]), [[dep.id, credit.number]]);
  assert.ok(conv.data.notice.startsWith('Anzahlungen, die ganz gutgeschrieben sind') && conv.data.notice.includes(dep.number), conv.data.notice);
  assert.equal((await detail(dep.id)).deposit_applied_to, null);
});

test('converting a quote with a credited deposit and one in draft names both', opts, async () => {
  const { quote, dep } = await sentDeposit();
  await creditFor(dep.id);
  const draft = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 300 })).data.data;
  const conv = await c.post(`/api/quotes/${quote.id}/convert`);
  assert.equal(conv.data.data.total, 1190);
  assert.match(conv.data.notice, new RegExp(`^Anzahlungen, die ganz gutgeschrieben sind.*${dep.number}.*Anzahlungsrechnungen im Entwurf.*${draft.number}`));
});

test('a credit note cannot come into force for a deposit that has been applied', opts, async () => {
  const { dep } = await sentDeposit();
  const credit = await creditFor(dep.id);
  await send(credit.id);
  const status = (id, s) => c.post(`/api/invoices/${id}/status`, { status: s });
  assert.equal((await status(credit.id, 'cancelled')).status, 200);
  const fin = await draftInvoice();
  const applied = await c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [dep.id] });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.equal(applied.data.data.total, 952);

  const back = await status(credit.id, 'sent');
  assert.equal(back.status, 409, JSON.stringify(back.data));
  assert.ok(back.data.error.includes(fin.number), back.data.error);
  const bulk = (await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [credit.id] })).data.data;
  assert.equal(bulk.failed, 1);

  // Earlier versions let a draft credit note and the application exist side by side
  const db = require('../../src/db');
  await db.run("UPDATE invoices SET status='draft' WHERE id=?", credit.id);
  assert.equal((await status(credit.id, 'sent')).status, 409);
  assert.equal((await c.post(`/api/invoices/${credit.id}/email`, {})).status, 409);
  assert.equal((await detail(credit.id)).status, 'draft');
  assert.equal((await c.del(`/api/invoices/${credit.id}`)).status, 200);
});

test('of a deposit credited in part, only the rest is deducted, and its credit note is fixed from then on', opts, async () => {
  const items = [{ description: 'Montage', quantity: 1, unit_price: 1000, tax_rate: 19 }, { description: 'Fachbuch', quantity: 10, unit_price: 100, tax_rate: 7 }];
  const quote = await newQuote(items, { discount: 10 });
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 400 })).data.data;
  await send(dep.id);
  const credit = await creditFor(dep.id);
  // Only the part at 19 % and half of the other one
  const changed = credit.items.map((it) => (it.tax_rate === 7 ? { ...it, quantity: 0.5 } : it));
  const credited = (await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items: changed })).data.data;
  assert.equal(credited.subtotal, 300);
  await send(credit.id);

  const other = await draftInvoice();
  assert.equal((await detail(other.id)).available_deposits.find((d) => d.id === dep.id).credit_note_number, credit.number);
  const conv = await c.post(`/api/quotes/${quote.id}/convert`);
  assert.equal(conv.status, 200, JSON.stringify(conv.data));
  assert.equal(conv.data.notice, undefined);
  const fin = conv.data.data;
  const deductions = fin.items.filter((it) => it.deposit_invoice_id);
  assert.deepEqual(deductions.map((it) => [it.quantity, it.unit_price, it.tax_rate]), [[-1, 100, 7]]);
  assert.ok(deductions[0].description.includes(`nach Gutschrift ${credit.number}`), deductions[0].description);
  near(fin.total, quote.total - dep.total + credited.total);

  const fixed = (r) => assert.equal(r.status, 409, JSON.stringify(r.data));
  fixed(await c.post(`/api/invoices/${credit.id}/status`, { status: 'cancelled' }));
  fixed(await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items: credit.items }));
  assert.equal((await c.post(`/api/invoices/${credit.id}/status`, { status: 'viewed' })).status, 200);
  // Without the final invoice both are free again
  assert.equal((await c.del(`/api/invoices/${fin.id}`)).status, 200);
  assert.equal((await c.post(`/api/invoices/${credit.id}/status`, { status: 'cancelled' })).status, 200);
});

/** What the quote page shows as open for deposits; one cent more must be refused, exactly this must be accepted. */
async function remaining(quote, expected) {
  assert.equal((await c.get(`/api/quotes/${quote.id}`)).data.data.deposit_remaining, expected);
  const over = await c.post(`/api/quotes/${quote.id}/deposit`, { amount: expected + 0.01 });
  assert.equal(over.status, 400, JSON.stringify(over.data));
}

test('a deposit credited in full frees its amount for a new one, once the credit note is issued', opts, async () => {
  const quote = await newQuote([{ description: 'Leistung', quantity: 1, unit_price: 1000, tax_rate: 19 }]);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 1000 })).data.data;
  await send(dep.id);
  await remaining(quote, 0);
  const credit = await creditFor(dep.id);
  await remaining(quote, 0);
  await send(credit.id);
  await remaining(quote, 1000);

  // Used again: the first credit note can no longer be taken back, otherwise 2,000 of 1,000 would be billed
  const second = await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 100 });
  assert.equal(second.status, 201, JSON.stringify(second.data));
  await remaining(quote, 0);
  const back = await c.post(`/api/invoices/${credit.id}/status`, { status: 'cancelled' });
  assert.equal(back.status, 409, JSON.stringify(back.data));
  assert.ok(back.data.error.includes(quote.number), back.data.error);
  const lower = await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items: credit.items.map((it) => ({ ...it, unit_price: 500 })) });
  assert.equal(lower.status, 409, JSON.stringify(lower.data));
  assert.equal((await detail(credit.id)).subtotal, 1000);

  // Without the second deposit it can
  const id = second.data.data.id;
  assert.equal((await c.post(`/api/invoices/${id}/status`, { status: 'cancelled' })).status, 200);
  assert.equal((await c.post(`/api/invoices/${credit.id}/status`, { status: 'cancelled' })).status, 200);
  await remaining(quote, 0);
  assert.equal((await c.post(`/api/invoices/${id}/status`, { status: 'sent' })).status, 409, 'a cancelled deposit does not come back either');
});

test('of a deposit credited in part, only that part is open for a new one; the final invoice adds up', opts, async () => {
  // 1,200 net: 600 as a deposit (500 at 19 %, 100 at 7 %), of which 250 at 19 % are credited. 1,200 - 350 = 850
  const quote = await newQuote(MIXED);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 600 })).data.data;
  await send(dep.id);
  const credit = await creditFor(dep.id);
  const items = credit.items.filter((it) => it.tax_rate === 19).map((it) => ({ ...it, unit_price: 250 }));
  assert.equal((await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items })).data.data.subtotal, 250);
  await remaining(quote, 600);
  await send(credit.id);
  await remaining(quote, 850);

  // A dunning fee on the deposit takes up nothing of the quote
  await require('../../src/dunning').addFee(dep.id, 5);
  await remaining(quote, 850);
  // The quote may shrink to what is billed, no further
  const shrink = (net) => c.put(`/api/quotes/${quote.id}`, { client_id: client.id, items: [{ description: 'Montage', quantity: 1, unit_price: net, tax_rate: 19 }] });
  assert.equal((await shrink(349)).status, 400);

  const second = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 850 })).data.data;
  await send(second.id);
  await remaining(quote, 0);
  const conv = await c.post(`/api/quotes/${quote.id}/convert`);
  assert.equal(conv.status, 200, JSON.stringify(conv.data));
  assert.equal(conv.data.data.subtotal, 0, 'everything has been billed with the deposits');
});

test('a new deposit after a credit note for one tax rate bills no rate beyond its amount', opts, async () => {
  // 1,000 at 19 % and 200 at 7 %. Billed 500 and 100, the 100 credited: 500 and 200 are open
  const quote = await newQuote(MIXED);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 600 })).data.data;
  await send(dep.id);
  const credit = await creditFor(dep.id);
  const items = credit.items.filter((it) => it.tax_rate === 7);
  assert.equal((await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items })).data.data.subtotal, 100);
  await send(credit.id);
  await remaining(quote, 700);

  // 350 of the 700: 250 and 100. Then the other half
  for (let i = 0; i < 2; i++) {
    const next = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 350 })).data.data;
    assert.deepEqual(next.items.map((it) => [it.tax_rate, it.line_total]), [[19, 250], [7, 100]]);
    await send(next.id);
  }
  const conv = (await c.post(`/api/quotes/${quote.id}/convert`)).data.data;
  assert.deepEqual([conv.subtotal, conv.tax_total, conv.total], [0, 0, 0]);
});

test('a credit note that no longer frees its amount is refused, a draft can always be changed', opts, async () => {
  const quote = await newQuote([{ description: 'Leistung', quantity: 1, unit_price: 1000, tax_rate: 19 }]);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 1000 })).data.data;
  await send(dep.id);
  const credit = await creditFor(dep.id);
  await send(credit.id);
  const second = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 1000 })).data.data;
  for (const change of [{ currency: 'USD', exchange_rate: 0.9 }, { tax_mode: 'reverse_charge' }]) {
    const res = await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items: credit.items, ...change });
    assert.equal(res.status, 409, JSON.stringify(res.data));
  }
  assert.equal((await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items: credit.items, notes: 'x' })).status, 200);

  // The second deposit is raised beyond the quote. Its credit note in draft frees nothing, so changing it makes nothing worse
  assert.equal((await c.put(`/api/invoices/${second.id}`, { client_id: client.id, items: [{ ...second.items[0], unit_price: 1200 }] })).status, 200);
  await send(second.id);
  const draft = await creditFor(second.id);
  const lower = await c.put(`/api/invoices/${draft.id}`, { client_id: client.id, items: draft.items.map((it) => ({ ...it, unit_price: 100 })) });
  assert.equal(lower.status, 200, JSON.stringify(lower.data));
  assert.equal((await c.post(`/api/invoices/${draft.id}/status`, { status: 'cancelled' })).status, 200);
});

test('a deposit counts with its billed amount, even if its unit price had more than two decimals', opts, async () => {
  const quote = await newQuote([{ description: 'Leistung', quantity: 1, unit_price: 1000, tax_rate: 19 }]);
  const dep = (await c.post(`/api/quotes/${quote.id}/deposit`, { amount: 100 })).data.data;
  const edited = await c.put(`/api/invoices/${dep.id}`, { client_id: client.id, items: [{ description: 'Teile', quantity: 1000, unit_price: 0.125, tax_rate: 19 }] });
  assert.equal(edited.data.data.subtotal, 125);
  await remaining(quote, 875);
  await send(dep.id);
  assert.equal((await c.post(`/api/quotes/${quote.id}/convert`)).data.data.subtotal, 875);
});

test('a credit note in another currency or tax mode than its deposit stops the deduction', opts, async () => {
  for (const change of [{ currency: 'USD', exchange_rate: 0.9 }, { tax_mode: 'reverse_charge' }]) {
    const { quote, dep } = await sentDeposit();
    const credit = await creditFor(dep.id);
    const put = await c.put(`/api/invoices/${credit.id}`, { client_id: client.id, items: credit.items.map((it) => ({ ...it, unit_price: 100 })), ...change });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    await send(credit.id);
    const fin = await draftInvoice();
    assert.equal(await offered(fin.id, dep.id), false);
    for (const [r, status] of [[await c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [dep.id] }), 400], [await c.post(`/api/quotes/${quote.id}/convert`), 409]]) {
      assert.equal(r.status, status, JSON.stringify(r.data));
      assert.ok(r.data.error.startsWith(`Die Gutschrift ${credit.number} hat eine andere`), r.data.error);
    }
  }
});

test('a cancelled credit note stays cancelled if the deposit has got another one', opts, async () => {
  const { dep } = await sentDeposit();
  const first = await creditFor(dep.id);
  await send(first.id);
  assert.equal((await c.post(`/api/invoices/${first.id}/status`, { status: 'cancelled' })).status, 200);
  const second = await creditFor(dep.id);
  const back = await c.post(`/api/invoices/${first.id}/status`, { status: 'sent' });
  assert.equal(back.status, 409, JSON.stringify(back.data));
  assert.ok(back.data.error.includes(second.number));
});

test('credit note and application at the same moment: only one of them succeeds', opts, async () => {
  for (let i = 0; i < 6; i++) {
    const { quote, dep } = await sentDeposit();
    const fin = await draftInvoice();
    const other = i % 2
      ? () => c.post(`/api/quotes/${quote.id}/convert`)
      : () => c.post(`/api/invoices/${fin.id}/apply-deposits`, { deposit_ids: [dep.id] });
    const [credit] = await Promise.all([c.post(`/api/invoices/${dep.id}/credit`), other()]);
    const applied = !!(await detail(dep.id)).deposit_applied_to;
    assert.equal(credit.status, applied ? 409 : 201, `${i}: ${JSON.stringify(credit.data)}`);
  }
});

test('period lock ⇒ 423, quote of another company ⇒ 404, viewer ⇒ 403', opts, async () => {
  const quote = await newQuote([{ description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 }]);
  // Lock until today as the server sees it (business date), load only after startApp()
  const today = require('../../src/utils').businessToday();

  assert.equal((await c.put('/api/settings/company', { lock_date: today })).status, 200);
  try {
    assert.equal((await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 10 })).status, 423);
  } finally {
    await c.put('/api/settings/company', { lock_date: '', lock_note: '', lock_reason: 'Testende' });
  }
  const dep = await c.post(`/api/quotes/${quote.id}/deposit`, { percent: 10 });
  assert.equal(dep.status, 201);
  await send(dep.data.data.id);

  await seedUser({ email: 'fremd-anzahlung@test.de', companyName: 'Fremd GmbH' });
  const other = app.client();
  await other.login('fremd-anzahlung@test.de');
  assert.equal((await other.post(`/api/quotes/${quote.id}/deposit`, { percent: 10 })).status, 404);
  const otherClient = (await other.post('/api/clients', { name: 'Fremdkunde' })).data.data;
  const otherInv = (await other.post('/api/invoices', { client_id: otherClient.id, items: [{ description: 'x', quantity: 1, unit_price: 10, tax_rate: 19 }] })).data.data;
  const cross = await other.post(`/api/invoices/${otherInv.id}/apply-deposits`, { deposit_ids: [dep.data.data.id] });
  assert.equal(cross.status, 400, 'a deposit of another company cannot be deducted');
  assert.equal((await other.post(`/api/invoices/${dep.data.data.id}/apply-deposits`, { deposit_ids: [dep.data.data.id] })).status, 404);

  const viewer = app.client();
  await viewer.login('anzahlung-viewer@test.de');
  assert.equal((await viewer.get(`/api/quotes/${quote.id}`)).status, 200);
  assert.equal((await viewer.post(`/api/quotes/${quote.id}/deposit`, { percent: 10 })).status, 403);
  assert.equal((await viewer.post(`/api/invoices/${dep.data.data.id}/apply-deposits`, { deposit_ids: [1] })).status, 403);
});

test('GoBD: hash chain and archive stay valid, the deduction is archived', opts, async () => {
  const verify = await c.get('/api/audit/verify?deep=1');
  assert.equal(verify.status, 200);
  assert.equal(verify.data.data.ok, true, JSON.stringify(verify.data.data));
  const log = await c.get('/api/audit?limit=500');
  assert.equal(log.status, 200);
  assert.ok(JSON.stringify(log.data).includes('angerechnet'), 'the deduction is logged');
});
