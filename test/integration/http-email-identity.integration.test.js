'use strict';

/**
 * E2E: bind email addresses only with proof (security audit 2026-12-09, finding 4).
 * - Team: new addresses are invited, the person creates their account with their own password via the link.
 * - With mail confirmation the inviting person does not see the link for new addresses, it goes only to the address.
 * - Profile: with mail confirmation a new address applies only after the link to this address.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;

async function loggedIn(email, password = PASSWORD) {
  const c = app.client();
  await c.login(email, password);
  return c;
}

/** Record system mails (without SMTP only in the log) during `fn`; mail confirmation is on meanwhile. */
async function withVerifyMails(fn) {
  process.env.BELEGBAUM_REGISTRATION_VERIFY = '1';
  const mails = [];
  const orig = console.log;
  console.log = (line, ...rest) => {
    if (typeof line === 'string' && line.includes('System mail')) mails.push(JSON.parse(line));
    else orig(line, ...rest);
  };
  try {
    await fn(mails);
  } finally {
    console.log = orig;
    delete process.env.BELEGBAUM_REGISTRATION_VERIFY;
  }
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  await seedUser({ email: 'id-owner@test.de', companyName: 'Identität GmbH' });
  owner = await loggedIn('id-owner@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('new team address: only an invitation, the person creates the account with their own password', opts, async () => {
  const invite = await owner.post('/api/companies/users', { email: 'Neu@Team.de', role: 'accountant', password: 'Vom-Admin-gewaehlt-1' });
  assert.equal(invite.status, 202);
  assert.equal(invite.data.data.new_account, true);
  assert.equal(invite.data.data.link_withheld, false, 'without mail confirmation the inviting person gets the link');
  assert.equal(await db.get("SELECT id FROM users WHERE email='neu@team.de'"), undefined, 'no account before accepting');
  assert.equal((await app.client().post('/api/auth/login', { email: 'neu@team.de', password: 'Vom-Admin-gewaehlt-1' })).status, 401);

  const token = invite.data.data.link.split('/invite/')[1];
  const preview = await app.client().post('/api/auth/invite/preview', { token });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.data.email, 'neu@team.de');
  assert.equal(preview.data.data.account_exists, false);
  assert.equal((await app.client().post('/api/auth/invite/preview', { token: 'x'.repeat(40) })).status, 404);
  // ?optional=1: invalid link without an error status, with a message (acceptance page without console errors)
  const soft = await app.client().post('/api/auth/invite/preview?optional=1', { token: 'x'.repeat(40) });
  assert.equal(soft.status, 200);
  assert.equal(soft.data.data, null);
  assert.equal(soft.data.status, 404);
  assert.equal(soft.data.error, 'Einladung nicht gefunden oder bereits angenommen');
  assert.equal((await app.client().post('/api/auth/invite/preview?optional=1', { token })).data.data.email, 'neu@team.de');

  const person = app.client();
  const joined = await person.post('/api/auth/invite/register', { token, password: 'Eigenes-Passwort-42', name: 'Neue Person' });
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  const me = (await person.get('/api/auth/me')).data;
  assert.equal(me.user.email, 'neu@team.de');
  assert.equal(me.role, 'accountant');
  assert.equal((await app.client().post('/api/auth/invite/register', { token, password: 'Noch-ein-Passwort-7' })).status, 404, 'link only once');
  assert.equal((await app.client().post('/api/auth/login', { email: 'neu@team.de', password: 'Vom-Admin-gewaehlt-1' })).status, 401);
  await loggedIn('neu@team.de', 'Eigenes-Passwort-42');
});

test('invitation for a new address: the account exists by now → 409, sign in and accept', opts, async () => {
  const invite = await owner.post('/api/companies/users', { email: 'spaeter@team.de', role: 'member' });
  const token = invite.data.data.link.split('/invite/')[1];
  await seedUser({ email: 'spaeter@team.de', companyName: 'Eigene GmbH' });
  assert.equal((await app.client().post('/api/auth/invite/register', { token, password: 'Eigenes-Passwort-42' })).status, 409);
  const preview = await app.client().post('/api/auth/invite/preview', { token });
  assert.equal(preview.data.data.account_exists, true);
  const person = await loggedIn('spaeter@team.de');
  assert.equal((await person.post('/api/auth/invite/accept', { token })).status, 200);
});

