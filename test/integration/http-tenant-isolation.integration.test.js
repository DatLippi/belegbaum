'use strict';

/**
 * Separation of the companies, for every endpoint: two companies with the same kinds of records share the database. Company B calls each
 * endpoint with the IDs of company A, in the address, in the query and in every field that points to another record. Afterwards
 *   - the answer contains nothing of A (names, IDs),
 *   - no row of A has changed, and no row anywhere points to a record of A that did not do so before.
 *
 * A new endpoint fails this test until it is described here:
 *   - an ID in the address needs its kind in `IDS`,
 *   - a writing endpoint needs a valid request in `CASES`. Valid matters: the same request with B's own IDs has to succeed, otherwise a
 *     rejection would prove nothing.
 *   - a new field or column that points to another record needs its kind in `REFERENCES`, or a reason in `NOT_REFERENCES`.
 * Endpoints without a company are in `EXEMPT`, each with its reason.
 *
 * All IDs of A lie in a range of their own, so that a single one of them stands out in an answer or a row.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');
const { endpoints, inCode, registered, SRC } = require('../helpers/endpoints');
const { readZip } = require('../helpers/zipReader');
const { pdfText } = require('../helpers/pdfText');

const opts = { skip: process.env.BELEGBAUM_TEST_DB !== '1' };
/** In every text of company A, in any case. */
const MARK = 'zirbelkiefer';
/** First ID of company A in every table; B stays far below. */
const FIRST = 910000000;
const FOREIGN_ID = /(?<![0-9a-z])91\d{7}(?![0-9a-z])/gi;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PDF = (text) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);

/** What an ID in the address stands for, by the address up to this ID. `=x`: no ID, the value is always x. */
const IDS = {
  '/api/api-tokens/{id}': 'apiToken',
  '/api/assets/{id}': 'asset',
  '/api/attachments/{id}': 'attachment',
  '/api/audit/archive/{entity}': '=invoice',
  '/api/audit/archive/{entity}/{id}': 'invoice',
  '/api/audit/archive/{entity}/{id}/{version}': '=1',
  '/api/auth/app/sessions/{id}': 'appSession',
  '/api/banks/{id}': 'bankTransaction',
  '/api/cash-book/entries/{id}': 'cashEntry',
  '/api/client-groups/{id}': 'group',
  '/api/client-groups/{id}/prices/{priceId}': 'groupPrice',
  '/api/clients/{id}': 'client',
  '/api/clients/{id}/prices/{priceId}': 'clientPrice',
  '/api/companies/{id}': 'company',
  '/api/companies/invites/{id}': 'invite',
  '/api/companies/users/{userId}': 'user',
  '/api/custom-fields/{id}': 'customField',
  '/api/delivery-notes/{id}': 'deliveryNote',
  '/api/devices/{id}': 'device',
  '/api/dunning/invoice/{id}': 'invoice',
  '/api/email/templates/{id}': 'template',
  '/api/exchange-rates/{id}': 'rate',
  '/api/exchange-rates/{currency}': '=USD',
  '/api/expenses/{id}': 'expense',
  '/api/expenses/{id}/receipts/{receiptId}': 'receipt',
  '/api/expenses/drafts/{id}': 'draft',
  '/api/expenses/drafts/{id}/files/{fileId}': 'draftFile',
  '/api/exports/company/{key}': 'exportKey',
  '/api/gateways/{gateway}': '=bank_transfer',
  '/api/import/{kind}': '=clients',
  '/api/import/templates/{kind}': '=clients',
  '/api/invoices/{id}': 'invoice',
  '/api/mail-failures/{id}': 'mailFailure',
  '/api/order-confirmations/{id}': 'orderConfirmation',
  '/api/passkeys/{id}': 'passkey',
  '/api/payments/{id}': 'payment',
  '/api/portal/invoices/{id}': 'invoice',
  '/api/portal/quotes/{id}': 'quote',
  '/api/products/{id}': 'product',
  '/api/projects/{id}': 'project',
  '/api/quotes/{id}': 'quote',
  '/api/recurring/{id}': 'recurring',
  '/api/recurring-expenses/{id}': 'recurringExpense',
  '/api/recurring-quotes/{id}': 'recurringQuote',
  '/api/reports/saved/{id}': 'report',
  '/api/reports/update-review/{check}': '=vat_discount',
  '/api/tasks/{id}': 'task',
  '/api/text-snippets/{id}': 'snippet',
  '/api/time/{id}': 'time',
  '/api/vendors/{id}': 'vendor',
  '/api/vendors/purchase-orders/{id}': 'purchaseOrder',
  '/api/webhooks/{id}': 'webhook',
};

/** Fields of requests and columns that point to another record → its kind. `[kind]`: a list of IDs. */
const REFERENCES = {
  assigned: 'user',
  assigned_user_id: 'user',
  client_id: 'client',
  company_id: 'company',
  converted_invoice_id: 'invoice',
  credit_for_invoice_id: 'invoice',
  deposit_applied_to: 'invoice',
  deposit_ids: ['deposit'],
  deposit_invoice_id: 'deposit',
  deposit_quote_id: 'quote',
  disposal_invoice_id: 'invoice',
  document_id: 'deliveryNote',
  draft_id: 'draft',
  entity_id: 'invoice',
  entry_ids: ['time'],
  expense_id: 'expense',
  file_ids: ['draftFile'],
  group_id: 'group',
  id: 'invoice',
  include: 'expense',
  invoice_id: 'invoice',
  invoiced_invoice_id: 'invoice',
  matched_invoice_id: 'invoice',
  matched_payment_id: 'payment',
  payment_id: 'payment',
  product_id: 'product',
  project_id: 'project',
  purchase_order_id: 'purchaseOrder',
  quote_id: 'quote',
  recurring_invoice_id: 'recurring',
  recurring_quote_id: 'recurringQuote',
  reverses_id: 'cashEntry',
  session_id: 'appSession',
  app_session_id: 'appSession',
  recorded_by_user_id: 'user',
  task_id: 'task',
  template_id: 'template',
  transaction_id: 'bankTransaction',
  user_id: 'user',
  last_user_id: 'user',
  last_company_id: 'company',
  vendor_id: 'vendor',
  webhook_id: 'webhook',
};
const NOT_REFERENCES = {
  check_id: 'name of a check in src/updateReview.js',
  credential_id: 'key of a passkey',
  first_id: 'counted by the database, src/updateReview.js',
  ids: 'depends on the endpoint, see `refs` in CASES',
  last_request_id: 'number of a request in the log',
  message_id: 'header of a received mail',
  rp_id: 'domain of a passkey',
};

