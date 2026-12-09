'use strict';

/**
 * E2E: „Heute“ ist das Datum in der Geschäftszeitzone (BELEGBAUM_TIMEZONE), nicht das UTC-Datum von Server bzw. DB.
 * Die Zeitzone Pacific/Kiritimati (UTC+14) liegt täglich zehn Stunden lang (ab 10:00 UTC) einen Tag vor UTC –
 * in diesem Fenster schlugen die alten Stellen (toISOString(), CURRENT_DATE) fehl; sonst sind beide Daten gleich.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const TZ = 'Pacific/Kiritimati';

let app;
let a;
let clientId;
let utils;
let today;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_TIMEZONE: TZ });
  utils = require('../../src/utils');
  today = utils.businessToday();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'datum@test.de', companyName: 'Datum GmbH' });
  a = app.client();
  await a.login('datum@test.de');
  clientId = (await a.post('/api/clients', { name: 'Kunde', email: 'kunde@test.de' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

const item = { description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 };

test('Zeitzone kommt aus BELEGBAUM_TIMEZONE; Tippfehler ⇒ Startwarnung', opts, async () => {
  assert.equal(utils.BUSINESS_TZ, TZ);
  assert.equal(today, utils.businessToday(new Date(), TZ));
  const { startupWarnings } = require('../../src/securityChecks');
  assert.ok(!(await startupWarnings()).some((w) => w.startsWith('BELEGBAUM_TIMEZONE')));
  process.env.BELEGBAUM_TIMEZONE = 'Europe/Berlni';
  try {
    assert.ok((await startupWarnings()).some((w) => w.startsWith('BELEGBAUM_TIMEZONE') && w.includes('Europe/Berlni')));
  } finally {
    process.env.BELEGBAUM_TIMEZONE = TZ;
  }
});

test('Vorgabedaten neuer Belege, Zahlungen, Ausgaben und Zeiten = Geschäftsdatum', opts, async () => {
  const inv = (await a.post('/api/invoices', { client_id: clientId, status: 'sent', items: [item] })).data.data;
  assert.equal(String(inv.invoice_date).slice(0, 10), today, 'Rechnungsdatum');
  assert.match(inv.number, new RegExp(`^RE-${today.slice(0, 4)}-`), 'Nummern-Muster {YYYY} nach Geschäftsdatum');

  const quote = (await a.post('/api/quotes', { client_id: clientId, items: [item] })).data.data;
  assert.equal(String(quote.quote_date).slice(0, 10), today, 'Angebotsdatum');

  const { payment_id } = (await a.post('/api/payments', { client_id: clientId, invoice_id: inv.id, amount: 10 })).data.data;
  const pay = (await a.get(`/api/payments/${payment_id}`)).data.data;
  assert.equal(String(pay.payment_date).slice(0, 10), today, 'Zahlungsdatum');

  const exp = (await a.post('/api/expenses', { vendor: 'Lieferant', amount: 5 })).data.data;
  assert.equal(String(exp.expense_date).slice(0, 10), today, 'Ausgabedatum');

  const conv = (await a.post(`/api/quotes/${quote.id}/convert`, {})).data.data;
  assert.equal(String(conv.invoice_date).slice(0, 10), today, 'Umwandlung Angebot → Rechnung');
});

test('Überfällig, Mahnlauf und Altersstruktur rechnen gegen das Geschäftsdatum', opts, async () => {
  const yesterday = utils.addDays(today, -1);
  const inv = (
    await a.post('/api/invoices', { client_id: clientId, invoice_date: utils.addDays(today, -30), due_date: yesterday, status: 'sent', items: [item] })
  ).data.data;
  const dueToday = (
    await a.post('/api/invoices', { client_id: clientId, invoice_date: utils.addDays(today, -30), due_date: today, status: 'sent', items: [item] })
  ).data.data;

  assert.equal((await a.get(`/api/invoices/${inv.id}`)).data.data.effective_status, 'overdue');
  assert.notEqual((await a.get(`/api/invoices/${dueToday.id}`)).data.data.effective_status, 'overdue', 'heute fällig ist noch nicht überfällig');

  const aged = (await a.get('/api/reports/aged-receivables')).data.data;
  const row = aged.rows.find((r) => r.id === inv.id);
  assert.equal(row.days_overdue, 1);
  assert.equal(row.bucket, 'd1_30');
  assert.equal(aged.rows.find((r) => r.id === dueToday.id).bucket, 'current');

  // Mahnstufe 1 ab einem Tag Verzug, damit die Vorschau die Rechnung von gestern erfasst
  assert.equal((await a.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 1, fee: 0 }] })).status, 200);
  const preview = (await a.get('/api/dunning/preview')).data.data;
  const hit = preview.find((p) => p.invoice.id === inv.id);
  assert.ok(hit, 'gestern fällige Rechnung ist mahnfähig');
  assert.equal(hit.days_overdue, 1);
  assert.ok(!preview.some((p) => p.invoice.id === dueToday.id), 'heute fällige Rechnung nicht');
});

test('Periodensperre bis heute sperrt Belege ohne Datum (Vorgabe = Geschäftsdatum)', opts, async () => {
  assert.equal((await a.put('/api/settings/company', { lock_date: today })).status, 200);
  try {
    assert.equal((await a.post('/api/invoices', { client_id: clientId, items: [item] })).status, 423);
    assert.equal((await a.post('/api/payments', { client_id: clientId, amount: 1 })).status, 423);
  } finally {
    await a.put('/api/settings/company', { lock_date: '', lock_note: '', lock_reason: 'Testende' });
  }
});
