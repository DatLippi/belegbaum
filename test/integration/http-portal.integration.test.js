'use strict';

/**
 * E2E: customer portal via the HTTP API – its own sign-in, only the client's own and no
 * internal (draft) documents, quote acceptance with an e-signature, paying, disabling.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const PORTAL_PW = 'portal-geheim';

let app;
let owner;
let k1; // Client with portal access
let k2; // another client of the same company
let inv1;
let inv2;
let draft1;
let quote1;
let draftQuote1;

const item = { description: 'Wartung', quantity: 1, unit_price: 100, tax_rate: 19 };

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'chef@test.de', companyName: 'Portal GmbH' });
  owner = app.client();
  await owner.login('chef@test.de');
  k1 = (await owner.post('/api/clients', { name: 'Kunde Eins', email: 'eins@kunde.de' })).data.data;
  k2 = (await owner.post('/api/clients', { name: 'Kunde Zwei', email: 'zwei@kunde.de' })).data.data;
  assert.equal((await owner.post(`/api/clients/${k1.id}/portal`, { enabled: true, password: PORTAL_PW })).status, 200);

  inv1 = (await owner.post('/api/invoices', { client_id: k1.id, items: [item] })).data.data;
  inv2 = (await owner.post('/api/invoices', { client_id: k2.id, items: [item] })).data.data;
  draft1 = (await owner.post('/api/invoices', { client_id: k1.id, items: [item] })).data.data;
  await owner.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [inv1.id, inv2.id] });
  quote1 = (await owner.post('/api/quotes', { client_id: k1.id, items: [item] })).data.data;
  draftQuote1 = (await owner.post('/api/quotes', { client_id: k1.id, items: [item] })).data.data;
  await owner.post(`/api/quotes/${quote1.id}/status`, { status: 'sent' });
});

test.after(async () => {
  if (app) await app.close();
});

async function portalLogin(email = 'eins@kunde.de', password = PORTAL_PW) {
  const p = app.client();
  const res = await p.post('/api/portal/login', { email, password });
  return { p, res };
}

test('portal sign-in: a sign-in of its own, separate from the administration', opts, async () => {
  assert.equal((await portalLogin('eins@kunde.de', 'falsch')).res.status, 401);
  assert.equal((await portalLogin('zwei@kunde.de', PORTAL_PW)).res.status, 401, 'client without portal access');
  const { p, res } = await portalLogin('EINS@kunde.de');
  assert.equal(res.status, 200, 'email address regardless of upper/lower case');
  assert.equal(res.data.client.name, 'Kunde Eins');
  assert.equal((await p.get('/api/portal/me')).status, 200);
  // A portal session does not open the administration API
  assert.equal((await p.get('/api/clients')).status, 401);
  assert.equal((await p.get('/api/invoices')).status, 401);
  // An administration session does not open the portal
  assert.equal((await owner.get('/api/portal/me')).status, 401);
});

test('the portal only shows own documents that have been sent', opts, async () => {
  const { p } = await portalLogin();
  const list = (await p.get('/api/portal/invoices')).data.data;
  assert.deepEqual(
    list.map((i) => i.id),
    [inv1.id]
  );
  assert.equal((await p.get(`/api/portal/invoices/${inv1.id}`)).status, 200);
  const pdf = await p.get(`/api/portal/invoices/${inv1.id}/pdf`, { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');

  // a foreign invoice (other client) and the client's own draft are invisible
  for (const id of [inv2.id, draft1.id]) {
    assert.equal((await p.get(`/api/portal/invoices/${id}`)).status, 404, `invoice ${id}`);
    assert.equal((await p.get(`/api/portal/invoices/${id}/pdf`)).status, 404);
    assert.equal((await p.post(`/api/portal/invoices/${id}/pay`)).status, 404);
  }

  const quotes = (await p.get('/api/portal/quotes')).data.data;
  assert.deepEqual(
    quotes.map((q) => q.id),
    [quote1.id],
    'a draft quote is not shown'
  );
  assert.equal((await p.get(`/api/portal/quotes/${draftQuote1.id}`)).status, 404);
  assert.equal((await p.get(`/api/portal/quotes/${draftQuote1.id}/pdf`)).status, 404);

  const summary = (await p.get('/api/portal/summary')).data.data;
  assert.equal(summary.open, 119);
});

test('accept a quote with an e-signature (not drafts)', opts, async () => {
  const { p } = await portalLogin();
  const signature = { signer_name: 'Erika Eins', signature_data: 'data:image/png;base64,iVBORw0KGgo=' };
  assert.equal((await p.post(`/api/portal/quotes/${quote1.id}/accept`, { signer_name: 'Erika Eins' })).status, 400, 'signature is missing');
  assert.equal((await p.post(`/api/portal/quotes/${draftQuote1.id}/accept`, signature)).status, 404);
  const res = await p.post(`/api/portal/quotes/${quote1.id}/accept`, signature);
  assert.equal(res.status, 200);
  assert.equal((await owner.get(`/api/quotes/${quote1.id}`)).data.data.status, 'approved');
  assert.equal((await p.get(`/api/portal/quotes/${quote1.id}`)).data.data.signature.signer_name, 'Erika Eins');
  assert.equal((await owner.get(`/api/quotes/${draftQuote1.id}`)).data.data.status, 'draft');
});

test('paying: bank transfer details, paid invoice rejected', opts, async () => {
  const { p } = await portalLogin();
  const pay = await p.post(`/api/portal/invoices/${inv1.id}/pay`);
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  assert.ok(Array.isArray(pay.data.data.gateways));
  assert.ok(JSON.stringify(pay.data.data).includes(inv1.number), 'the payment reference contains the invoice number');

  await owner.post('/api/payments', { client_id: k1.id, invoice_id: inv1.id, amount: 119 });
  assert.equal((await p.post(`/api/portal/invoices/${inv1.id}/pay`)).status, 400);
  const history = (await p.get('/api/portal/payments')).data.data;
  assert.equal(history.length, 1);
  assert.equal(history[0].invoice_number, inv1.number);
});

test('deactivating the access also ends running portal sessions', opts, async () => {
  const { p } = await portalLogin();
  assert.equal((await p.get('/api/portal/me')).status, 200);
  assert.equal((await owner.post(`/api/clients/${k1.id}/portal`, { enabled: false })).status, 200);
  assert.equal((await p.get('/api/portal/me')).status, 401);
  assert.equal((await portalLogin()).res.status, 401);
});

test('same email address at several companies: choice of company instead of the first match', opts, async () => {
  const MAIL = 'mehrfach@kunde.de';
  const withPortal = async (ownerClient, name, password) => {
    const c = (await ownerClient.post('/api/clients', { name, email: MAIL })).data.data;
    assert.equal((await ownerClient.post(`/api/clients/${c.id}/portal`, { enabled: true, password })).status, 200);
    return c;
  };
  const a = await withPortal(owner, 'Mehrfach bei A', PORTAL_PW);
  await seedUser({ email: 'chef-b@test.de', companyName: 'Zweite Firma AG' });
  const ownerB = app.client();
  await ownerB.login('chef-b@test.de');
  const b = await withPortal(ownerB, 'Mehrfach bei B', PORTAL_PW);
  const invB = (await ownerB.post('/api/invoices', { client_id: b.id, items: [item] })).data.data;
  await ownerB.post(`/api/invoices/${invB.id}/status`, { status: 'sent' });
  // Third company: same email, different password – does not appear in the selection
  await seedUser({ email: 'chef-c@test.de', companyName: 'Dritte Firma KG' });
  const ownerC = app.client();
  await ownerC.login('chef-c@test.de');
  const c = await withPortal(ownerC, 'Mehrfach bei C', 'anderes-passwort');

  // The password matches at A and B: selection, no session yet
  const { p, res } = await portalLogin(MAIL);
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.data.choose.map((o) => [o.client_id, o.company_name]),
    [
      [a.id, 'Portal GmbH'],
      [b.id, 'Zweite Firma AG'],
    ]
  );
  assert.equal(res.data.client, undefined);
  assert.equal((await p.get('/api/portal/me')).status, 401);

  // Selection B: session and documents only of company B
  assert.equal((await p.post('/api/portal/login', { email: MAIL, password: PORTAL_PW, client_id: b.id })).status, 200);
  assert.equal((await p.get('/api/portal/me')).data.company.name, 'Zweite Firma AG');
  assert.deepEqual(
    (await p.get('/api/portal/invoices')).data.data.map((i) => i.id),
    [invB.id]
  );

  // client_id can only be selected with the matching password
  assert.equal((await portalLogin(MAIL, 'falsch')).res.status, 401);
  const pick = (clientId) => app.client().post('/api/portal/login', { email: MAIL, password: PORTAL_PW, client_id: clientId });
  assert.equal((await pick(c.id)).status, 401, 'company with another password');
  assert.equal((await pick(k2.id)).status, 401, 'client with another email address');

  // Unique match: direct sign-in without a selection
  const direct = await portalLogin(MAIL, 'anderes-passwort');
  assert.equal(direct.res.status, 200);
  assert.equal(direct.res.data.client.id, c.id);
  assert.equal((await owner.post(`/api/clients/${a.id}/portal`, { enabled: false })).status, 200);
  const single = await portalLogin(MAIL);
  assert.equal(single.res.data.client.id, b.id, 'deactivated access does not count');
});
