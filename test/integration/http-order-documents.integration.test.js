'use strict';

/**
 * E2E: order confirmations and delivery notes – source rules, number ranges, partial deliveries across quote and invoice,
 * no prices on delivery notes, stock, status, period lock, rights, tenant separation, archive and PDF.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const YEAR = new Date().getFullYear();

let app;
let db;
let c;
let company;
let client;
let product;

/** Text of a pdfkit PDF: unpack the streams, decode the hex strings. */
function pdfText(buf) {
  const parts = [];
  for (const m of buf.toString('latin1').matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    try {
      parts.push(zlib.inflateSync(buf.subarray(start, buf.indexOf('endstream', start))).toString('latin1'));
    } catch (_) {
      /* not a Flate stream */
    }
  }
  return [...parts.join('\n').matchAll(/\[([^\]]*)\] TJ/g)]
    .map((x) => [...x[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''))
    .join('\n');
}

const ITEMS = () => [
  { product_id: product.id, description: 'Regal', quantity: 10, unit_price: 77.5, tax_rate: 19 },
  { description: 'Montage', quantity: 1.5, unit_price: 60, tax_rate: 19 },
];
async function quote(extra = {}, status = 'approved') {
  const q = (await c.post('/api/quotes', { client_id: client.id, items: ITEMS(), notes: 'Preis 77,50 je Regal', ...extra })).data.data;
  if (status) assert.equal((await c.post(`/api/quotes/${q.id}/status`, { status })).status, 200);
  return q;
}
async function invoice(extra = {}) {
  const res = await c.post('/api/invoices', { client_id: client.id, items: ITEMS(), ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
}
const note = (body) => c.post('/api/delivery-notes', body);
const stock = async () => Number((await db.get('SELECT stock_quantity FROM products WHERE id=?', product.id)).stock_quantity);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'auftrag@test.de', companyName: 'Auftrag GmbH' })).company;
  c = app.client();
  await c.login('auftrag@test.de');
  client = (await c.post('/api/clients', { name: 'Lager AG', address1: 'Hauptweg 1', city: 'Berlin' })).data.data;
  product = (await c.post('/api/products', { name: 'Regal', price: 77.5, tax_rate: 19, track_stock: true, stock_quantity: 100 })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('order confirmation: copy of an accepted quote, one per quote, own number range', opts, async () => {
  const open = await quote({}, null);
  assert.equal((await c.post('/api/order-confirmations', { quote_id: open.id })).status, 409);

  const q = await quote({ discount: 10, terms: '14 Tage netto', po_number: 'B-7' });
  const res = await c.post('/api/order-confirmations', { quote_id: q.id });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const ab = res.data.data;
  assert.equal(ab.number, `AB-${YEAR}-0001`);
  assert.equal(ab.status, 'draft');
  assert.deepEqual([ab.subtotal, ab.discount_total, ab.tax_total, ab.total], [q.subtotal, q.discount_total, q.tax_total, q.total]);
  assert.deepEqual([ab.terms, ab.po_number, ab.source_number, ab.items.length], ['14 Tage netto', 'B-7', q.number, 2]);
  assert.equal(ab.items[0].unit_price, 77.5);

  const again = await c.post('/api/order-confirmations', { quote_id: q.id });
  assert.equal(again.status, 409);
  assert.match(again.data.error, new RegExp(ab.number));
  assert.equal((await c.put(`/api/order-confirmations/${ab.id}`, { items: [{ id: ab.items[0].id, quantity: 1 }] })).status, 400, 'items are fixed');
  assert.equal((await c.post('/api/order-confirmations', { invoice_id: 1 })).status, 400);

  const text = pdfText((await c.get(`/api/order-confirmations/${ab.id}/pdf`, { raw: true })).data);
  assert.match(text, /Auftragsbest\xe4tigung/);
  assert.match(text, /ENTWURF/);
  assert.match(text, /keine Rechnung/);
  assert.match(text, /77,50/);

  assert.equal((await c.post(`/api/order-confirmations/${ab.id}/status`, { status: 'issued' })).status, 200);
  assert.equal((await c.post(`/api/order-confirmations/${ab.id}/status`, { status: 'cancelled' })).status, 200);
  const next = await c.post('/api/order-confirmations', { quote_id: q.id });
  assert.equal(next.data.data.number, `AB-${YEAR}-0002`, 'after a cancellation a new one is possible');
});

test('delivery note: no prices in API, database, archive and PDF; the stock falls once, with the invoice', opts, async () => {
  const before = await stock();
  const q = await quote();
  const ls = (await note({ quote_id: q.id })).data.data;
  assert.match(ls.number, /^LS-\d{4}-\d{4}$/);
  assert.equal(await stock(), before, 'the delivery note leaves the stock alone');
  for (const [name, value] of [['document', ls], ['item', ls.items[0]], ['row', (await c.get('/api/delivery-notes')).data.data[0]]]) {
    for (const f of ['total', 'unit_price', 'line_total', 'subtotal', 'tax_rate', 'terms']) assert.ok(!(f in value), `${name}.${f}`);
  }
  assert.equal(ls.notes, '', 'notes of the quote can name prices');
  const row = await db.get('SELECT total, subtotal FROM order_documents WHERE id=?', ls.id);
  assert.deepEqual([row.total, row.subtotal], [null, null]);

  const address = 'Baustelle Nord\nTor 3';
  assert.equal((await c.put(`/api/delivery-notes/${ls.id}`, { delivery_address: address, delivery_date: '2026-12-30' })).status, 200);
  assert.equal((await c.post(`/api/delivery-notes/${ls.id}/status`, { status: 'issued' })).status, 200);
  const text = pdfText((await c.get(`/api/delivery-notes/${ls.id}/pdf`, { raw: true })).data);
  for (const part of [/Lieferschein/, /Tor 3/, /30\.12\.2026/, /Ware erhalten/, /1,5/]) assert.match(text, part);
  for (const part of [/77,50/, /MwSt/, /Gesamt/, /ENTWURF/, /Hauptweg/]) assert.doesNotMatch(text, part);
  const archived = await db.get("SELECT content::text AS content, pdf FROM archive_documents WHERE entity='delivery_note' AND entity_id=? ORDER BY version DESC LIMIT 1", ls.id);
  assert.doesNotMatch(archived.content, /77\.5|unit_price/);
  assert.match(pdfText(archived.pdf), /Tor 3/);

  await c.post(`/api/quotes/${q.id}/convert`);
  assert.equal(await stock(), before - 10, 'only the invoice takes the goods out of the stock');
});

test('partial deliveries: the next note takes the rest, across quote and invoice', opts, async () => {
  const q = await quote();
  const first = (await note({ quote_id: q.id })).data.data;
  assert.deepEqual(first.items.map((i) => i.quantity), [10, 1.5]);
  const put = await c.put(`/api/delivery-notes/${first.id}`, { items: [{ id: first.items[0].id, quantity: 4 }, { id: first.items[1].id, quantity: 0 }] });
  assert.equal(put.status, 200);
  assert.deepEqual(put.data.data.items.map((i) => i.quantity), [4, 0]);

  const inv = (await c.post(`/api/quotes/${q.id}/convert`)).data.data;
  const second = (await note({ invoice_id: inv.id })).data.data;
  assert.deepEqual(second.items.map((i) => [i.description, i.quantity]), [['Regal', 6], ['Montage', 1.5]]);
  assert.equal(second.source_number, inv.number);
  assert.equal((await note({ invoice_id: inv.id })).status, 409, 'everything is on delivery notes');
  assert.equal((await note({ quote_id: q.id })).status, 409);

  // Both sides show both documents
  for (const url of [`/api/quotes/${q.id}`, `/api/invoices/${inv.id}`]) {
    assert.deepEqual((await c.get(url)).data.data.order_documents.map((x) => x.id), [first.id, second.id], url);
  }
  assert.equal((await c.del(`/api/delivery-notes/${second.id}`)).status, 200);
  assert.deepEqual((await note({ quote_id: q.id })).data.data.items.map((i) => i.quantity), [6, 1.5], 'a deleted draft frees its quantities');
});

test('the rest stays right when the quote is deleted or the text of an item is changed', opts, async () => {
  const q = await quote();
  const ls = (await note({ quote_id: q.id })).data.data;
  await c.put(`/api/delivery-notes/${ls.id}`, { items: [{ id: ls.items[0].id, quantity: 4 }, { id: ls.items[1].id, quantity: 0 }] });
  const inv = (await c.post(`/api/quotes/${q.id}/convert`)).data.data;
  assert.equal((await c.del(`/api/quotes/${q.id}`)).status, 200);
  assert.deepEqual((await c.get(`/api/invoices/${inv.id}`)).data.data.order_documents.map((x) => x.id), [ls.id]);

  const [shelf, work] = ITEMS();
  const items = [{ ...shelf, description: 'Regal, weiß' }, { ...shelf, description: 'Regal, schwarz', quantity: 3 }, work];
  const put = await c.put(`/api/invoices/${inv.id}`, { client_id: client.id, items });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const next = (await note({ invoice_id: inv.id })).data.data;
  assert.deepEqual(next.items.map((i) => [i.description, i.quantity]), [['Regal, weiß', 6], ['Regal, schwarz', 3], ['Montage', 1.5]]);
});

test('two notes at the same moment do not deliver the same goods twice', opts, async () => {
  const inv = await invoice();
  const answers = await Promise.all([note({ invoice_id: inv.id }), note({ invoice_id: inv.id }), note({ invoice_id: inv.id })]);
  assert.deepEqual(answers.map((r) => r.status).sort(), [201, 409, 409]);
});

test('sources that cannot be delivered', opts, async () => {
  assert.equal((await note({})).status, 400);
  const inv = await invoice({ status: 'sent' });
  assert.equal((await note({ invoice_id: inv.id, quote_id: 1 })).status, 400);
  const credit = (await c.post(`/api/invoices/${inv.id}/credit`)).data.data;
  assert.equal((await note({ invoice_id: credit.id })).status, 409);
  await c.del(`/api/invoices/${credit.id}`);
  await c.post(`/api/invoices/${inv.id}/status`, { status: 'cancelled' });
  assert.equal((await note({ invoice_id: inv.id })).status, 409);
  const discountOnly = await invoice({ items: [{ description: 'Nachlass', quantity: -1, unit_price: 5, tax_rate: 19 }] });
  assert.equal((await note({ invoice_id: discountOnly.id })).status, 400);
  const negativePrice = { description: 'Treuerabatt', quantity: 1, unit_price: -5, tax_rate: 19 };
  assert.equal((await note({ invoice_id: (await invoice({ items: [negativePrice] })).id })).status, 400);
  const mixed = (await note({ invoice_id: (await invoice({ items: [...ITEMS(), negativePrice] })).id })).data.data;
  assert.deepEqual(mixed.items.map((i) => i.description), ['Regal', 'Montage']);
  assert.equal((await note({ invoice_id: 999999 })).status, 404);
});

test('drafts can be changed, issued documents only cancelled; the conflict check applies', opts, async () => {
  const ls = (await note({ invoice_id: (await invoice()).id })).data.data;
  const url = `/api/delivery-notes/${ls.id}`;
  const [item] = ls.items;
  for (const body of [
    { items: [{ id: item.id, quantity: -1 }] }, { items: [{ id: item.id, quantity: '' }] }, { items: [{ id: item.id, quantity: 'x' }] },
    { items: [{ id: 999999, quantity: 1 }] }, { items: 'x' }, { document_date: '' }, { delivery_date: '2026-02-31' }, { notes: 5 }, { notes: 'x'.repeat(5001) },
  ]) assert.equal((await c.put(url, body)).status, 400, JSON.stringify(body).slice(0, 80));

  const changed = (await c.put(url, { items: [{ id: item.id, quantity: 2 }], expected_updated_at: ls.updated_at })).data.data;
  assert.notEqual(changed.updated_at, ls.updated_at, 'a new quantity is a new state');
  const stale = await c.put(url, { notes: 'x', expected_updated_at: ls.updated_at });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.current.id, ls.id);
  assert.ok(!('total' in stale.data.current));
  assert.equal((await c.post(`${url}/status`, { status: 'issued', expected_updated_at: ls.updated_at })).status, 409, 'nobody issues what they have not seen');
  const staleDelete = await c.del(url, { body: { expected_updated_at: ls.updated_at } });
  assert.equal(staleDelete.status, 409);

  await c.put(url, { items: ls.items.map((i) => ({ id: i.id, quantity: 0 })) });
  assert.equal((await c.post(`${url}/status`, { status: 'issued' })).status, 400, 'nothing to deliver');
  await c.put(url, { items: [{ id: item.id, quantity: 2 }] });
  assert.equal((await c.post(`${url}/status`, { status: 'cancelled' })).status, 409, 'a draft is deleted, not cancelled');
  assert.equal((await c.post(`${url}/status`, { status: 'issued' })).status, 200);
  assert.equal((await c.put(url, { notes: 'x' })).status, 409);
  assert.equal((await c.del(url)).status, 409);
  assert.equal((await c.post(`${url}/status`, { status: 'draft' })).status, 400);
  assert.equal((await c.post(`${url}/status`, { status: 'cancelled' })).status, 200);
  assert.equal((await c.post(`${url}/status`, { status: 'issued' })).status, 409);
});