/** Endpoints that are not called with the IDs of another company, each with its reason. */
const EXEMPT = {
  'POST /api/auth/register': 'creates an account, before any sign-in',
  'POST /api/auth/verify': 'the token from the mail is the proof',
  'POST /api/auth/password/forgot': 'answers the same for every address',
  'POST /api/auth/password/reset': 'the token from the mail is the proof',
  'POST /api/auth/login': 'sign-in',
  'POST /api/auth/passkey/options': 'sign-in',
  'POST /api/auth/passkey/login': 'sign-in',
  'POST /api/auth/app/login': 'sign-in',
  'POST /api/auth/app/refresh': 'the refresh token is the proof',
  'POST /api/auth/app/logout': 'the refresh token is the proof',
  'POST /api/auth/logout': 'ends the session of the request, takes no ID',
  'POST /api/auth/logout-all': 'ends the sessions of the signed-in user, takes no ID',
  'POST /api/auth/invite/info': 'whoever has the link of an invitation may see and accept it, from any company',
  'POST /api/auth/invite/preview': 'as above',
  'POST /api/auth/invite/accept': 'as above',
  'POST /api/auth/invite/register': 'as above',
  'POST /api/auth/email/confirm': 'the token from the mail is the proof',
  'POST /api/demo/preferences': 'exists only in the public demo, which has one company',
  'GET /api/metrics': 'figures of the whole installation, only with the token of its operator',
  'GET /api/health/alerts': 'faults of the whole installation, only with the token of its operator',
  'GET /api/pay/return/{token}': 'return from the payment provider, the token is the proof',
  'GET /api/pay/cancel/{token}': 'as above',
  'POST /api/pay/webhook/{id}/{key}': 'message of the payment provider, the key is the proof',
  'POST /api/portal/login': 'sign-in',
  'POST /api/portal/magic-link/request': 'sign-in, answers the same for every address',
  'POST /api/portal/magic-link/consume': 'the token from the mail is the proof',
  'POST /api/portal/invite/accept': 'the token from the mail is the proof',
  'POST /api/portal/link-info': 'the token from the mail is the proof',
  'POST /api/portal/logout': 'ends the session of the request, takes no ID',
  'POST /api/portal/logout-all': 'ends the sessions of the signed-in client, takes no ID',
  'GET /api/public/invoice/{token}': 'public link: whoever has it may see the document',
  'GET /api/public/invoice/{token}/pdf': 'as above',
  'GET /api/public/quote/{token}': 'as above',
  'GET /api/public/quote/{token}/pdf': 'as above',
  'POST /api/public/quote/{token}/approve': 'as above, the customer accepts the quote through it',
  'GET /api/public/track/{token}.gif': 'tracking pixel, always the same picture',
};
/** Operation of the whole installation: closed for everyone but its administrator, whatever the ID. */
const INSTANCE = /^\/api\/(backups|monitoring)(\/|$)/;
/** Endpoints that answer a foreign ID with success, because they then find nothing. */
const SILENT = {
  'DELETE /api/client-groups/{id}/prices/{priceId}': 'deletes nothing',
  'DELETE /api/clients/{id}/prices/{priceId}': 'deletes nothing',
  'DELETE /api/exchange-rates/{id}': 'deletes nothing',
  'DELETE /api/recurring-expenses/{id}': 'deletes nothing',
  'GET /api/clients/{id}/prices': 'empty list',
};

let app;
let db;
/** IDs by kind. @type {Record<string, any>} */
let a;
/** @type {Record<string, any>} */
let b;
/** What was found, so that one run names everything. @type {string[]} */
const problems = [];
const report = (where, what) => problems.push(`${where}: ${what}`);

