'use strict';

/**
 * E2E: Report-Builder-Datenquelle „Rechnungspositionen“ – Umsatz je Produkt/Steuersatz, Belegrabatt anteilig
 * (Summe je Rechnung = Rechnungsnetto), Positionsrabatt, Fremdwährung, Gutschrift negativ, Anzahlungsabzug
 * unrabattiert, Entwürfe ausgeschlossen, Mandantentrennung, Beschriftungen DE/EN.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const RUN = '/api/reports/builder/run';

let app;
let a;
const ids = {};
const near = (x, y, msg) => assert.ok(Math.abs(Number(x) - Number(y)) < 0.011, `${msg || ''}: erwartet ${y}, erhalten ${x}`);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'items-a@test.de', companyName: 'Positionen A' });
  await seedUser({ email: 'items-b@test.de', companyName: 'Positionen B' });
  a = app.client();
  await a.login('items-a@test.de');
  const b = app.client();
  await b.login('items-b@test.de');

  const client = (await a.post('/api/clients', { name: 'Kunde' })).data.data.id;
  const product = async (name, price, tax) => (await a.post('/api/products', { name, price, tax_rate: tax })).data.data.id;
  ids.beratung = await product('Beratung', 100, 19);
  ids.hosting = await product('Hosting', 20, 7);
  const post = async (body) => (await a.post('/api/invoices', { client_id: client, status: 'sent', ...body })).data.data;
  const sent = (id) => a.post(`/api/invoices/${id}/status`, { status: 'sent' });

  // A: 10 % Belegrabatt auf 200 + 60 + 50 = 310 ⇒ Netto 279 (180 / 54 / 45)
  ids.a = await post({
    discount: 10,
    items: [
      { product_id: ids.beratung, description: 'Beratung', quantity: 2, unit_price: 100, tax_rate: 19 },
      { product_id: ids.hosting, description: 'Hosting', quantity: 3, unit_price: 20, tax_rate: 7 },
      { description: 'Fahrtkosten', quantity: 1, unit_price: 50, tax_rate: 0 },
    ],
  });
  // B: USD zum Kurs 0,5, Positionsrabatt 10 % ⇒ 90 USD = 45 EUR
  ids.b = await post({ currency: 'USD', exchange_rate: 0.5, items: [{ product_id: ids.beratung, description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19, discount: 10 }] });
  // Gutschrift über eine Hosting-Position ⇒ −20
  const small = await post({ items: [{ product_id: ids.hosting, description: 'Hosting', quantity: 1, unit_price: 20, tax_rate: 7 }] });
  ids.small = small;
  ids.credit = (await a.post(`/api/invoices/${small.id}/credit`, {})).data.data;
  await sent(ids.credit.id);
  // Entwurf zählt standardmäßig nicht
  ids.draft = await post({ status: 'draft', items: [{ product_id: ids.beratung, description: 'Beratung', quantity: 5, unit_price: 100, tax_rate: 19 }] });
  // Angebot 1000 mit 10 % Rabatt, 50 % Anzahlung (Netto 450) ⇒ Schlussrechnung 1000 − 100 Rabatt − 450 Abzug = 450
  const quote = (await a.post('/api/quotes', { client_id: client, discount: 10, items: [{ product_id: ids.beratung, description: 'Projekt', quantity: 10, unit_price: 100, tax_rate: 19 }] })).data.data;
  ids.deposit = (await a.post(`/api/quotes/${quote.id}/deposit`, { percent: 50 })).data.data;
  await sent(ids.deposit.id);
  ids.final = (await a.post(`/api/quotes/${quote.id}/convert`)).data.data;
  await sent(ids.final.id);

  // Firma B darf nicht mitzählen
  const kb = (await b.post('/api/clients', { name: 'KB' })).data.data.id;
  await b.post('/api/invoices', { client_id: kb, status: 'sent', items: [{ description: 'Beratung', quantity: 1, unit_price: 9999, tax_rate: 19 }] });
});

test.after(async () => {
  if (app) await app.close();
});

/** Ergebnis wie eine Liste: `data` = Zeilen, daneben `columns`/`totals`. */
const run = async (definition, client = a) => {
  const res = await client.post(RUN, { definition });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { ...res.data, rows: res.data.data };
};

