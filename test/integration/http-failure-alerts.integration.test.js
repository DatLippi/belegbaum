'use strict';

/**
 * Belegbaum reports its own failures (src/failureAlerts.js): every kind of fault is caused for real, the mail arrives at a test mail server,
 * comes only once, is followed by an all-clear, and a broken mail server shows up in the two other ways.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, seedUser, ADMIN_EMAIL, METRICS_TOKEN } = require('../helpers/httpApp');
const { smtpServer } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const quiet = /** @type {any} */ ({ log() {}, error() {} });

let app;
let admin;
let owner;
let db;
let smtp;
let alerts;
let scheduler;
let monitoring;
let company;
/** Reply of the mail server to a sender; undefined accepts it. */
let refusal;
let refusedRecipient;
/** Time of the runs. Real time at the start, because backups and mails carry real time stamps. */
let clock;

const configureMail = (port) => Object.assign(process.env, { BELEGBAUM_SMTP_HOST: '127.0.0.1', BELEGBAUM_SMTP_PORT: String(port), BELEGBAUM_SMTP_FROM: 'belegbaum@example.org' });

/** One run `later` milliseconds after the last one. */
async function run(later = 10 * MINUTE) {
  clock += later;
  return alerts.run({ now: clock });
}
/** The mails that arrived since the last call. */
const arrived = () => smtp.mails.splice(0).map((m) => ({ to: m.to, text: m.text, subject: subjectOf(m.data) }));
function subjectOf(data) {
  const line = /^Subject: ((?:.*)(?:\r\n[ \t].*)*)/m.exec(data)[1].replace(/\r\n[ \t]+/g, ' ');
  return line.replace(/\?=\s+=\?/g, '?==?').replace(/=\?UTF-8\?([BQ])\?(.*?)\?=/gi, (_, kind, text) => (kind.toUpperCase() === 'B'
    ? Buffer.from(text, 'base64')
    : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (/** @type {string} */ __, /** @type {string} */ h) => String.fromCharCode(parseInt(h, 16))), 'latin1')).toString('utf8'));
}
const checkOf = async (kind) => (await admin.get('/api/monitoring/alerts')).data.data.checks.find((c) => c.kind === kind);
const outside = () => app.client().get('/api/health/alerts', { headers: { Authorization: `Bearer ${METRICS_TOKEN}` } });

/** A file system with this share in use. */
const fillDisk = (percent) => { alerts.statfs = async () => ({ blocks: 1000, bfree: 1000 - percent * 10, bavail: 1000 - percent * 10 }); };

/** A backup in the folder, made at this time. */
function putBackup(at) {
  const dir = process.env.BELEGBAUM_BACKUP_DIR || '';
  fs.mkdirSync(dir, { recursive: true });
  const name = require('../../src/backup').buildName('auto', new Date(at));
  fs.writeFileSync(path.join(dir, name), 'x');
  fs.writeFileSync(path.join(dir, name.replace('.tar.gz', '.json')), JSON.stringify({ created_at: new Date(at).toISOString() }));
}

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer({ answer: (command) => (command === 'MAIL' ? refusal : command === 'RCPT' ? refusedRecipient : undefined) });
  app = await startApp({ BELEGBAUM_BACKUP_INTERVAL_H: '24', BELEGBAUM_PUBLIC_URL: 'https://belegbaum.example.org' });
  configureMail(smtp.port);
  ({ db } = require('../helpers/testDb'));
  alerts = require('../../src/failureAlerts');
  scheduler = require('../../src/scheduler');
  monitoring = require('../../src/monitoring');
});

test.beforeEach(async () => {
  if (!enabled) return;
  await require('../helpers/testDb').reset();
  ({ company } = await seedUser({ email: ADMIN_EMAIL, companyName: 'Geheimer Name GmbH' }));
  await seedUser({ email: 'owner@test.de', companyName: 'Andere GmbH' });
  admin = app.client();
  await admin.login(ADMIN_EMAIL);
  owner = app.client();
  await owner.login('owner@test.de');
  refusal = undefined;
  refusedRecipient = undefined;
  fs.rmSync(process.env.BELEGBAUM_BACKUP_DIR || '', { recursive: true, force: true });
  monitoring.resetMetrics();
  alerts.reset();
  clock = Date.now();
  putBackup(clock);
  fillDisk(50);
  configureMail(smtp.port);
  // The real timers, so that the state counts as active; their first run is two minutes away
  process.env.BELEGBAUM_SCHEDULER = '1';
  scheduler.start({ logger: quiet });
  monitoring.recordSchedulerRun({ errors: [] });
  smtp.mails.length = 0;
});