async function ok(request) {
  const res = await request;
  assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.data)}`);
  return res.data.data;
}
/** @param {Record<string, any>} fields @param {Buffer<any>} [content] @param {string} [name] */
function formOf(fields, content = PDF(crypto.randomUUID()), name = 'beleg.pdf') {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  form.append('file', new Blob([new Uint8Array(content)]), name);
  return form;
}
async function insert(table, row) {
  const cols = Object.keys(row);
  return (await db.run(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...Object.values(row))).lastInsertRowid;
}

const item = (c, more = {}) => ({ product_id: c.product, description: `${c.text} Leistung`, quantity: 1, unit_price: 100, tax_rate: 19, ...more });
const TODAY = () => require('../../src/utils').businessToday();

/** Creates records through the API, for the seed and for requests that use one up. `c` is a company with its IDs. */
const make = {
  client: async (c) => (await ok(c.http.post('/api/clients', { name: `${c.text} Kunde`, email: `neu@${c.text}.example` }))).id,
  invoice: async (c, more = {}) => (await ok(c.http.post('/api/invoices', { client_id: c.client, status: 'sent', due_date: '2026-10-19', service_from: '2026-10-01', invoice_date: '2026-10-05', notes: c.text, items: [item(c)], ...more }))).id,
  quote: async (c, more = {}) => (await ok(c.http.post('/api/quotes', { client_id: c.client, status: 'sent', notes: c.text, items: [item(c)], ...more }))).id,
  approvedQuote: async (c) => {
    const id = await make.quote(c);
    await ok(c.http.post(`/api/quotes/${id}/status`, { status: 'approved' }));
    return id;
  },
  deposit: async (c) => {
    const { id } = await ok(c.http.post(`/api/quotes/${await make.approvedQuote(c)}/deposit`, { percent: 10 }));
    await ok(c.http.post(`/api/invoices/${id}/status`, { status: 'sent' }));
    return id;
  },
  orderConfirmation: async (c) => (await ok(c.http.post('/api/order-confirmations', { quote_id: await make.approvedQuote(c) }))).id,
  deliveryNote: async (c) => (await ok(c.http.post('/api/delivery-notes', { invoice_id: await make.invoice(c) }))).id,
  expense: async (c, more = {}) => (await ok(c.http.post('/api/expenses', { vendor: `${c.text} Laden`, notes: c.text, amount: 119, tax_amount: 19, expense_date: '2026-10-05', client_id: c.client, ...more }))).id,
  payment: async (c, more = {}) => {
    const invoice = await make.invoice(c);
    await ok(c.http.post('/api/payments', { client_id: c.client, invoice_id: invoice, amount: 20, payment_date: '2026-10-06', notes: c.text, ...more }));
    return (await db.get('SELECT id FROM payments WHERE invoice_id=?', invoice)).id;
  },
  time: async (c) => (await ok(c.http.post('/api/time', { project_id: c.project, task_id: c.task, minutes: 60, hourly_rate: 80, description: c.text }))).id,
  bankTransaction: (c) => insert('bank_transactions', { company_id: c.company, booking_date: '2026-10-07', amount: 10, counterparty: c.text, reference: c.text }),
  draft: async (c) => {
    const id = await insert('expense_drafts', { company_id: c.company, message_id: crypto.randomUUID(), sender_name: c.text, subject: c.text });
    const content = PDF(crypto.randomUUID());
    const sha256 = crypto.createHash('sha256').update(content).digest('hex');
    const file = await insert('expense_draft_files', { company_id: c.company, draft_id: id, filename: `${c.text}.pdf`, mime: 'application/pdf', size: content.length, sha256, content });
    return { draft: id, draftFile: file };
  },
  purchaseOrder: async (c) => (await ok(c.http.post('/api/vendors/purchase-orders', { vendor_id: c.vendor, notes: c.text, items: [item(c)] }))).id,
  cashEntry: async (c) => (await ok(c.http.post('/api/cash-book/entries', { kind: 'private_in', amount: 500, note: c.text }))).id,
  asset: async (c, more = {}) => (await ok(c.http.post('/api/assets', { name: `${c.text} Anlage`, kind: 'office', method: 'linear', useful_life: 5, acquired_on: '2026-10-05', cost: 50, notes: c.text, ...more }))).id,
  member: async (c) => (await seedUser({ email: `${crypto.randomUUID()}@${c.text}.example`, name: `${c.text} Mitglied`, companyId: c.company, role: 'member' })).user.id,
};

/** One company with records in every table. */
async function fill(text) {
  const email = `chef@${text}.example`;
  const { company, user } = await seedUser({ email, companyName: `${text} GmbH`, name: `${text} Chef` });
  const http = app.client();
  await http.login(email);
  /** @type {Record<string, any>} */
  const c = { text, email, http, company: company.id, owner: user.id, clientEmail: `kunde@${text}.example` };
  await ok(http.put('/api/settings/company', { cash_book: true, asset_register: true, cash_basis_report: true, vat_return_report: true, dunning_enabled: true, reminder_before_enabled: true, address1: 'Weg 1', postal_code: '10115', city: text, vat_number: 'DE123456789' }));

  c.user = await make.member(c);
  c.group = (await ok(http.post('/api/client-groups', { name: `${text} Gruppe`, discount: 5 }))).id;
  c.client = (await ok(http.post('/api/clients', { name: `${text} Kunde`, email: c.clientEmail, group_id: c.group, address1: text }))).id;
  await http.post(`/api/clients/${c.client}/portal`, { enabled: true, password: PASSWORD });
  c.product = (await ok(http.post('/api/products', { name: `${text} Produkt`, description: text, price: 100, track_stock: true, stock_quantity: 500 }))).id;
  await http.post(`/api/clients/${c.client}/prices`, { product_id: c.product, price: 90 });
  c.clientPrice = (await db.get('SELECT id FROM client_product_prices WHERE client_id=?', c.client)).id;
  await http.post(`/api/client-groups/${c.group}/prices`, { product_id: c.product, price: 80 });
  c.groupPrice = (await db.get('SELECT id FROM client_group_prices WHERE group_id=?', c.group)).id;
  c.vendor = (await ok(http.post('/api/vendors', { name: `${text} Laden`, notes: text }))).id;

  c.invoice = await make.invoice(c);
  c.quote = await make.quote(c);
  c.deposit = await make.deposit(c);
  c.orderConfirmation = await make.orderConfirmation(c);
  c.deliveryNote = await make.deliveryNote(c);
  c.deliveryItem = (await db.get('SELECT id FROM order_document_items WHERE document_id=?', c.deliveryNote)).id;
  c.recurring = (await ok(http.post('/api/recurring', { client_id: c.client, start_date: TODAY(), notes: text, items: [item(c)] }))).id;
  c.recurringQuote = (await ok(http.post('/api/recurring-quotes', { client_id: c.client, start_date: TODAY(), notes: text, items: [item(c)] }))).id;
  c.recurringExpense = (await ok(http.post('/api/recurring-expenses', { vendor: text, amount: 30, next_run_date: TODAY() }))).id;
  await ok(http.post('/api/cash-book/start', { amount: 1000, note: text }));
  c.cashEntry = await make.cashEntry(c);
  c.payment = await make.payment(c);

  const einvoice = await ok(http.request('POST', '/api/expenses/einvoice', { form: formOf({}, einvoiceXml(), `${text}.xml`) }));
  c.expense = einvoice.expense.id;
  c.receipt = (await db.get('SELECT id FROM expense_receipts WHERE expense_id=?', c.expense))?.id
    || (await ok(http.request('POST', `/api/expenses/${c.expense}/receipts`, { form: formOf({}, PDF(text), `${text}.pdf`) }))).id;
  Object.assign(c, await make.draft(c));
  c.purchaseOrder = await make.purchaseOrder(c);
  c.asset = await make.asset(c);

  c.project = (await ok(http.post('/api/projects', { name: `${text} Projekt`, client_id: c.client }))).id;
  c.task = (await ok(http.post('/api/tasks', { project_id: c.project, description: text, assigned_user_id: c.user }))).id;
  c.time = await make.time(c);
  await ok(http.post('/api/time/timer/start', { project_id: c.project, task_id: c.task, description: text }));
  c.attachment = (await ok(http.request('POST', '/api/attachments', { form: formOf({ entity: 'invoice', entity_id: c.invoice }, Buffer.from(text), `${text}.txt`) }))).id;

  c.customField = (await ok(http.post('/api/custom-fields', { name: text }))).id;
  c.snippet = (await ok(http.post('/api/text-snippets', { name: text, body: text }))).id;
  c.template = (await ok(http.post('/api/email/templates', { name: text, subject: text, body: text }))).id;
  c.rate = (await ok(http.post('/api/exchange-rates', { currency: 'USD', rate: 1.1 }))).id;
  c.report = (await ok(http.post('/api/reports/saved', { name: text, definition: { entity: 'invoices' } }))).id;
  c.bankTransaction = await make.bankTransaction(c);
  c.webhook = (await ok(http.post('/api/webhooks', { url: `https://${text}.example/hook`, active: false }))).id;
  await insert('webhook_deliveries', { webhook_id: c.webhook, event: text, payload: JSON.stringify({ text }) });
  c.apiToken = (await ok(http.post('/api/api-tokens', { name: text, password: PASSWORD }))).id;
  await ok(http.post('/api/companies/users', { email: `eingeladen@${text}.example` }));
  c.invite = (await db.get('SELECT id FROM company_invites WHERE company_id=?', c.company)).id;
  await http.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 14, subject: text, body: text, fee: 5 }] });
  await ok(http.put('/api/gateways/bank_transfer', { enabled: true }));
  await ok(http.put('/api/einvoice-inbox', { enabled: true, host: '127.0.0.1', username: text, password: text }));
  await ok(http.post('/api/feedback', { kind: 'bug', message: text }));
  await ok(http.del(`/api/products/${(await ok(http.post('/api/products', { name: `${text} weg` }))).id}`)); // a deletion note for the app

  const phone = app.client();
  const session = (await phone.post('/api/auth/app/login', { email, password: PASSWORD, device_name: text })).data;
  phone.headers.Authorization = `Bearer ${session.access_token}`;
  c.phone = phone;
  c.appSession = (await db.get('SELECT id FROM app_sessions WHERE user_id=?', user.id)).id;
  c.device = (await ok(phone.post('/api/devices', { fcm_token: `${text}-token-1234567890` }))).id;
  c.portal = app.client();
  assert.equal((await c.portal.post('/api/portal/login', { email: c.clientEmail, password: PASSWORD })).status, 200);

  // What only other servers, other programs or the scheduler write
  c.passkey = await insert('passkeys', { user_id: user.id, rp_id: 'localhost', credential_id: text, user_handle: text, public_key: text, name: text });
  c.mailFailure = await insert('email_log', { company_id: c.company, entity: 'invoice', entity_id: c.invoice, to_email: c.clientEmail, subject: text, status: 'failed', kind: 'invoice', cause: 'auth' });
  await insert('email_log', { company_id: c.company, entity: 'invoice', entity_id: c.invoice, to_email: c.clientEmail, subject: text, status: 'sent' });
  await insert('invoice_reminders', { company_id: c.company, invoice_id: c.invoice, level: 1, to_email: c.clientEmail });
  await insert('payment_attempts', { company_id: c.company, client_id: c.client, invoice_id: c.invoice, gateway: 'stripe', method: 'card', token: text, amount: 5, currency: 'EUR' });
  await insert('portal_login_tokens', { company_id: c.company, client_id: c.client, purpose: 'magic', token_hash: text, expires_at: '2099-01-01' });
  await insert('user_tokens', { user_id: user.id, purpose: 'reset', token_hash: text, expires_at: '2099-01-01' });
  await insert('signatures', { company_id: c.company, entity: 'quote', entity_id: c.quote, signer_name: text });
  await db.exec(`INSERT INTO demo_records (company_id, entity, entity_id) VALUES (${c.company}, 'expense', ${await make.expense(c)});
    INSERT INTO push_sent (company_id, event, entity_id) VALUES (${c.company}, 'invoice_overdue', ${c.invoice});
    INSERT INTO update_review_done (company_id, check_id, done_by) VALUES (${c.company}, 'vat_discount', ${user.id});
    INSERT INTO app_session_used_hashes (hash, session_id) VALUES ('${text}', ${c.appSession});
    INSERT INTO passkey_challenges (hash, user_id, expires_at) VALUES ('${text}', ${user.id}, '2099-01-01');
    INSERT INTO error_events (fingerprint, name, message, last_user_id, last_company_id) VALUES ('${text}', 'Error', '${text}', ${user.id}, ${c.company});`);
  c.exportKey = (await ok(http.post('/api/exports/company'))).url.split('/').pop();
  return c;
}
/** Tables that hold nothing of a company; `failure_alerts` is the state of the whole installation, only for its admins. */
const WITHOUT_COMPANY = ['failure_alerts', 'login_throttle', 'revoked_sessions', 'schema_migrations', 'sync_resets'];

/** The same e-invoice for both companies: a comparison across companies would report it as a duplicate. */
function einvoiceXml(number = 'WN-5001') {
  const seller = { name: 'Werkzeug Nord GmbH', email: 'rechnung@werkzeug-nord.example', phone: '+49 40 123', address1: 'Kai 3', city: 'Hamburg', postal_code: '20457', country: 'DE', vat_number: 'DE444444444', currency: 'EUR', bank_details: 'IBAN DE89 3704 0044 0532 0130 00' };
  const buyer = { name: 'Einkauf GmbH', email: 'ap@import.example', city: 'Berlin', postal_code: '10115', country: 'DE' };
  const invoice = { number, invoice_date: '2026-09-12', due_date: '2026-09-26', currency: 'EUR', tax_mode: 'standard', terms: '14 Tage' };
  return Buffer.from(require('../../src/exports').xrechnung(invoice, seller, buyer, [{ description: 'Akkuschrauber', quantity: 2, unit_price: 89.9, tax_rate: 19, line_total: 179.8 }]));
}

const importCase = (csv) => ({ body: () => ({ csv }) });
const columnsCase = { body: () => ({ csv: 'Name;E-Mail\nX;x@example.org' }) };