test('rights: module of the document type, plus the read right for the source; no access from another company', opts, async () => {
  const q = await quote();
  const ab = (await c.post('/api/order-confirmations', { quote_id: q.id })).data.data;
  const ls = (await note({ quote_id: q.id })).data.data;
  const as = async (email, role, permissions) => {
    const { user } = await seedUser({ email, companyId: company.id, role });
    if (permissions) await db.run('UPDATE company_users SET permissions=? WHERE user_id=? AND company_id=?', JSON.stringify(permissions), user.id, company.id);
    const x = app.client();
    await x.login(email);
    return x;
  };
  const viewer = await as('auftrag-viewer@test.de', 'viewer');
  assert.equal((await viewer.get(`/api/delivery-notes/${ls.id}`)).status, 200);
  assert.equal((await viewer.post('/api/delivery-notes', { quote_id: q.id })).status, 403);
  assert.equal((await viewer.post(`/api/order-confirmations/${ab.id}/status`, { status: 'issued' })).status, 403);

  const noQuotes = await as('auftrag-lager@test.de', 'member', { quotes: 'none' });
  assert.equal((await noQuotes.get(`/api/order-confirmations/${ab.id}`)).status, 403);
  assert.equal((await noQuotes.post('/api/delivery-notes', { quote_id: q.id })).status, 403);
  const found = (await noQuotes.get('/api/search?q=Lager')).data.data.results;
  assert.ok(found.delivery_notes.length && !('order_confirmations' in found));
  assert.equal((await noQuotes.get(`/api/audit/archive/order_confirmation/${ab.id}`)).status, 403);
  assert.equal((await noQuotes.get(`/api/audit/archive/delivery_note/${ls.id}`)).status, 200);
  const inv = (await c.post(`/api/quotes/${q.id}/convert`)).data.data;
  assert.deepEqual((await noQuotes.get(`/api/invoices/${inv.id}`)).data.data.order_documents.map((x) => x.kind), ['delivery_note']);

  await seedUser({ email: 'fremd-auftrag@test.de', companyName: 'Fremd GmbH' });
  const other = app.client();
  await other.login('fremd-auftrag@test.de');
  assert.equal((await other.get(`/api/delivery-notes/${ls.id}`)).status, 404);
  assert.equal((await other.get(`/api/delivery-notes/${ls.id}/pdf`)).status, 404);
  assert.equal((await other.put(`/api/delivery-notes/${ls.id}`, { notes: 'x' })).status, 404);
  assert.equal((await other.del(`/api/order-confirmations/${ab.id}`)).status, 404);
  assert.equal((await other.post('/api/delivery-notes', { quote_id: q.id })).status, 404);
  assert.equal((await other.post('/api/delivery-notes', { invoice_id: inv.id })).status, 404);
  assert.equal((await other.get('/api/delivery-notes')).data.data.length, 0);
});