test.afterEach(() => {
  if (!enabled) return;
  scheduler.stop();
  process.env.BELEGBAUM_SCHEDULER = '0';
});

test.after(async () => {
  if (!enabled) return;
  await app.close();
  smtp.server.close();
});

test('without a fault there is no mail, and both other ways say so', opts, async () => {
  await run(0);
  assert.deepEqual(arrived(), []);
  const state = (await admin.get('/api/monitoring/alerts')).data.data;
  assert.equal(state.active, true);
  assert.deepEqual(state.checks.map((c) => `${c.kind}:${c.status}`).sort(), ['backup:ok', 'chain:ok', 'company_mail:ok', 'disk:ok', 'jobs:ok', 'mail:ok', 'offsite:off', 'offsite_test:off']);
  const res = await outside();
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'ok');
});

test('failed backup: one mail, none in the next runs, reminders far apart, all-clear after a new backup', opts, async () => {
  process.env.BELEGBAUM_PG_DUMP = '/does/not/exist/pg_dump';
  try {
    await new Promise((r) => setTimeout(r, 20)); // the failure is later than the backup from the setup
    assert.equal(await scheduler.runAutoBackup({ logger: quiet }), null);
  } finally {
    delete process.env.BELEGBAUM_PG_DUMP;
  }
  await run(0);
  const [mail, ...more] = arrived();
  assert.equal(more.length, 0);
  assert.deepEqual(mail.to, [ADMIN_EMAIL]);
  assert.equal(mail.subject, 'Belegbaum: Datensicherung fehlt');
  assert.match(mail.text, /Die letzte Datensicherung ist fehlgeschlagen/);
  assert.match(mail.text, /https:\/\/belegbaum\.example\.org/);
  assert.doesNotMatch(mail.text, /Geheimer|pg_dump|not\/exist/, 'no names, paths or error texts');
  assert.ok((await checkOf('backup')).notified_at);

  for (let i = 0; i < 5; i++) await run();
  assert.deepEqual(arrived(), [], 'the same fault is not reported in every run');

  // A restart forgets what is in memory, but neither the fault nor the mail
  monitoring.resetMetrics();
  alerts.reset();
  monitoring.recordSchedulerRun({ errors: [] });
  await run();
  assert.deepEqual(arrived(), [], 'no all-clear and no second mail after a restart');
  assert.equal((await checkOf('backup')).status, 'fault');

  await run(7 * DAY);
  assert.deepEqual(arrived().map((m) => m.subject).filter((s) => /Datensicherung/.test(s)), ['Belegbaum: Datensicherung fehlt (Erinnerung)']);
  await run(8 * DAY);
  assert.deepEqual(arrived().filter((m) => /Datensicherung/.test(m.subject)), [], 'the next reminder only comes after 30 days');

  putBackup(clock);
  await run();
  const clear = arrived().filter((m) => /Datensicherung/.test(m.subject));
  assert.deepEqual(clear.map((m) => m.subject), ['Belegbaum: Entwarnung – Datensicherung fehlt']);
  await run();
  assert.deepEqual(arrived().filter((m) => /Datensicherung/.test(m.subject)), []);
});

test('backup too old or missing: after the time to catch up', opts, async () => {
  fs.rmSync(process.env.BELEGBAUM_BACKUP_DIR || '', { recursive: true, force: true });
  putBackup(clock - 3 * DAY);
  await run(0);
  assert.deepEqual(arrived(), [], 'after a start the automatic backup first gets time');
  for (let i = 0; i < 7; i++) await run();
  assert.match(arrived()[0].text, /älter, als sie nach den Einstellungen sein dürfte/);
  assert.equal((await checkOf('backup')).reason, 'too_old');
});

test('background jobs stand still: mail, and an all-clear after the next run', opts, async () => {
  await run(0);
  for (let i = 0; i < 8; i++) await run();
  assert.deepEqual(arrived(), [], 'three missed runs are allowed');
  for (let i = 0; i < 2; i++) await run();
  const [mail] = arrived();
  assert.equal(mail.subject, 'Belegbaum: Hintergrundjobs stehen');
  clock = Date.now();
  monitoring.recordSchedulerRun({ errors: [] });
  await run();
  assert.equal(arrived()[0].subject, 'Belegbaum: Entwarnung – Hintergrundjobs stehen');
});