test('with mail confirmation: the link for new addresses goes only to the address, not to the inviting person', opts, async () => {
  await withVerifyMails(async (mails) => {
    const invite = await owner.post('/api/companies/users', { email: 'postfach@team.de', role: 'member' });
    assert.equal(invite.status, 202);
    assert.equal(invite.data.data.link, '', 'no link for the inviting person');
    assert.equal(invite.data.data.link_withheld, true);
    const mail = mails.find((m) => m.to === 'postfach@team.de');
    assert.ok(mail, 'invitation through the mail server of the instance');
    const token = /#\/invite\/([\w-]+)/.exec(mail.text)[1];
    const joined = await app.client().post('/api/auth/invite/register', { token, password: 'Eigenes-Passwort-42' });
    assert.equal(joined.status, 201);

    // Existing accounts: the link stays visible (only the account itself can accept anyway)
    await seedUser({ email: 'bekannt@team.de', companyName: 'Bekannt GmbH' });
    const known = await owner.post('/api/companies/users', { email: 'bekannt@team.de', role: 'member' });
    assert.equal(known.data.data.new_account, false);
    assert.ok(known.data.data.link.includes('/#/invite/'));
  });
});

test('an admin address cannot be taken through an invitation either', opts, async () => {
  const { ADMIN_EMAIL } = require('../helpers/httpApp');
  assert.equal((await owner.post('/api/companies/users', { email: ADMIN_EMAIL, role: 'member' })).status, 403);
});

test('profile address with mail confirmation: applies only after the link, only for the own account', opts, async () => {
  await seedUser({ email: 'wechsel@test.de', companyName: 'Wechsel GmbH' });
  await seedUser({ email: 'dritter@test.de', companyName: 'Dritter GmbH' });
  const user = await loggedIn('wechsel@test.de');
  await withVerifyMails(async (mails) => {
    const res = await user.put('/api/settings/profile', { email: 'Neu-Wechsel@test.de', current_password: PASSWORD });
    assert.equal(res.status, 200);
    assert.equal(res.data.email_pending, 'neu-wechsel@test.de');
    assert.equal(res.data.data.email, 'wechsel@test.de', 'the address stays until it is confirmed');
    assert.equal((await app.client().post('/api/auth/login', { email: 'neu-wechsel@test.de', password: PASSWORD })).status, 401);
    assert.ok(mails.some((m) => m.to === 'wechsel@test.de' && /angefordert/.test(m.subject)), 'notice to the previous address');
    const mail = mails.find((m) => m.to === 'neu-wechsel@test.de');
    const token = /#\/email-confirm\/([\w-]+)/.exec(mail.text)[1];

    assert.equal((await app.client().post('/api/auth/email/confirm', { token })).status, 401, 'only signed in');
    const third = await loggedIn('dritter@test.de');
    assert.equal((await third.post('/api/auth/email/confirm', { token })).status, 400, 'only the requesting account');
    assert.equal((await third.get('/api/auth/me')).data.user.email, 'dritter@test.de');

    const ok = await user.post('/api/auth/email/confirm', { token });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.data.email, 'neu-wechsel@test.de');
    assert.equal((await user.get('/api/auth/me')).data.user.email, 'neu-wechsel@test.de', 'session renewed');
    assert.equal((await user.post('/api/auth/email/confirm', { token })).status, 400, 'link only once');
    await loggedIn('neu-wechsel@test.de');

    // A new change invalidates the previous link; if the address has been taken in the meantime, the link is not valid
    mails.length = 0;
    await user.put('/api/settings/profile', { email: 'erst@test.de', current_password: PASSWORD });
    const first = /#\/email-confirm\/([\w-]+)/.exec(mails.find((m) => m.to === 'erst@test.de').text)[1];
    await user.put('/api/settings/profile', { email: 'zweit@test.de', current_password: PASSWORD });
    const second = /#\/email-confirm\/([\w-]+)/.exec(mails.find((m) => m.to === 'zweit@test.de').text)[1];
    assert.equal((await user.post('/api/auth/email/confirm', { token: first })).status, 400, 'the older link is no longer valid');
    await seedUser({ email: 'zweit@test.de', companyName: 'Zweit GmbH' });
    assert.equal((await user.post('/api/auth/email/confirm', { token: second })).status, 409);
  });
});

test('profile address without mail confirmation: changes at once as before', opts, async () => {
  await seedUser({ email: 'sofort@test.de', companyName: 'Sofort GmbH' });
  const user = await loggedIn('sofort@test.de');
  const res = await user.put('/api/settings/profile', { email: 'sofort-neu@test.de', current_password: PASSWORD });
  assert.equal(res.status, 200);
  assert.equal(res.data.email_pending, undefined);
  assert.equal(res.data.data.email, 'sofort-neu@test.de');
});
