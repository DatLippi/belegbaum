'use strict';

/**
 * Contract test for the mobile app: the real responses of the API must match the OpenAPI spec from which the
 * app client is generated (envelope `{ data }`, paging fields, dashboard, timer, company list, bulk actions …).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');
const { checkResponse } = require('../helpers/schemaCheck');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let c;
const ids = {};

/** Check a response against the spec; `strict` allows `null` only where the spec allows it. */
function conforms(res, specPath, method, { status = res.status, strict = false } = {}) {
  const errors = checkResponse(specPath, method, status, res.data, { nullTolerant: !strict });
  assert.deepEqual(errors, [], `${method.toUpperCase()} ${specPath} (${status}) differs from the spec:\n${errors.join('\n')}`);
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'vertrag@test.de', companyName: 'Vertrag GmbH' });
  c = app.client();
  await c.login('vertrag@test.de');

  ids.client = (await c.post('/api/clients', { name: 'Vertragskunde', email: 'k@test.de' })).data.data.id;
  const items = [{ description: 'Leistung', quantity: 2, unit_price: 50, tax_rate: 19 }];
  ids.invoice = (await c.post('/api/invoices', { client_id: ids.client, status: 'sent', items })).data.data.id;
  ids.quote = (await c.post('/api/quotes', { client_id: ids.client, items })).data.data.id;
  ids.project = (await c.post('/api/projects', { name: 'Vertragsprojekt', hourly_rate: 80 })).data.data.id;
  ids.task = (await c.post('/api/tasks', { project_id: ids.project, description: 'Aufgabe' })).data.data.id;
  ids.expense = (await c.post('/api/expenses', { vendor: 'Lieferant', amount: 12.5, expense_date: '2026-10-01' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('standard resources: list and single object', opts, async () => {
  // [path, ID, has a single GET]: expenses and tasks have only the list
  const cases = [
    ['/api/clients', ids.client, true],
    ['/api/invoices', ids.invoice, true],
    ['/api/quotes', ids.quote, true],
    ['/api/projects', ids.project, true],
    ['/api/expenses', ids.expense, false],
    ['/api/tasks', ids.task, false],
  ];
  for (const [base, id, hasGetOne] of cases) {
    const list = await c.get(`${base}?limit=10`);
    assert.equal(list.status, 200, base);
    conforms(list, base, 'get');
    assert.ok(list.data.data.length >= 1, `${base}: test record is missing from the list`);
    if (!hasGetOne) continue;
    const one = await c.get(`${base}/${id}`);
    assert.equal(one.status, 200, `${base}/${id}`);
    conforms(one, `${base}/{id}`, 'get');
  }
  // Clients: with a read right for invoices, balances and documents are in the list or single retrieval (fields of the
  // spec)
  const listed = (await c.get('/api/clients')).data.data.find((x) => x.id === ids.client);
  assert.equal(typeof listed.open_balance, 'number');
  assert.equal(listed.invoice_count, 1);
  const detail = (await c.get(`/api/clients/${ids.client}`)).data.data;
  assert.equal(typeof detail.total_invoiced, 'number');
  assert.equal(detail.invoices.length, 1);
  assert.equal(detail.invoices[0].id, ids.invoice);
  assert.ok(Array.isArray(detail.quotes) && Array.isArray(detail.payments));
  // Paging fields: set with limit, without limit the limit is null
  assert.equal((await c.get('/api/clients?limit=1')).data.limit, 1);
  assert.equal((await c.get('/api/clients')).data.limit, null);
  // Expenses: total is the sum, count the number
  const exp = (await c.get('/api/expenses')).data;
  assert.equal(exp.total, 12.5);
  assert.equal(exp.count, 1);
});

test('payments, products, times', opts, async () => {
  const pay = await c.post('/api/payments', { client_id: ids.client, invoice_id: ids.invoice, amount: 10 });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  conforms(pay, '/api/payments', 'post');
  assert.equal(pay.data.data.applied[0].invoice_id, ids.invoice);
  const payments = await c.get('/api/payments?limit=5');
  conforms(payments, '/api/payments', 'get');
  conforms(await c.get(`/api/payments/${payments.data.data[0].id}`), '/api/payments/{id}', 'get');

  const prod = await c.post('/api/products', { name: 'Artikel', unit_price: 9.9, tax_rate: 19 });
  assert.equal(prod.status, 201, JSON.stringify(prod.data));
  conforms(prod, '/api/products', 'post');
  conforms(await c.get('/api/products?limit=5'), '/api/products', 'get');

  const entry = await c.post('/api/time', { project_id: ids.project, minutes: 90, description: 'Arbeit', entry_date: '2026-10-02' });
  assert.equal(entry.status, 201);
  conforms(entry, '/api/time', 'post');
  const times = await c.get('/api/time?limit=5');
  conforms(times, '/api/time', 'get');
  assert.equal(times.data.total_minutes, 90);
  assert.equal(typeof times.data.unbilled, 'number');
});

test('timer: data null without a timer, with seconds while running, stop as a time entry', opts, async () => {
  const none = await c.get('/api/time/timer');
  assert.equal(none.data.data, null);
  conforms(none, '/api/time/timer', 'get', { strict: true });

  const start = await c.post('/api/time/timer/start', { project_id: ids.project, description: 'Lauf' });
  assert.equal(start.status, 201);
  conforms(start, '/api/time/timer/start', 'post', { strict: true });
  const running = await c.get('/api/time/timer');
  conforms(running, '/api/time/timer', 'get', { strict: true });
  assert.equal(typeof running.data.data.elapsed_seconds, 'number');

  const stop = await c.post('/api/time/timer/stop', {});
  assert.equal(stop.status, 201);
  conforms(stop, '/api/time/timer/stop', 'post');
  conforms(await c.del('/api/time/timer'), '/api/time/timer', 'delete', { strict: true });
});

test('dashboard, company list, app sign-in, device list', opts, async () => {
  const dash = await c.get('/api/dashboard');
  assert.equal(dash.status, 200);
  conforms(dash, '/api/dashboard', 'get', { strict: true });
  assert.ok(dash.data.data.recentInvoices.length >= 1);
  assert.ok(dash.data.data.revenueByMonth.length > 0);

  const companies = await c.get('/api/companies');
  conforms(companies, '/api/companies', 'get', { strict: true });
  assert.equal(typeof companies.data.current, 'number');

  const login = await app.client().post('/api/auth/app/login', { email: 'vertrag@test.de', password: 'geheim123', device_name: 'Vertrag' });
  conforms(login, '/api/auth/app/login', 'post', { strict: true });
  const refreshed = await app.client().post('/api/auth/app/refresh', { refresh_token: login.data.refresh_token });
  conforms(refreshed, '/api/auth/app/refresh', 'post', { strict: true });
  const sessions = await app.client().get('/api/auth/app/sessions', { headers: { authorization: `Bearer ${refreshed.data.access_token}` } });
  conforms(sessions, '/api/auth/app/sessions', 'get', { strict: true });
});

test('attachments, bulk actions, sending mail, status, converting', opts, async () => {
  const form = new FormData();
  form.append('file', new Blob(['%PDF-1.4 vertrag'], { type: 'application/pdf' }), 'beleg.pdf');
  form.append('entity', 'expense');
  form.append('entity_id', String(ids.expense));
  const up = await c.request('POST', '/api/attachments', { form });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  conforms(up, '/api/attachments', 'post');
  const list = await c.get(`/api/attachments?entity=expense&entity_id=${ids.expense}`);
  conforms(list, '/api/attachments', 'get');
  assert.equal(list.data.data.length, 1);
  conforms(await c.del(`/api/attachments/${up.data.data.id}`), '/api/attachments/{id}', 'delete', { strict: true });

  const status = await c.post(`/api/invoices/${ids.invoice}/status`, { status: 'viewed' });
  conforms(status, '/api/invoices/{id}/status', 'post');
  const mail = await c.post(`/api/invoices/${ids.invoice}/email`, {});
  assert.equal(mail.status, 200, JSON.stringify(mail.data));
  conforms(mail, '/api/invoices/{id}/email', 'post');

  const bulk = await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [ids.invoice] });
  assert.equal(bulk.status, 200, JSON.stringify(bulk.data));
  conforms(bulk, '/api/invoices/bulk', 'post', { strict: true });
  const qbulk = await c.post('/api/quotes/bulk', { action: 'status', status: 'sent', ids: [ids.quote] });
  conforms(qbulk, '/api/quotes/bulk', 'post', { strict: true });

  const convert = await c.post(`/api/quotes/${ids.quote}/convert`, {});
  assert.equal(convert.status, 200, JSON.stringify(convert.data));
  conforms(convert, '/api/quotes/{id}/convert', 'post');

  conforms(await c.del(`/api/expenses/${ids.expense}`), '/api/expenses/{id}', 'delete', { strict: true });
});