test('disk above 80 %: mail in the language of the account, again when it gets critical, no to and fro at the limit', opts, async () => {
  await db.run("UPDATE users SET locale='en' WHERE email=?", ADMIN_EMAIL);
  fillDisk(80);
  await run(0);
  assert.deepEqual(arrived(), [], '80 % is not above the limit');
  fillDisk(81);
  await run();
  const [mail] = arrived();
  assert.equal(mail.subject, 'Belegbaum: disk space is running low');
  assert.match(mail.text, /81% used/);
  fillDisk(96);
  await run();
  assert.equal(arrived()[0].subject, 'Belegbaum: disk space is running low (update)');
  fillDisk(79);
  await run();
  assert.deepEqual(arrived(), [], 'still counts as the same fault');
  fillDisk(70);
  await run();
  assert.equal(arrived()[0].subject, 'Belegbaum: resolved – disk space is running low');
});

test('broken hash chain: found once a day, named by number, and nothing is changed', opts, async () => {
  const { log } = require('../../src/utils');
  await log(company.id, null, 'company', company.id, 'updated', 'Eintrag 1');
  await log(company.id, null, 'company', company.id, 'updated', 'Eintrag 2');
  await run(0);
  assert.deepEqual(arrived(), []);
  await db.exec("ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain; UPDATE audit_chain SET message='manipuliert' WHERE seq=1; ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain");
  const before = await db.all('SELECT * FROM audit_chain ORDER BY id');
  await run();
  assert.deepEqual(arrived(), [], 'checked only once a day');
  clock += DAY;
  putBackup(clock);
  alerts.reset();
  await run();
  const [mail, ...more] = arrived();
  assert.equal(more.length, 0);
  assert.equal(mail.subject, 'Belegbaum: Hash-Kette fehlerhaft');
  assert.match(mail.text, new RegExp(`Firma Nr\\. ${company.id}\\b`));
  assert.doesNotMatch(mail.text, /Geheimer|manipuliert/);
  assert.deepEqual(await db.all('SELECT * FROM audit_chain ORDER BY id'), before);
});

test('mail server of a company: three failures in a row are reported, a wrong address is not', opts, async () => {
  const entry = (status, cause) => db.run("INSERT INTO email_log (company_id, entity, to_email, subject, status, cause) VALUES (?,'invoice','kunde@example.org','Rechnung',?,?)", company.id, status, cause);
  await entry('failed', 'auth');
  await entry('failed', 'recipient_rejected');
  await entry('failed', 'auth');
  await entry('failed', 'auth');
  await run(0);
  assert.deepEqual(arrived(), []);
  await entry('failed', 'unreachable');
  await run();
  const [mail] = arrived();
  assert.equal(mail.subject, 'Belegbaum: Mailversand einer Firma gestört');
  assert.doesNotMatch(mail.text, /kunde@example\.org|Geheimer/);
  await entry('sent', '');
  await run();
  assert.equal(arrived()[0].subject, 'Belegbaum: Entwarnung – Mailversand einer Firma gestört');
});

test('company mail: whoever breaks again is reported again, silence is no all-clear', opts, async () => {
  const other = (await db.get('SELECT id FROM companies WHERE id<>?', company.id)).id;
  const fail = async (id) => { for (let i = 0; i < 3; i++) await db.run("INSERT INTO email_log (company_id, to_email, subject, status, cause) VALUES (?,'x@example.org','x','failed','auth')", id); };
  await fail(company.id);
  await fail(other);
  await run(0);
  assert.equal(arrived().length, 1, 'one mail for both');
  await db.run("UPDATE email_log SET created_at=now() - interval '60 days'");
  await run();
  assert.deepEqual(arrived(), []);
  assert.equal((await checkOf('company_mail')).status, 'fault');
  await db.run("INSERT INTO email_log (company_id, to_email, subject, status) VALUES (?,'x@example.org','x','sent')", other);
  await run();
  assert.deepEqual(arrived(), [], 'the fault of the first company goes on');
  await fail(other);
  await run();
  assert.match(arrived()[0].subject, /neuer Stand/);
});

