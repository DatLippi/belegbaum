'use strict';

/**
 * E2E: domain logic and stored data – formula injection in exports,
 * quote acceptance only once and only for open quotes, encrypted credentials, archive/team list by
 * module right, period lock and log entry in bank matching.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD, holdClock } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let company;
let db;

const item = { description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 };
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'daten@test.de', companyName: 'Daten GmbH' })).company;
  owner = app.client();
  await owner.login('daten@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('2.7: exports defuse formulas, DATEV lines stay intact', opts, async () => {
  const evil = (await owner.post('/api/clients', { name: '=HYPERLINK("https://boese.example";"Klick")', phone: '+49 30 1234-5' })).data.data;
  const inv = (await owner.post('/api/invoices', { client_id: evil.id, items: [item] })).data.data;
  await owner.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });

  const clients = (await owner.get('/api/exports/clients.csv')).data;
  assert.ok(clients.includes(`"'=HYPERLINK(""https://boese.example"";""Klick"")"`), 'formula with a leading apostrophe');
  assert.ok(clients.includes('+49 30 1234-5') && !clients.includes("'+49"), 'phone number unchanged');

  const datev = (await owner.get('/api/exports/datev.csv')).data;
  const line = datev.split('\r\n').find((l) => l.includes(inv.number));
  assert.ok(line, 'posting line present');
  assert.equal(line.split(';').length, 125, 'a semicolon in the name does not split the line');
  assert.ok(line.includes("'=HYPERLINK("), 'formula in the posting text defused');
});

test('2.8: a quote can be accepted only once, only when open and not expired – with an archive snapshot', opts, async () => {
  const k = (await owner.post('/api/clients', { name: 'Angebotskunde', email: 'angebot@kunde.de' })).data.data;
  const quote = async (extra = {}) => {
    const q = (await owner.post('/api/quotes', { client_id: k.id, items: [item], ...extra })).data.data;
    return (await owner.get(`/api/quotes/${q.id}`)).data.data;
  };
  const anon = app.client();
  const approve = (q) => anon.post(`/api/public/quote/${q.public_token}/approve`, { signer_name: 'Erika' });
  const signatures = async (q) => (await db.get("SELECT COUNT(*) AS n FROM signatures WHERE entity='quote' AND entity_id=?", q.id)).n;

  const open = await quote({ valid_until: day(10) });
  await owner.post(`/api/quotes/${open.id}/status`, { status: 'sent' });
  assert.equal((await approve(open)).status, 200);
  assert.equal((await owner.get(`/api/quotes/${open.id}`)).data.data.status, 'approved');
  const again = await approve(open);
  assert.equal(again.status, 400, 'second acceptance');
  assert.match(again.data.error, /bereits angenommen/);
  assert.equal(await signatures(open), 1, 'only one signature');
  const archived = await db.get("SELECT status FROM archive_documents WHERE entity='quote' AND entity_id=? ORDER BY version DESC LIMIT 1", open.id);
  assert.equal(archived.status, 'approved', 'GoBD snapshot after the acceptance');

  const expired = await quote({ valid_until: day(-1) });
  await owner.post(`/api/quotes/${expired.id}/status`, { status: 'sent' });
  const exp = await approve(expired);
  assert.equal(exp.status, 400);
  assert.match(exp.data.error, /abgelaufen/);

  const converted = await quote();
  assert.equal((await owner.post(`/api/quotes/${converted.id}/convert`)).status, 200);
  assert.equal((await approve(converted)).status, 400, 'converted');
  assert.equal((await owner.get(`/api/quotes/${converted.id}`)).data.data.status, 'converted', 'the status does not jump back');
  assert.equal(await signatures(converted), 0);

  // Customer portal: the same rules
  assert.equal((await owner.post(`/api/clients/${k.id}/portal`, { enabled: true, password: 'portal-pw-123' })).status, 200);
  const p = app.client();
  assert.equal((await p.post('/api/portal/login', { email: 'angebot@kunde.de', password: 'portal-pw-123' })).status, 200);
  const sig = { signer_name: 'Erika', signature_data: 'data:image/png;base64,AAAA' };
  assert.equal((await p.post(`/api/portal/quotes/${expired.id}/accept`, sig)).status, 400, 'expired');
  assert.equal((await p.post(`/api/portal/quotes/${open.id}/accept`, sig)).status, 400, 'already accepted');
});

test('2.9: TOTP secret, SMTP password and old Stripe keys are encrypted; old data stays readable', opts, async (t) => {
  holdClock(t);
  const totp = require('../../src/totp');
  const { isSealed, openText } = require('../../src/secretBox');
  const codeAt = (secret, steps = 0) => totp.totp(secret, Date.now() + steps * 30000);
  const { user } = await seedUser({ email: 'tfa-krypto@test.de', companyName: 'Krypto GmbH' });
  const c = app.client();
  await c.login('tfa-krypto@test.de');
  const { secret } = (await c.post('/api/2fa/setup')).data.data;
  const stored = (await db.get('SELECT totp_secret FROM users WHERE id=?', user.id)).totp_secret;
  assert.ok(isSealed(stored), 'TOTP secret stored encrypted');
  assert.ok(!stored.includes(secret));
  assert.equal((await c.post('/api/2fa/enable', { password: 'geheim123', token: codeAt(secret, -1) })).status, 200);
  assert.equal((await app.client().post('/api/auth/login', { email: 'tfa-krypto@test.de', password: PASSWORD, totp: codeAt(secret, 0) })).status, 200);

  // Older data (plain text from the time before encryption) still works …
  await db.run('UPDATE users SET totp_secret=?, totp_last_step=NULL WHERE id=?', secret, user.id);
  assert.equal((await app.client().post('/api/auth/login', { email: 'tfa-krypto@test.de', password: PASSWORD, totp: codeAt(secret, 1) })).status, 200);
  await db.run(`UPDATE companies SET smtp_pass='smtp-alt', stripe_secret='sk_test_alt', stripe_webhook_secret='whsec_alt' WHERE id=?`, company.id);

  // … and is encrypted on start – only with an explicitly set BELEGBAUM_SECRET
  const { sealLegacySecrets } = require('../../src/securityChecks');
  assert.equal(await sealLegacySecrets({}), 0, 'without an own secret no re-encryption with the development key');
  assert.ok((await sealLegacySecrets({ BELEGBAUM_SECRET: 'gesetzt' })) >= 4);
  const u = await db.get('SELECT totp_secret FROM users WHERE id=?', user.id);
  assert.equal(openText(u.totp_secret), secret);
  const row = await db.get('SELECT smtp_pass, stripe_secret, stripe_webhook_secret FROM companies WHERE id=?', company.id);
  for (const f of ['smtp_pass', 'stripe_secret', 'stripe_webhook_secret']) assert.ok(isSealed(row[f]), `${f} encrypted`);
  assert.equal(openText(row.smtp_pass), 'smtp-alt');

  // Old Stripe data is decrypted before the test/live detection
  const gateways = (await owner.get('/api/gateways')).data.data;
  const stripe = gateways.find((g) => g.gateway === 'stripe' || g.id === 'stripe');
  assert.ok(stripe, 'Stripe entry present');
  assert.ok(JSON.stringify(stripe).includes('"test_mode":true'), 'sk_test recognised');
  assert.ok(!JSON.stringify(gateways).includes('sk_test_alt'), 'the secret is not delivered');
});

test('3.11: archive contents only with the read right for the kind of document, team list without email addresses for members', opts, async () => {
  const k = (await owner.post('/api/clients', { name: 'Archivkunde' })).data.data;
  const inv = (await owner.post('/api/invoices', { client_id: k.id, items: [item] })).data.data;
  const { user } = await seedUser({ email: 'pruefer@test.de', companyId: company.id, role: 'member' });
  assert.equal((await owner.put(`/api/companies/users/${user.id}`, { role: 'member', permissions: { invoices: 'none' } })).status, 200);
  const m = app.client();
  await m.login('pruefer@test.de');

  assert.equal((await owner.get(`/api/audit/archive/invoice/${inv.id}/1`)).status, 200, 'the owner sees the content');
  assert.equal((await m.get(`/api/audit/archive/invoice/${inv.id}/1`)).status, 403);
  assert.equal((await m.get(`/api/audit/archive/invoice/${inv.id}/1/pdf`)).status, 403);
  assert.equal((await m.get(`/api/audit/archive/invoice/${inv.id}`)).status, 403);
  assert.equal((await m.get('/api/audit/archive?entity=invoice')).status, 403);
  const list = (await m.get('/api/audit/archive')).data.data;
  assert.ok(list.length > 0 && list.every((r) => r.entity !== 'invoice'), 'list without invoices');
  const exp = (await m.get('/api/audit/export')).data;
  assert.ok(exp.archive.every((r) => r.entity !== 'invoice'));
  assert.deepEqual(exp.archive_omitted, ['invoice', 'delivery_note']);
  assert.equal((await m.get('/api/audit/verify')).status, 200, 'log/chain stay readable');

  const team = (await m.get('/api/companies/users')).data.data;
  assert.ok(team.length >= 2);
  for (const u of team) {
    assert.equal(u.email, undefined, 'no email address for members');
    assert.equal(u.permissions, undefined);
  }
  assert.ok((await owner.get('/api/companies/users')).data.data.every((u) => u.email), 'the owner sees email addresses');
});

test('3.13: bank reconciliation with period lock, log and without double booking; change of the lock logged', opts, async () => {
  const k = (await owner.post('/api/clients', { name: 'Zahler AG' })).data.data;
  const inv = (await owner.post('/api/invoices', { client_id: k.id, items: [item] })).data.data;
  await owner.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });
  const csv = `Buchungstag;Betrag;Name;Verwendungszweck\n05.01.2021;119,00;Zahler AG;${inv.number}\n${day(0)};119,00;Zahler AG;${inv.number}`;
  assert.equal((await owner.post('/api/banks/import', { csv })).status, 201);
  const txns = (await owner.get('/api/banks')).data.data;
  const old = txns.find((t) => String(t.booking_date).startsWith('2021'));
  const current = txns.find((t) => !String(t.booking_date).startsWith('2021'));

  assert.equal((await owner.put('/api/settings/company', { lock_date: '2021-12-31', lock_note: 'Jahresabschluss' })).status, 200);
  const lockLog = await db.get("SELECT message FROM activity_log WHERE company_id=? AND action='lock_date' ORDER BY id DESC LIMIT 1", company.id);
  assert.match(lockLog.message, /keine → 2021-12-31 \(Jahresabschluss\)/);

  assert.equal((await owner.post(`/api/banks/${old.id}/match`, { invoice_id: inv.id })).status, 423, 'locked period');
  const auto = (await owner.post('/api/banks/auto-match')).data.data;
  assert.equal(auto.matched_count, 1, 'only the transaction in the open period');
  assert.deepEqual(auto.skipped.map((s) => s.transaction_id), [old.id], 'locked transaction skipped, the run does not abort');
  assert.equal((await owner.post(`/api/banks/${current.id}/match`, { invoice_id: inv.id })).status, 409, 'no double booking');

  const payments = (await owner.get(`/api/invoices/${inv.id}`)).data.data.payments;
  assert.equal(payments.length, 1);
  const payLog = await db.get("SELECT message FROM activity_log WHERE company_id=? AND entity='payment' AND entity_id=?", company.id, payments[0].id);
  assert.match(payLog.message, /per Bankabgleich auf Rechnung/);
  const snap = await db.get("SELECT status FROM archive_documents WHERE entity='invoice' AND entity_id=? ORDER BY version DESC LIMIT 1", inv.id);
  assert.equal(snap.status, 'paid', 'GoBD snapshot after the payment');

  assert.equal((await owner.put('/api/settings/company', { lock_date: '', lock_reason: 'Test: Sperre zurücknehmen' })).status, 200);
  const unlock = await db.get("SELECT message FROM activity_log WHERE company_id=? AND action='lock_date' ORDER BY id DESC LIMIT 1", company.id);
  assert.match(unlock.message, /2021-12-31 → keine/, 'taking it back is logged too');
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('period lock only forwards: correction only by the owner within 24 h with a reason, fixed afterwards', opts, async () => {
  const { user } = await seedUser({ email: 'sperre-admin@test.de', companyId: company.id, role: 'admin' });
  assert.ok(user.id);
  const admin = app.client();
  await admin.login('sperre-admin@test.de');
  const put = (c, body) => c.put('/api/settings/company', body);

  assert.equal((await put(admin, { lock_date: '2022-12-31' })).status, 200, 'the administrator may move it forwards too');
  assert.equal((await put(admin, { lock_date: '2022-06-30', lock_reason: 'x' })).status, 403, 'backwards only the owner');
  const token = (await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'Sperre' })).data.data.token;
  const api = app.client();
  api.headers.Authorization = `Bearer ${token}`;
  assert.equal((await put(api, { lock_date: '', lock_reason: 'x' })).status, 403, 'not by API token');
  const noReason = await put(owner, { lock_date: '2022-06-30' });
  assert.equal(noReason.status, 400);
  assert.match(noReason.data.error, /Grund/);
  assert.equal((await put(owner, { lock_date: '2022-06-30', lock_reason: 'Tippfehler' })).status, 200);
  const log = await db.get("SELECT message FROM activity_log WHERE company_id=? AND action='lock_date' ORDER BY id DESC LIMIT 1", company.id);
  assert.match(log.message, /2022-12-31 → 2022-06-30 – Korrektur binnen 24 h: Tippfehler/);

  // After the window has passed (simulated here) the lock is final – only forwards from now on
  await db.run("UPDATE companies SET lock_date_set_at = now() - interval '25 hours' WHERE id=?", company.id);
  const late = await put(owner, { lock_date: '', lock_reason: 'zu spät' });
  assert.equal(late.status, 423);
  assert.match(late.data.error, /festgeschrieben/);
  // Forwards still works; a correction must then not go back beyond the final lock
  assert.equal((await put(owner, { lock_date: '2023-12-31' })).status, 200);
  assert.equal((await put(owner, { lock_date: '2022-01-31', lock_reason: 'x' })).status, 423);
  assert.equal((await put(owner, { lock_date: '2022-06-30', lock_reason: 'doch nicht' })).status, 200, 'allowed up to the old limit');
  // The form saves an unchanged date without a reason (no error)
  assert.equal((await put(owner, { lock_date: '2022-06-30', name: 'Daten GmbH' })).status, 200);
  const row = await db.get('SELECT lock_date FROM companies WHERE id=?', company.id);
  assert.equal(String(row.lock_date).slice(0, 10), '2022-06-30');
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});