/**
 * A valid request for every writing endpoint. `body` and `form` get the IDs of company B; `own` creates a record that the request uses up;
 * `refs` are further fields with IDs, `status` the expected answer where it is not a success,
 * `once` a request that succeeds only once. The order matters: account and deletions last.
 * @type {Record<string, { body?: (c: any) => any, form?: (c: any) => Record<string, any>, file?: () => Buffer, own?: () => Promise<Record<string, any>>, refs?: Record<string, any>, status?: number[], once?: boolean }>}
 */
const CASES = {
  'POST /api/clients': { body: () => ({ name: 'Neu' }) },
  'PUT /api/clients/{id}': { body: () => ({ notes: 'neu' }) },
  'POST /api/clients/{id}/prices': { body: (c) => ({ product_id: c.product, price: 70 }) },
  'POST /api/clients/{id}/portal-invite': {},
  'POST /api/client-groups': { body: () => ({ name: crypto.randomUUID() }) },
  'PUT /api/client-groups/{id}': { body: () => ({ discount: 3 }) },
  'POST /api/client-groups/{id}/prices': { body: (c) => ({ product_id: c.product, price: 70 }) },
  'POST /api/products': { body: () => ({ name: 'Neu', price: 5 }) },
  'PUT /api/products/{id}': { body: () => ({ description: 'neu' }) },
  'POST /api/products/{id}/stock': { body: () => ({ delta: 1 }) },

  'POST /api/invoices': { body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'PUT /api/invoices/{id}': { own: async () => ({ invoice: await make.invoice(b, { status: 'draft' }) }), body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'POST /api/invoices/bulk': { own: async () => ({ invoice: await make.invoice(b, { status: 'draft' }) }), body: (c) => ({ action: 'status', status: 'sent', ids: [c.invoice] }), refs: { ids: ['invoice'] } },
  'POST /api/invoices/{id}/status': { own: async () => ({ invoice: await make.invoice(b, { status: 'draft' }) }), body: () => ({ status: 'sent' }) },
  'POST /api/invoices/{id}/email': { body: (c) => ({ template_id: c.template }) },
  'PUT /api/invoices/{id}/exchange-rate': { own: async () => ({ invoice: await make.invoice(b, { currency: 'USD', exchange_rate: 1.2 }) }), body: () => ({ exchange_rate: 1.3 }) },
  'POST /api/invoices/{id}/credit': { own: async () => ({ invoice: await make.invoice(b) }) },
  'POST /api/invoices/{id}/apply-deposits': { own: async () => ({ invoice: await make.invoice(b, { status: 'draft', invoice_date: TODAY(), due_date: TODAY() }), deposit: await make.deposit(b) }), body: (c) => ({ deposit_ids: [c.deposit] }) },

  'POST /api/quotes': { body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'PUT /api/quotes/{id}': { body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'POST /api/quotes/bulk': { body: (c) => ({ action: 'status', status: 'sent', ids: [c.quote] }), refs: { ids: ['quote'] } },
  'POST /api/quotes/{id}/status': { body: () => ({ status: 'sent' }) },
  'POST /api/quotes/{id}/accept-onsite': { own: async () => ({ quote: await make.quote(b) }), body: () => ({ signer_name: 'Erika', signature_data: PNG }) },
  'POST /api/quotes/{id}/convert': { own: async () => ({ quote: await make.approvedQuote(b) }) },
  'POST /api/quotes/{id}/deposit': { own: async () => ({ quote: await make.approvedQuote(b) }), body: () => ({ percent: 10 }) },
  'POST /api/order-confirmations': { own: async () => ({ quote: await make.approvedQuote(b) }), body: (c) => ({ quote_id: c.quote }) },
  'PUT /api/order-confirmations/{id}': { body: () => ({ notes: 'neu' }) },
  'POST /api/order-confirmations/{id}/status': { own: async () => ({ orderConfirmation: await make.orderConfirmation(b) }), body: () => ({ status: 'issued' }) },
  'POST /api/delivery-notes': { own: async () => ({ invoice: await make.invoice(b) }), body: (c) => ({ invoice_id: c.invoice }) },
  'PUT /api/delivery-notes/{id}': { body: (c) => ({ notes: 'neu', items: [{ id: c.deliveryItem, quantity: 1 }] }), refs: { id: 'deliveryItem' } },
  'POST /api/delivery-notes/{id}/status': { own: async () => ({ deliveryNote: await make.deliveryNote(b) }), body: () => ({ status: 'issued' }) },
  'POST /api/recurring': { body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'PUT /api/recurring/{id}': { body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'POST /api/recurring/run': {},
  'POST /api/recurring-quotes': { body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'PUT /api/recurring-quotes/{id}': { body: (c) => ({ client_id: c.client, items: [item(c)] }) },
  'POST /api/recurring-quotes/run': {},
  'PUT /api/dunning/levels': { body: () => ({ levels: [{ level: 1, days_after_due: 14, subject: 'Mahnung', body: 'Bitte zahlen', fee: 5 }] }) },
  'POST /api/dunning/invoice/{id}': { own: async () => ({ invoice: await make.invoice(b) }) },
  'POST /api/mail-failures/{id}/settle': {},
  'POST /api/email/sender-check': {},
  'POST /api/dunning/run': {},
  'POST /api/dunning/run-reminders': {},

  'POST /api/payments': { own: async () => ({ invoice: await make.invoice(b) }), body: (c) => ({ client_id: c.client, invoice_id: c.invoice, amount: 10 }) },
  'PUT /api/payments/{id}': { body: () => ({ notes: 'neu' }) },
  'POST /api/cash-book/start': { status: [409] }, // started in fill(), only once possible
  'POST /api/cash-book/entries': { body: () => ({ kind: 'private_in', amount: 5 }) },
  'POST /api/cash-book/count': { body: () => ({ counted: 1000 }) },
  'POST /api/cash-book/entries/{id}/correct': { own: async () => ({ cashEntry: await make.cashEntry(b) }), body: () => ({ reason: 'Tippfehler', amount: 400 }) },
  'POST /api/banks/import': { body: () => ({ csv: 'Buchungstag;Betrag;Verwendungszweck\n07.10.2026;12,00;Test' }) },
  'POST /api/banks/import/columns': { body: () => ({ csv: 'Buchungstag;Betrag\n07.10.2026;12,00' }) },
  'POST /api/banks/match': { own: async () => ({ invoice: await make.invoice(b), bankTransaction: await make.bankTransaction(b) }), body: (c) => ({ matches: [{ transaction_id: c.bankTransaction, invoice_id: c.invoice }] }) },
  'POST /api/banks/{id}/match': { own: async () => ({ invoice: await make.invoice(b), bankTransaction: await make.bankTransaction(b) }), body: (c) => ({ invoice_id: c.invoice }) },
  'POST /api/banks/{id}/ignore': {},
  'POST /api/banks/auto-match': {},

  'POST /api/expenses': { body: (c) => ({ amount: 10, client_id: c.client }) },
  'PUT /api/expenses/{id}': { body: () => ({ notes: 'neu' }) },
  'POST /api/expenses/einvoice': { form: () => ({}), file: () => einvoiceXml(crypto.randomUUID().slice(0, 8)) },
  'POST /api/expenses/{id}/receipts': { form: () => ({}) },
  'POST /api/expenses/drafts/{id}/accept': { own: () => make.draft(b), body: (c) => ({ amount: 10, file_ids: [c.draftFile] }) },
  'POST /api/recurring-expenses': { body: () => ({ amount: 5 }) },
  'PUT /api/recurring-expenses/{id}': { body: () => ({ notes: 'neu' }) },
  'POST /api/recurring-expenses/run': {},
  'POST /api/vendors': { body: () => ({ name: 'Neu' }) },
  'PUT /api/vendors/{id}': { body: () => ({ notes: 'neu' }) },
  'POST /api/vendors/purchase-orders': { body: (c) => ({ vendor_id: c.vendor, items: [item(c)] }) },
  'POST /api/vendors/purchase-orders/{id}/expense': { own: async () => ({ purchaseOrder: await make.purchaseOrder(b) }) },
  'POST /api/assets': { body: () => ({ name: 'Neu', kind: 'office', method: 'linear', useful_life: 5, acquired_on: '2026-10-05', cost: 50, disposed_on: '2026-10-06', disposal_kind: 'sold' }) },
  'PUT /api/assets/{id}': { body: () => ({ disposed_on: '2026-10-06', disposal_kind: 'sold' }) },
  'POST /api/assets/preview': { body: () => ({ name: 'Neu', kind: 'office', method: 'linear', useful_life: 5, acquired_on: '2026-10-05', cost: 50 }) },

  'POST /api/projects': { body: (c) => ({ name: 'Neu', client_id: c.client }) },
  'PUT /api/projects/{id}': { body: () => ({ description: 'neu' }) },
  'POST /api/tasks': { body: (c) => ({ project_id: c.project, description: 'neu' }) },
  'PUT /api/tasks/{id}': { body: () => ({ description: 'neu' }) },
  'PUT /api/tasks/reorder': { body: (c) => ({ project_id: c.project, status: 'open', ids: [c.task] }), refs: { ids: ['task'] } },
  'POST /api/time': { body: (c) => ({ project_id: c.project, task_id: c.task, minutes: 5 }) },
  'PUT /api/time/{id}': { body: () => ({ description: 'neu' }) },
  'POST /api/time/invoice': { own: async () => ({ time: await make.time(b) }), body: (c) => ({ entry_ids: [c.time], client_id: c.client }) },
  'DELETE /api/time/timer': {},
  'POST /api/time/timer/start': { own: async () => { await b.http.del('/api/time/timer'); return {}; }, body: (c) => ({ project_id: c.project }) },
  'POST /api/time/timer/stop': { own: async () => { await b.http.post('/api/time/timer/start', {}); return {}; } },
  'POST /api/attachments': { form: (c) => ({ entity: 'invoice', entity_id: c.invoice }) },

  'POST /api/reports/builder/run': { body: () => ({ definition: { entity: 'invoices', columns: ['number', 'client_name'] } }) },
  'POST /api/reports/saved': { body: () => ({ name: crypto.randomUUID(), definition: { entity: 'expenses' } }) },
  'PUT /api/reports/saved/{id}': { body: () => ({ name: crypto.randomUUID() }) },
  'POST /api/reports/saved/{id}/run': {},
  'PUT /api/reports/update-review/{check}': { body: () => ({ done: true }), status: [200, 404] }, // 404: the check finds nothing in these records
  'POST /api/exports/company': {},
  'POST /api/import/{kind}': importCase('Name\nImport'),
  'POST /api/import/{kind}/columns': columnsCase,
  'POST /api/import/clients': importCase('Name\nImport 2'),
  'POST /api/import/products': importCase(`Name;Preis\n${MARK} Produkt;5`),
  'POST /api/import/vendors': importCase(`Name\n${MARK} Laden`),
  'POST /api/import/expenses': importCase(`Datum;Lieferant;Betrag\n05.10.2026;${MARK} Laden;5,00`),
  'POST /api/import/projects': importCase(`Name;Kunde\nImport;${MARK} Kunde`),
  'POST /api/import/tasks': importCase(`Projekt;Beschreibung\n${MARK} Projekt;Import`),
  'POST /api/import/time_entries': importCase(`Datum;Projekt;Minuten\n05.10.2026;${MARK} Projekt;5`),
  'POST /api/import/quotes': importCase(`Nummer;Kunde;Beschreibung;Menge;Einzelpreis\nIMP-1;${MARK} Kunde;Import;1;5`),
  'POST /api/import/invoices': importCase(`Nummer;Kunde;Beschreibung;Menge;Einzelpreis\nIMP-1;${MARK} Kunde;Import;1;5`),
  'POST /api/import/payments': importCase('Rechnungsnummer;Betrag\nIMP-1;1,00'),
  'POST /api/import/legacy_invoices': importCase(`Rechnungsnummer;Kunde;Datum;Netto;Bezahlt\nALT-1;${MARK} Kunde;05.10.2025;100;0`),
  ...Object.fromEntries(['clients', 'products', 'expenses', 'payments', 'projects', 'tasks', 'vendors', 'time_entries', 'quotes', 'invoices', 'legacy_invoices'].map((k) => [`POST /api/import/${k}/columns`, columnsCase])),

  'POST /api/custom-fields': { body: () => ({ name: 'neu' }) },
  'PUT /api/custom-fields/{id}': { body: () => ({ label: 'neu' }) },
  'POST /api/text-snippets': { body: () => ({ name: 'neu', body: 'neu' }) },
  'PUT /api/text-snippets/{id}': { body: () => ({ name: 'neu' }) },
  'POST /api/exchange-rates': { body: () => ({ currency: 'CHF', rate: 1 }) },
  'PUT /api/email/settings': { body: () => ({ mail_from_name: 'neu' }) },
  'POST /api/email/templates': { body: () => ({ name: 'neu', is_default: true }) },
  'PUT /api/email/templates/{id}': { body: () => ({ name: 'neu', is_default: true }) },
  'POST /api/email/test': { body: () => ({ to: 'test@example.org' }) },
  'POST /api/webhooks': { body: () => ({ url: 'https://example.org/hook', active: false }) },
  'PUT /api/webhooks/{id}': { body: () => ({ event: 'invoice.paid' }) },
  'PUT /api/gateways/{gateway}': { body: () => ({ enabled: true }) },
  'POST /api/gateways/{gateway}/rotate-webhook-key': {},
  'POST /api/gateways/{gateway}/test': { status: [400] }, // a bank transfer has no connection to test
  'PUT /api/einvoice-inbox': { body: () => ({ folder: 'INBOX' }) },
  'POST /api/einvoice-inbox/test': {},
  'POST /api/einvoice-inbox/run': { status: [502] }, // no mail server in the test
  'POST /api/feedback': { body: () => ({ kind: 'bug', message: 'neu' }) },
  'POST /api/companies': { body: () => ({ name: 'Zweite GmbH' }) },
  'POST /api/companies/{id}/switch': {},
  'POST /api/companies/users': { body: () => ({ email: `${crypto.randomUUID()}@example.org` }) },
  'PUT /api/companies/users/{userId}': { body: () => ({ role: 'member' }) },
  'PUT /api/settings/company': { body: () => ({ phone: '030 1' }) },
  'POST /api/settings/run-jobs': {},
  'POST /api/onboard/welcome': {},
  'POST /api/onboard/demo-data': {},
  'DELETE /api/onboard/demo-data': {},
  'POST /api/devices': { body: () => ({ fcm_token: 'neues-token-1234567890' }) },
  'PUT /api/devices/{id}': { own: async () => ({ device: (await db.get('SELECT id FROM push_devices WHERE user_id=?', b.owner)).id }), body: () => ({ locale: 'en' }) },

  'PUT /api/portal/profile': { body: () => ({ phone: '030 1' }) },
  'POST /api/portal/invoices/{id}/pay': { own: async () => ({ invoice: await make.invoice(b) }) },
  'POST /api/portal/invoices/{id}/confirm': { status: [400] }, // no payment at Stripe
  'POST /api/portal/quotes/{id}/accept': { own: async () => ({ quote: await make.quote(b) }), body: () => ({ signer_name: 'Erika', signature_data: PNG }) },
  'POST /api/portal/2fa/setup': {},
  'POST /api/portal/2fa/enable': { status: [400] }, // needs a code
  'POST /api/portal/2fa/disable': { status: [400] },
  'POST /api/portal/password': { body: () => ({ current: PASSWORD, new: 'Neues-Passwort-2027' }), once: true },
  'POST /api/clients/{id}/portal-2fa-reset': {},
  'POST /api/clients/{id}/portal': { body: () => ({ enabled: false }) },

  'DELETE /api/devices/{id}': { own: async () => ({ device: (await db.get('SELECT id FROM push_devices WHERE user_id=?', b.owner)).id }) },
  'DELETE /api/auth/app/sessions/{id}': {},

  'PUT /api/settings/profile': { body: () => ({ name: 'neu' }) },
  'POST /api/api-tokens': { body: () => ({ name: 'neu', password: PASSWORD }) },
  'POST /api/2fa/setup': { body: () => ({ password: PASSWORD }) },
  'POST /api/2fa/enable': { status: [400] }, // needs a code
  'POST /api/2fa/disable': {},
  'POST /api/passkeys/options': { body: () => ({ password: PASSWORD }), status: [200, 400, 409] }, // only with a fixed HTTPS address
  'POST /api/passkeys': { status: [400, 409] }, // needs an authenticator
  'PUT /api/settings/password': { body: () => ({ current: PASSWORD, next: 'Neues-Passwort-2027' }), once: true },

  'DELETE /api/clients/{id}/prices/{priceId}': {},
  'DELETE /api/client-groups/{id}/prices/{priceId}': {},
  'DELETE /api/client-groups/{id}': {},
  'DELETE /api/clients/{id}': { own: async () => ({ client: await make.client(b) }) },
  'DELETE /api/invoices/{id}': { own: async () => ({ invoice: await make.invoice(b, { status: 'draft' }) }) },
  'DELETE /api/order-confirmations/{id}': { own: async () => ({ orderConfirmation: await make.orderConfirmation(b) }) },
  'DELETE /api/delivery-notes/{id}': { own: async () => ({ deliveryNote: await make.deliveryNote(b) }) },
  'DELETE /api/quotes/{id}': { own: async () => ({ quote: await make.quote(b) }) },
  'DELETE /api/recurring/{id}': {},
  'DELETE /api/recurring-quotes/{id}': {},
  'DELETE /api/recurring-expenses/{id}': {},
  'DELETE /api/payments/{id}': {},
  'DELETE /api/banks/{id}': {},
  'DELETE /api/assets/{id}': {},
  'DELETE /api/expenses/{id}/receipts/{receiptId}': {},
  'DELETE /api/expenses/drafts/{id}': { own: () => make.draft(b) },
  'DELETE /api/expenses/{id}': {},
  'DELETE /api/vendors/purchase-orders/{id}': {},
  'DELETE /api/vendors/{id}': {},
  'DELETE /api/time/{id}': {},
  'DELETE /api/tasks/{id}': {},
  'DELETE /api/projects/{id}': {},
  'DELETE /api/products/{id}': {},
  'DELETE /api/attachments/{id}': {},
  'DELETE /api/custom-fields/{id}': {},
  'DELETE /api/text-snippets/{id}': {},
  'DELETE /api/email/templates/{id}': {},
  'DELETE /api/exchange-rates/{id}': {},
  'DELETE /api/reports/saved/{id}': {},
  'DELETE /api/webhooks/{id}': {},
  'DELETE /api/api-tokens/{id}': {},
  'DELETE /api/companies/invites/{id}': {},
  'DELETE /api/companies/users/{userId}': {},
  'DELETE /api/passkeys/{id}': {},
};

/* ---------- Tools ---------- */

/** IDs in an address: `[{ name, kind }]`; a kind that is missing in IDS is undefined. */
const paramsOf = (p) => [...p.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], kind: IDS[p.slice(0, m.index + m[0].length)] }));
/** Address with the IDs of `of(kind, position)`. */
function addressOf(p, of) {
  let position = 0;
  const kinds = paramsOf(p).map((x) => x.kind);
  return p.replace(/\{\w+\}/g, () => {
    const kind = String(kinds.shift());
    return encodeURIComponent(kind[0] === '=' ? kind.slice(1) : of(kind, position++));
  });
}
/** Address with the IDs of company B. */
const plainOf = (p) => addressOf(p, (kind) => b[kind]) + (p === '/api/sync/deleted' ? `?since=${require('../../src/utils').addDays(TODAY(), -1)}` : '');
const idCount = (p) => paramsOf(p).filter((x) => x.kind && x.kind[0] !== '=').length;

/** The client that may call this address at all. */
const clientFor = (p) => (p.startsWith('/api/portal/') ? b.portal : p.startsWith('/api/devices') ? b.phone : b.http);

/** All text of an answer: headers, body, the files in a ZIP and the lines of a PDF. */
function textOf(res) {
  let body = res.data.toString('utf8');
  if (res.data.subarray(0, 2).toString() === 'PK') body = [...readZip(res.data)].map(([name, data]) => `${name}\n${data.toString('utf8')}`).join('\n');
  if (res.data.subarray(0, 5).toString() === '%PDF-') body = pdfText(res.data);
  return `${JSON.stringify([...res.headers])}\n${body}`;
}

/** What an answer gives away of company A. What the request itself contained does not count. */
function leaksIn(res, sent) {
  const text = textOf(res);
  const known = new Set(sent.match(FOREIGN_ID) || []);
  const found = new Set((text.match(FOREIGN_ID) || []).filter((id) => !known.has(id)));
  if (!sent.toLowerCase().includes(MARK) && text.toLowerCase().includes(MARK)) found.add(MARK);
  return [...found];
}

/** Sends a request of company B and reports what is wrong with any answer: a leak or an internal error. */
async function send(label, method, url, { body, form, allowed = [] } = /** @type {any} */ ({})) {
  const fields = form ? Object.fromEntries([...form].filter(([, v]) => typeof v === 'string')) : body;
  const res = await clientFor(url).request(method, url, { body: form || method === 'GET' ? undefined : body || {}, form, raw: true });
  const leaks = leaksIn(res, `${url} ${JSON.stringify(fields || {})}`);
  if (leaks.length) report(label, `the answer contains ${leaks.slice(0, 5).join(', ')} of the other company (${res.status} ${url} ${JSON.stringify(fields || {})})`);
  if (res.status >= 500 && !allowed.includes(res.status)) report(label, `${res.status} for ${url} ${JSON.stringify(fields || {})}`);
  return res;
}

/** @type {{ table: string, sql: string }[]} */
let tables;
/** Per table number and checksum of all rows that name an ID of company A: its own rows, and rows of others that point to it. */
async function rowsOfA() {
  const out = {};
  for (const { table, sql } of tables) out[table] = Object.values(await db.get(sql)).join(':');
  return out;
}
let baseline;
/** Reports every table in which something of A has changed since the last time. */
async function checkRows(label) {
  const now = await rowsOfA();
  for (const t of Object.keys(now)) if (now[t] !== baseline[t]) report(label, `rows of the other company in ${t} changed (${baseline[t]} → ${now[t]})`);
  baseline = now;
}
function finish() {
  const found = problems.splice(0);
  assert.equal(found.length, 0, `\n${[...new Set(found)].join('\n')}`);
}

/**
 * What someone with the role "read only" may send: functions that only read, and what belongs to the own account.
 * @type {RegExp}
 */
const VIEWER_MAY = /^(POST \/api\/(reports\/builder\/run|reports\/saved\/\{id\}\/run|feedback|onboard\/welcome|companies\/\{id\}\/switch|2fa\/\w+|passkeys(\/options)?)|PUT \/api\/settings\/(profile|password)|DELETE \/api\/passkeys\/\{id\}|DELETE \/api\/auth\/app\/sessions\/\{id\})$/;

/** Text that only the records of one module carry. */
const SECRET_OF = { invoices: 'nurrechnung', quotes: 'nurangebot', clients: 'nurkunde', products: 'nurprodukt', payments: 'nurzahlung', expenses: 'nurausgabe', projects: 'nurprojekt' };

/** Members of company B with other roles and rights: reading only, and one module after the other taken away. */
async function rolesWithin(addresses) {
  const member = async (role, permissions = null) => {
    const email = `${crypto.randomUUID()}@${b.text}.example`;
    const { user } = await seedUser({ email, companyId: b.company, role });
    await db.run('UPDATE company_users SET permissions=? WHERE company_id=? AND user_id=?', permissions && JSON.stringify(permissions), b.company, user.id);
    const http = app.client();
    await http.login(email);
    return http;
  };
  const viewer = await member('viewer');
  for (const [label, c] of Object.entries(CASES)) {
    const [method, p] = label.split(' ');
    if (VIEWER_MAY.test(label) || /^\/api\/(portal|devices)/.test(p)) continue;
    const fields = (c.form || c.body || (() => ({})))(b);
    const res = await viewer.request(method, addressOf(p, (kind) => b[kind]), c.form ? { form: formOf(fields, c.file && c.file()), raw: true } : { body: fields, raw: true });
    if (res.status !== 403) report(label, `${res.status} instead of 403 for the role "read only"`);
  }

  for (const [table, set] of Object.entries({
    invoices: `notes='${SECRET_OF.invoices}'`, quotes: `notes='${SECRET_OF.quotes}'`, clients: `notes='${SECRET_OF.clients}', quelle='${SECRET_OF.clients}'`,
    products: `name='${SECRET_OF.products}', description='${SECRET_OF.products}'`, payments: `notes='${SECRET_OF.payments}', transaction_reference='${SECRET_OF.payments}'`,
    bank_transactions: `reference='${SECRET_OF.payments}'`, expenses: `notes='${SECRET_OF.expenses}', vendor='${SECRET_OF.expenses}'`, vendors: `name='${SECRET_OF.expenses}'`,
    projects: `name='${SECRET_OF.projects}'`, tasks: `description='${SECRET_OF.projects}'`, time_entries: `description='${SECRET_OF.projects}'`,
  })) await db.run(`UPDATE ${table} SET ${set} WHERE company_id=?`, b.company);
  // The archive holds the client as it was when the document was stored
  const invoice = await require('../../src/documents').getInvoice(b.company, b.invoice);
  await require('../../src/archive').archiveDocument(await db.get('SELECT * FROM companies WHERE id=?', b.company), 'invoice', invoice, null);
  const version = (await db.get("SELECT MAX(version) AS v FROM archive_documents WHERE company_id=? AND entity='invoice' AND entity_id=?", b.company, invoice.id)).v;
  assert.ok(textOf(await b.http.get(`/api/audit/archive/invoice/${invoice.id}/${version}`, { raw: true })).includes(SECRET_OF.clients));
  for (const [mod, secret] of Object.entries(SECRET_OF)) {
    const http = await member('member', { [mod]: 'none' });
    let seen = 0;
    for (const p of addresses.filter((x) => !/^\/api\/(portal|devices)/.test(x))) {
      const url = p === '/api/audit/archive/{entity}/{id}/{version}' ? `/api/audit/archive/invoice/${invoice.id}/${version}` : plainOf(p);
      if (textOf(await b.http.get(url, { raw: true })).includes(secret)) seen += 1;
      const res = await http.get(url, { raw: true });
      if (textOf(res).includes(secret)) report(`GET ${p}`, `shows "${secret}" without the right for ${mod}`);
    }
    if (seen < 2) report(mod, `only ${seen} answers contain "${secret}" at all: this proves nothing`);
  }
}

/** Query parameters that the GET handlers read and that choose a record. */
const QUERY = ['client_id', 'group_id', 'invoice_id', 'project_id', 'template_id', 'entity_id', 'assigned', 'include'];
const valueOf = (c, kind) => (Array.isArray(kind) ? [c[kind[0]]] : c[kind]);

test('every endpoint keeps the companies apart', opts, async (t) => {
  app = await startApp({
    BELEGBAUM_RATELIMIT_AUTH_MAX: '1000000', BELEGBAUM_RATELIMIT_MAX: '1000000', BELEGBAUM_RATELIMIT_PUBLIC_MAX: '1000000', BELEGBAUM_FEEDBACK: 'internal',
  });
  const helper = require('../helpers/testDb');
  db = helper.db;
  // The check of the sender address asks no real name server
  const nothing = async () => [];
  t.mock.method(require('../../src/netGuard'), 'dnsQueries', () => ({ txt: nothing, mx: nothing, a: nothing, aaaa: nothing }));
  await helper.reset();
  const sequences = (await db.all('SELECT sequencename AS name, COALESCE(last_value, 0) AS last FROM pg_sequences WHERE schemaname=current_schema() ORDER BY 1'));
  const all = endpoints();
  const gets = all.filter(([m, p]) => m === 'GET' && !INSTANCE.test(p) && !EXEMPT[`GET ${p}`]);
  /** Answers of B without any other company, by address. */
  const alone = new Map();
  /** An answer without what differs between two calls: moments, running times. */
  const steady = (res) => `${res.status} ${textOf(res).split('\n').slice(1).join('\n')}`
    .replace(/\b20\d{15}\b/g, 'T') // head of the DATEV file
    .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)?/g, 'T')
    .replace(/\d+\.\d+\.\d{4}, \d\d:\d\d:\d\d/g, 'T')
    .replace(/"elapsed_seconds":\d+/, '');
  const plain = plainOf;
  // One-time links and PDFs (random font names, compressed) are compared by nothing but their status below
  const comparable = gets.filter(([, p]) => !/\{key\}|pdf|\/me$/.test(p));

  try {
    await t.test('every endpoint, field and column is known to this test', async () => {
      const found = inCode().map(([m, , route]) => `${m} ${route}`).sort();
      const real = registered(require('../../src/server').app).filter((r) => !r.startsWith('GET /^(?!')).sort();
      const missing = [...real];
      for (const r of found) if (missing.includes(r)) missing.splice(missing.indexOf(r), 1);
      assert.deepEqual(missing, [], 'routes of the app that test/helpers/endpoints.js does not find in the code');

      const names = new Set(all.map((e) => e.join(' ')));
      const unknown = [];
      for (const [m, p] of all) {
        const name = `${m} ${p}`;
        if (INSTANCE.test(p) || EXEMPT[name]) continue;
        if (paramsOf(p).some((x) => !x.kind)) unknown.push(`${name}: what does the ID in the address stand for? (IDS)`);
        if (m !== 'GET' && !CASES[name]) unknown.push(`${name}: no request (CASES)`);
      }
      assert.deepEqual(unknown, []);
      const gone = [...Object.keys(CASES), ...Object.keys(EXEMPT), ...Object.keys(SILENT)].filter((n) => !names.has(n));
      assert.deepEqual(gone, [], 'entries of this test without an endpoint');

      const fields = new Set((await db.all("SELECT DISTINCT column_name AS n FROM information_schema.columns WHERE table_schema=current_schema() AND column_name LIKE '%\\_id'")).map((r) => r.n));
      const queried = new Set();
      for (const file of fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js') && !/migrations|locales|openapi|integrations/.test(f))) {
        const code = fs.readFileSync(path.join(SRC, file), 'utf8');
        for (const m of code.matchAll(/\b(?:b|body|data|it|m|input|query)\??\.(\w+_ids?|ids)\b/g)) fields.add(m[1]);
        for (const m of code.matchAll(/\breq\.query\.(\w+)/g)) queried.add(m[1]);
        for (const m of code.matchAll(/\{([^{}]*)\} = req\.(query|body)/g)) for (const n of m[1].split(',')) (m[2] === 'query' ? queried : fields).add(n.trim().split(/[\s:=]/)[0]);
      }
      const isReference = (n) => /(_ids?|^ids)$/.test(n);
      assert.deepEqual([...fields, ...queried].filter((n) => isReference(n) && !REFERENCES[n] && !NOT_REFERENCES[n]).sort(), [], 'fields that may point to another record (REFERENCES)');
      assert.deepEqual([...queried].filter((n) => isReference(n) && !QUERY.includes(n)), [], 'query parameters that may point to another record (QUERY)');
    });

    await t.test('two companies with records in every table', async () => {
      b = await fill('buchenholz');
      await b.http.get('/api/dashboard'); // writes what is due of the recurring records, so that the answers stay the same from here on
      for (const [, p] of comparable) alone.set(p, steady(await clientFor(p).get(plain(p), { raw: true })));
      const before = await db.all('SELECT sequencename AS name, COALESCE(last_value, 0) AS last FROM pg_sequences WHERE schemaname=current_schema()');
      for (const [i, s] of sequences.entries()) await db.get('SELECT setval(?::regclass, ?)', s.name, FIRST + (i + 1) * 10000);
      a = await fill(MARK);
      for (const s of before) await db.get('SELECT setval(?::regclass, ?, ?)', s.name, Math.max(1, Number(s.last)), Number(s.last) > 0);

      const columns = await db.all("SELECT table_name AS t, column_name AS c, data_type AS type FROM information_schema.columns WHERE table_schema=current_schema() ORDER BY table_name, ordinal_position");
      tables = [...new Set(columns.map((c) => c.t))].map((table) => {
        const row = `ROW(${columns.filter((c) => c.t === table).map((c) => (c.type === 'bytea' ? `md5("${c.c}")` : `"${c.c}"`)).join(',')})::text`;
        return { table, sql: `SELECT count(*)::int AS n, md5(coalesce(string_agg(r, '|' ORDER BY r), '')) AS sum FROM (SELECT ${row} AS r FROM "${table}") x WHERE r ~ '(^|[^0-9a-zA-Z])91[0-9]{7}($|[^0-9a-zA-Z])'` };
      });
      baseline = await rowsOfA();
      const empty = Object.keys(baseline).filter((table) => baseline[table].startsWith('0:') && !WITHOUT_COMPANY.includes(table));
      assert.deepEqual(empty, [], 'tables without a row of company A: fill() has to create one, otherwise a leak from there stays unseen');
    });

    await t.test('reading: the other company changes nothing in any answer', async () => {
      for (const [, p] of comparable) {
        const res = await send(`GET ${p}`, 'GET', plain(p));
        if (res.status >= 400) report(`GET ${p}`, `${res.status} with own IDs: this proves nothing`);
        const [now, then] = [steady(res), String(alone.get(p))];
        const at = [...now].findIndex((ch, i) => ch !== then[i]);
        if (now !== then) report(`GET ${p}`, `differs from the answer before the other company existed: …${now.slice(Math.max(0, at - 60), at + 60)}… instead of …${then.slice(Math.max(0, at - 60), at + 60)}…`);
      }
      await checkRows('reading');
      finish();
    });

    await t.test('the one-time link to all data belongs to one company', async () => {
      const url = `/api/exports/company/${a.exportKey}`;
      assert.equal((await send('GET /api/exports/company/{key}', 'GET', url)).status, 404);
      const own = await a.http.get(url, { raw: true });
      assert.equal(own.status, 200, 'the link was valid');
      assert.ok(leaksIn({ ...own, headers: [] }, '').length > 100, 'and the check finds the company in it');
      const { url: mine } = await ok(b.http.post('/api/exports/company'));
      assert.equal((await send('GET /api/exports/company/{key}', 'GET', mine)).status, 200);
      await checkRows('GET /api/exports/company/{key}');
      finish();
    });

    await t.test('reading with the IDs of the other company', async () => {
      for (const [, p] of gets) {
        const label = `GET ${p}`;
        for (const url of foreignAddresses(p)) {
          const res = await send(label, 'GET', url);
          if (res.status < 400 && !SILENT[label]) report(label, `${res.status} for a foreign ID (${url})`);
        }
        if (p.includes('{key}')) continue;
        for (const name of QUERY) await send(label, 'GET', `${addressOf(p, (kind) => b[kind])}?entity=invoice&${name}=${a[REFERENCES[name]]}`);
        // Only a part of the mark: an answer may repeat the search text
        await send(label, 'GET', `${addressOf(p, (kind) => b[kind])}?q=${MARK.slice(0, 6)}`);
      }
      await checkRows('reading');
      finish();
    });

    await t.test('a PDF shows its own company, so that the other one would be found in it too', async () => {
      const pdfs = gets.filter(([, p]) => p.endsWith('/pdf'));
      assert.ok(pdfs.length >= 6);
      for (const [, p] of pdfs) {
        const res = await send(`GET ${p}`, 'GET', plain(p));
        assert.equal(res.data.subarray(0, 5).toString(), '%PDF-', p);
        assert.ok(textOf(res).includes(b.text), p);
      }
      finish();
    });

    await t.test('roles within one company', async () => {
      await rolesWithin(comparable.map(([, p]) => p));
      finish();
    });

    await t.test('another company cannot be chosen by header or cookie', async () => {
      for (const [name, client] of Object.entries({ 'X-Company-Id': b.phone, Cookie: b.http })) {
        const choice = name === 'Cookie' ? undefined : { [name]: String(a.company) };
        if (!choice) client.cookies.set('belegbaum_company', String(a.company));
        for (const url of ['/api/clients', '/api/settings/company', '/api/companies/users', '/api/invoices', '/api/auth/me']) {
          const res = await client.get(url, { headers: choice, raw: true });
          assert.deepEqual(leaksIn(res, ''), [], `${name} ${url}`);
          assert.equal(res.status, 200);
        }
        client.cookies.delete('belegbaum_company');
      }
    });

    await t.test('operation of the installation is closed', async () => {
      for (const [m, p] of all.filter(([, x]) => INSTANCE.test(x))) {
        const res = await send(`${m} ${p}`, m, p.replace(/\{\w+\}/g, '1'));
        if (res.status !== 403) report(`${m} ${p}`, `${res.status} instead of 403`);
      }
      await checkRows('operation');
      finish();
    });

    await t.test('writing with the IDs of the other company', async () => {
      for (const [label, c] of Object.entries(CASES)) {
        const [method, p] = label.split(' ');
        /** @param {Record<string, any>} ids @param {Record<string, any>} [foreign] */
        const request = (ids, foreign = {}) => {
          const fields = (c.form || c.body || (() => ({})))({ ...b, ...ids });
          const put = (o) => Object.assign(o, foreign);
          put(fields);
          // Line items and bank matches carry IDs of their own
          for (const list of ['items', 'matches']) if (Array.isArray(fields[list])) fields[list].forEach((x) => typeof x === 'object' && put(x));
          return c.form ? { form: formOf(fields, c.file && c.file(), c.file ? 'rechnung.xml' : 'beleg.pdf'), allowed: c.status } : { body: fields, allowed: c.status };
        };
        let ids = c.own ? await c.own() : {};
        const own = () => addressOf(p, (kind) => ({ ...b, ...ids })[kind]);

        // 1. A foreign ID in the address, the rest of the request valid
        for (const url of foreignAddresses(p, ids)) {
          const res = await send(label, method, url, request(ids));
          if (res.status < 400 && !SILENT[label]) report(label, `${res.status} for a foreign ID (${url})`);
        }

        // 2. Foreign IDs in the fields: all at once. If that is refused, in halves, until the refused fields stand alone and all others
        // have been accepted. Without effect for a request that is refused in any case.
        const succeeds = (res) => (c.status ? c.status.includes(res.status) : res.status < 300);
        const withForeign = async (refs) => {
          const res = await send(label, method, own(), request(ids, Object.fromEntries(refs)));
          if (res.status < 300) {
            if (c.own) ids = await c.own();
          } else if (refs.length > 1 && !c.status && !c.once) {
            await withForeign(refs.slice(0, refs.length / 2));
            await withForeign(refs.slice(refs.length / 2));
          }
          return res;
        };
        let res = method === 'DELETE' ? null : await withForeign(Object.entries({ ...REFERENCES, ...c.refs }).map(([name, kind]) => [name, valueOf(a, kind)]));

        // 3. The same request with own IDs succeeds, otherwise 1 and 2 would prove nothing
        if (!c.once || !res) res = await send(label, method, own(), request(ids));
        if (!succeeds(res)) report(label, `${res.status} with own IDs: this proves nothing. ${textOf(res).split('\n')[1].slice(0, 200)}`);
        await checkRows(label);
      }
      finish();
    });
  } finally {
    for (const s of sequences) await db.get('SELECT setval(?::regclass, GREATEST(?::bigint, min_value), ?) FROM pg_sequences WHERE schemaname=current_schema() AND sequencename=?', s.name, s.last, Number(s.last) > 0, s.name);
    await helper.reset();
    await app.close();
  }
});

/** The address with IDs of A: all of them, and with several each one on its own beside IDs of B. */
function foreignAddresses(p, ids = {}) {
  const own = { ...b, ...ids };
  const n = idCount(p);
  if (!n) return [];
  const out = [addressOf(p, (kind) => a[kind])];
  if (n > 1) for (let i = 0; i < n; i++) out.push(addressOf(p, (kind, pos) => (pos === i ? a : own)[kind]));
  return out;
}