test('backup at the second place: failed, wrong key, too old, and the restore test on its own', opts, async () => {
  const at = (ms) => new Date(ms).toISOString();
  const report = (backup, drill) => {
    fs.mkdirSync(process.env.BELEGBAUM_BACKUP_DIR || '', { recursive: true });
    fs.writeFileSync(path.join(process.env.BELEGBAUM_BACKUP_DIR || '', 'offsite-status.json'), JSON.stringify({ since: at(clock - DAY), backup, test: drill }));
  };
  const good = () => ({ ok_at: at(clock), failed_at: '', reason: '' });
  report(good(), { ok_at: '', failed_at: '', reason: '' });
  await run(0);
  assert.deepEqual(arrived(), []);
  assert.equal((await checkOf('offsite')).status, 'ok');
  assert.equal((await checkOf('offsite_test')).status, 'pending', 'the first test may still come');

  report({ ok_at: at(clock - HOUR), failed_at: at(clock), reason: 'key' }, { ok_at: at(clock - DAY), failed_at: at(clock), reason: 'failed' });
  await run();
  const mails = arrived();
  assert.deepEqual(mails.map((m) => m.subject), ['Belegbaum: Sicherung am zweiten Ort fehlt', 'Belegbaum: Rückspielprobe nicht bestanden']);
  assert.match(mails[0].text, /Der Schlüssel auf dem Server passt nicht/);
  assert.match(mails[1].text, /ließ sich nicht fehlerfrei zurückspielen/);
  assert.deepEqual((await outside()).data.faults.sort(), ['offsite', 'offsite_test']);

  report(good(), good());
  await run();
  assert.deepEqual(arrived().map((m) => m.subject), ['Belegbaum: Entwarnung – Sicherung am zweiten Ort fehlt', 'Belegbaum: Entwarnung – Rückspielprobe nicht bestanden']);

  report({ ok_at: at(clock - 3 * DAY), failed_at: '', reason: '' }, { ok_at: at(clock - 8 * DAY), failed_at: '', reason: '' });
  for (let i = 0; i < 7; i++) await run();
  assert.deepEqual(arrived().filter((m) => /zweiten Ort|probe/.test(m.subject)).map((m) => m.subject), ['Belegbaum: Sicherung am zweiten Ort fehlt']);
  assert.equal((await checkOf('offsite')).reason, 'too_old');
});

test('a check that fails itself becomes a fault', opts, async () => {
  const dir = process.env.BELEGBAUM_BACKUP_DIR || '';
  await run(0);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, 'a file in place of the folder');
  try {
    await run();
    await run();
    assert.deepEqual(arrived(), []);
    await run();
    assert.match(arrived().map((m) => m.text).join(), /Die Prüfung selbst scheitert/);
    assert.equal((await checkOf('backup')).reason, 'unchecked');
  } finally {
    fs.rmSync(dir, { force: true });
  }
});

test('full disk, so that the state cannot be stored either: still only one mail', opts, async () => {
  await run(0);
  await db.exec('ALTER TABLE failure_alerts ADD CONSTRAINT test_no_write CHECK (false) NOT VALID');
  try {
    fillDisk(99);
    await run();
    await run();
    await run();
    assert.equal(arrived().length, 1);
  } finally {
    await db.exec('ALTER TABLE failure_alerts DROP CONSTRAINT test_no_write');
  }
  await run();
  assert.deepEqual(arrived(), []);
  assert.ok((await checkOf('disk')).notified_at);
});

test('a chain fault that was confirmed for the last update is not reported', opts, async () => {
  const { log } = require('../../src/utils');
  await log(company.id, null, 'company', company.id, 'updated', 'Eintrag');
  await db.exec("ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain; UPDATE audit_chain SET message='x'; ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain");
  const { updateLogFile, reasonWithPlace } = require('../../src/updateProcedure');
  const reason = reasonWithPlace(await require('../../src/archive').verify(company.id));
  const entry = (id) => fs.writeFileSync(updateLogFile(), `${JSON.stringify({ ok: true, schritt: 'fertig', migrationen: [], kette_befunde: [{ id, grund: reason }] })}\n`);
  entry(company.id);
  await run(0);
  assert.equal((await checkOf('chain')).status, 'ok');
  entry(company.id + 1);
  await db.run('UPDATE failure_alerts SET checked_at=NULL');
  await run();
  assert.equal((await checkOf('chain')).status, 'fault');
});

test('mail server of the installation down: dashboard and query from outside show it, mails that are owed follow', opts, async () => {
  configureMail(1); // nothing listens there
  fillDisk(90);
  await run(0);
  assert.equal((await checkOf('mail')).status, 'pending', 'a single failure may be a hiccup');
  await run();
  const shown = await checkOf('mail');
  assert.equal(shown.status, 'fault');
  assert.equal(shown.notified_at, null);
  assert.equal((await checkOf('disk')).notified_at, null, 'the interface says that no mail went out');
  const res = await outside();
  assert.equal(res.status, 503);
  assert.deepEqual([res.data.status, res.data.faults.sort()], ['fault', ['disk', 'mail']]);
  assert.match(monitoring.renderPrometheus(), /belegbaum_failure_alert\{kind="mail"\} 1/);

  configureMail(smtp.port);
  await run(HOUR);
  assert.deepEqual(arrived().map((m) => m.subject), ['Belegbaum: Entwarnung – Mailversand gestört', 'Belegbaum: Speicherplatz wird knapp']);
  assert.equal((await checkOf('mail')).status, 'ok');
});