test('a client with a delivery note cannot be deleted; the note survives its deleted draft invoice', opts, async () => {
  const guest = (await c.post('/api/clients', { name: 'Laufkundschaft' })).data.data;
  const inv = await invoice({ client_id: guest.id });
  const ls = (await note({ invoice_id: inv.id })).data.data;
  assert.equal((await c.del(`/api/invoices/${inv.id}`)).status, 200);
  const kept = (await c.get(`/api/delivery-notes/${ls.id}`)).data.data;
  assert.deepEqual([kept.invoice_id, kept.source_number], [null, inv.number]);
  assert.equal((await c.del(`/api/clients/${guest.id}`)).status, 409);
});

test('settings: prefix, counter and pattern; a number that is taken is refused without a gap', opts, async () => {
  assert.equal((await c.put('/api/settings/company', { delivery_note_next_number: 0 })).status, 400);
  assert.equal((await c.put('/api/settings/company', { delivery_note_prefix: 'W', delivery_note_number_pattern: '{prefix}{000}', delivery_note_next_number: 41 })).status, 200);
  assert.equal((await note({ invoice_id: (await invoice()).id })).data.data.number, 'W041');
  await c.put('/api/settings/company', { delivery_note_next_number: 41 });
  const inv = await invoice();
  assert.equal((await note({ invoice_id: inv.id })).status, 409);
  await c.put('/api/settings/company', { delivery_note_next_number: 42 });
  assert.equal((await note({ invoice_id: inv.id })).data.data.number, 'W042');
});