test('Summe „Netto“ je Rechnung = Rechnungsnetto (Belegrabatt anteilig, Anzahlungsabzug unrabattiert, Gutschrift negativ)', opts, async () => {
  const r = await run({ entity: 'invoice_items', group_by: ['invoice_number'], metrics: [{ fn: 'sum', field: 'net' }, { fn: 'sum', field: 'tax' }], from: '2000-01-01' });
  const byNumber = Object.fromEntries(r.rows.map((x) => [x.invoice_number, x]));
  for (const inv of [ids.a, ids.b, ids.small, ids.credit, ids.deposit, ids.final]) {
    const full = (await a.get(`/api/invoices/${inv.id}`)).data.data;
    const sign = full.invoice_type === 'credit' ? -1 : 1;
    const expectedNet = sign * (full.subtotal - full.discount_total) * full.exchange_rate;
    near(byNumber[full.number].sum_net, expectedNet, `Netto ${full.number}`);
    near(byNumber[full.number].sum_tax, sign * full.tax_total * full.exchange_rate, `USt ${full.number}`);
  }
  assert.ok(!(ids.draft.number in byNumber), 'Entwurf ausgeschlossen');
  near(byNumber[ids.final.number].sum_net, 450, 'Schlussrechnung: 900 nach Rabatt − 450 Anzahlung');
});

test('Umsatz je Produkt und Steuersatz, Menge mit Vorzeichen', opts, async () => {
  const r = await run({ entity: 'invoice_items', group_by: ['product_name'], metrics: [{ fn: 'sum', field: 'net' }, { fn: 'sum', field: 'quantity' }], from: '2000-01-01' });
  const by = Object.fromEntries(r.rows.map((x) => [x.product_name == null ? '(ohne)' : x.product_name, x]));
  // Beratung: A 180 + B 45 + Schlussrechnung 900 (10 × 100 − 10 %) = 1125; Menge 2 + 1 + 10
  near(by.Beratung.sum_net, 1125, 'Beratung');
  near(by.Beratung.sum_quantity, 13, 'Menge Beratung');
  // Hosting: A 54 + Rechnung 20 − Gutschrift 20
  near(by.Hosting.sum_net, 54, 'Hosting');
  near(by.Hosting.sum_quantity, 3, 'Menge Hosting (Gutschrift negativ)');
  // Ohne Produkt: Fahrtkosten 45, Anzahlungsrechnung 450, Abzugszeile −450
  near(by['(ohne)'].sum_net, 45, 'ohne Produkt');
  near(r.totals.sum_net, 1125 + 54 + 45, 'Gesamtsumme');

  const t = await run({ entity: 'invoice_items', group_by: ['tax_rate'], metrics: [{ fn: 'sum', field: 'net' }], from: '2000-01-01' });
  assert.deepEqual(t.rows.map((x) => x.tax_rate), ['0', '19', '7'], 'Steuersätze als Text gruppiert');

  const ded = await run({ entity: 'invoice_items', filters: [{ field: 'deposit_deduction', op: 'eq', value: true }], metrics: [{ fn: 'sum', field: 'net' }, { fn: 'count' }], from: '2000-01-01' });
  near(ded.rows[0].sum_net, -450, 'Anzahlungsabzug');
  assert.equal(Number(ded.rows[0].count), 1);
});

test('Einzelansicht, Entwürfe auf Wunsch, Beschriftungen DE/EN', opts, async () => {
  const detail = await run({ entity: 'invoice_items', from: '2000-01-01', exclude_drafts: false });
  assert.deepEqual(detail.columns.map((c) => c.key), ['invoice_date', 'invoice_number', 'client_name', 'product_name', 'description', 'quantity', 'net']);
  assert.ok(detail.rows.some((x) => x.invoice_number === ids.draft.number), 'Entwurf mit exclude_drafts=false');

  const de = (await a.get('/api/reports/builder/meta')).data.data;
  assert.equal(de.entities.invoice_items.label, 'Rechnungspositionen');
  assert.equal(de.entities.invoice_items.default_metric, 'net');
  // Beschriftungen folgen users.locale
  assert.equal((await a.put('/api/settings/profile', { locale: 'en' })).status, 200);
  try {
    const en = (await a.get('/api/reports/builder/meta')).data.data;
    assert.equal(en.entities.invoice_items.label, 'Invoice line items');
    assert.equal(en.entities.invoice_items.fields.find((f) => f.key === 'product_name').label, 'Product');
  } finally {
    await a.put('/api/settings/profile', { locale: 'de' });
  }

  const csv = await a.request('POST', `${RUN}?format=csv`, { body: { definition: { entity: 'invoice_items', group_by: ['product_name'], metrics: [{ fn: 'sum', field: 'net' }], from: '2000-01-01' } } });
  assert.equal(csv.status, 200);
  assert.match(String(csv.data), /Produkt/);
});