test('mail server answers but refuses every mail: open until a mail has really gone out', opts, async () => {
  refusal = '550 sender not allowed';
  fillDisk(90);
  await run(0);
  await run(HOUR);
  await run(HOUR);
  assert.equal((await checkOf('mail')).reason, 'refused');
  assert.equal((await outside()).status, 503);
  await run(HOUR);
  assert.equal((await checkOf('mail')).status, 'fault', 'a connection alone is no proof');
  refusal = undefined;
  await run(HOUR);
  assert.ok(arrived().some((m) => m.subject === 'Belegbaum: Entwarnung – Mailversand gestört'));
  assert.equal((await checkOf('mail')).status, 'ok');
});

test('address of the admin does not exist: named as such, not as a broken mail server', opts, async () => {
  refusedRecipient = '550 no such user';
  fillDisk(90);
  await run(0);
  await run(HOUR);
  await run(HOUR);
  assert.equal((await checkOf('mail')).reason, 'recipients');
});

test('checks that have stopped are no good news', opts, async () => {
  await alerts.run({ now: Date.now() - HOUR });
  const res = await outside();
  assert.equal(res.status, 503);
  assert.equal(res.data.status, 'stale');
  scheduler.stop();
  assert.equal((await outside()).data.status, 'off');
});

test('access: the query needs the token, the interface an instance admin', opts, async () => {
  assert.equal((await app.client().get('/api/health/alerts')).status, 401);
  assert.equal((await admin.get('/api/health/alerts')).status, 401, 'a session is no replacement');
  assert.equal((await owner.get('/api/monitoring/alerts')).status, 403);
  const token = process.env.BELEGBAUM_METRICS_TOKEN;
  delete process.env.BELEGBAUM_METRICS_TOKEN;
  try {
    assert.equal((await outside()).status, 404);
  } finally {
    process.env.BELEGBAUM_METRICS_TOKEN = token;
  }
});

test('recipients: the instance admins, never an address that was not confirmed', opts, async () => {
  const { instanceAdminContacts } = require('../../src/auth');
  process.env.BELEGBAUM_ADMIN_EMAILS = `${ADMIN_EMAIL}, Betrieb@example.org, kaputt`;
  try {
    assert.deepEqual((await instanceAdminContacts()).map((c) => c.email), [ADMIN_EMAIL, 'betrieb@example.org']);
    process.env.BELEGBAUM_ADMIN_EMAILS = '';
    assert.deepEqual((await instanceAdminContacts()).map((c) => c.email), [ADMIN_EMAIL]);
    await db.run('UPDATE users SET email_verified_at=NULL WHERE email=?', ADMIN_EMAIL);
    assert.deepEqual(await instanceAdminContacts(), []);
  } finally {
    process.env.BELEGBAUM_ADMIN_EMAILS = ADMIN_EMAIL;
  }
});

test('automatic backup: due by the age of the last one, not by the start of the server', opts, async () => {
  const now = Date.now();
  assert.equal(await scheduler.backupIfDue(DAY, { logger: quiet, now }), null, 'the last one is fresh');
  fs.rmSync(process.env.BELEGBAUM_BACKUP_DIR || '', { recursive: true, force: true });
  putBackup(now - 2 * DAY);
  const made = await scheduler.backupIfDue(DAY, { logger: quiet, now });
  assert.equal(made && made.kind, 'auto');
  assert.equal(await scheduler.backupIfDue(DAY, { logger: quiet, now: now + 30 * MINUTE }), null);
});

test('hash chain and archive are verified across several pages', opts, async () => {
  const archive = require('../../src/archive');
  await db.tx(async (t) => {
    for (let i = 1; i <= 1005; i++) await archive.appendAuditEntry(company.id, { message: `Eintrag ${i}` }, t);
    for (let i = 1; i <= 205; i++) await archive.archiveOriginal(company, 'expense', { id: i, status: 'open' }, Buffer.from(`x${i}`), null, t);
  });
  const good = await archive.verify(company.id, { deep: true });
  assert.deepEqual([good.ok, good.chain.count, good.chain.last_seq, good.archive.count], [true, 1005, 1005, 205]);
  await db.exec("ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain; UPDATE audit_chain SET message='x' WHERE seq=1001; ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain");
  const bad = await archive.verify(company.id);
  assert.deepEqual([bad.ok, bad.chain.broken_at, bad.chain.count], [false, 1001, 1005]);
});