test('period lock, deletion note and intact chain', opts, async () => {
  const ls = (await note({ invoice_id: (await invoice()).id })).data.data;
  assert.equal((await c.del(`/api/delivery-notes/${ls.id}`)).status, 200);
  const last = await db.get("SELECT status FROM archive_documents WHERE entity='delivery_note' AND entity_id=? ORDER BY version DESC LIMIT 1", ls.id);
  assert.equal(last.status, 'deleted');

  const locked = (await note({ invoice_id: (await invoice()).id })).data.data;
  await db.run("UPDATE order_documents SET document_date='2025-01-15' WHERE id=?", locked.id);
  const open = (await note({ invoice_id: (await invoice()).id })).data.data;
  assert.equal((await c.put('/api/settings/company', { lock_date: '2025-01-31' })).status, 200);
  assert.equal((await c.put(`/api/delivery-notes/${locked.id}`, { notes: 'x' })).status, 423);
  assert.equal((await c.post(`/api/delivery-notes/${locked.id}/status`, { status: 'issued' })).status, 423);
  assert.equal((await c.del(`/api/delivery-notes/${locked.id}`)).status, 423);
  assert.equal((await c.put(`/api/delivery-notes/${open.id}`, { document_date: '2025-01-20' })).status, 423, 'not into the locked period either');

  // Neither a left-over draft nor an issued document blocks its order for good
  const today = open.document_date;
  assert.equal((await c.put(`/api/delivery-notes/${locked.id}`, { document_date: today })).status, 200);
  assert.equal((await c.post(`/api/delivery-notes/${locked.id}/status`, { status: 'issued' })).status, 200);
  await db.run("UPDATE order_documents SET document_date='2025-01-15' WHERE id=?", locked.id);
  assert.equal((await c.post(`/api/delivery-notes/${locked.id}/status`, { status: 'cancelled' })).status, 200);

  const verify = (await c.get('/api/audit/verify?deep=1')).data.data;
  assert.equal(verify.ok, true, JSON.stringify(verify));
});
