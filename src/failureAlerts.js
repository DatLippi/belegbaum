'use strict';

/**
 * Belegbaum reports its own failures: a mail to the instance admins over the mail server of the instance (BELEGBAUM_SMTP_*).
 *
 *   backup    the last backup failed, or the newest one is too old (only with automatic backups)
 *   jobs      the background jobs stand still
 *   disk      the disk with the attachments or the backups is nearly full
 *   chain     hash chain or document archive of a company does not verify (once a day, read-only)
 *   mail      the mail server of the instance does not work
 *   company_mail   the mail server of a company refuses one mail after the other
 *   offsite        the encrypted backup at a second place failed or is too old (only if `belegbaum-host offsite` has set it up)
 *   offsite_test   restoring that backup for a test failed, or has not been tried for too long
 *
 * One mail per fault, a reminder after a week and then every month, and an all-clear. The state is in `failure_alerts` and survives a restart.
 * The mails contain no data of clients, no names of companies, no error texts and no credentials.
 *
 * A program cannot report everything about itself: if the process or the mail server of the instance is down, no mail comes. For that there
 * is a notice in the interface (`GET /api/monitoring/alerts`) and a query for monitoring from outside (`GET /api/health/alerts`).
 *
 * Each check returns
 *   { fault, scope?, detail? }   there is a fault. `scope` lists what it covers; if something is added, a new mail goes out
 *   { ok: true }                 there is none
 *   { off: true }                not checked with these settings
 *   null                         nothing new, the stored state stays
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');
const accountVerify = require('./accountVerify');
const maintenance = require('./maintenance');
const monitoring = require('./monitoring');
const { SERVER_CAUSES } = require('./mailCauses');
const texts = require('./failureAlertTexts');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `mail` comes first: whether it works decides whether the others can be reported. */
const KINDS = ['mail', 'backup', 'jobs', 'disk', 'chain', 'company_mail', 'offsite', 'offsite_test'];

const TICK = 10 * MINUTE;
const FIRST_TICK = 2 * MINUTE;
/** Without a check for this long, the alerts themselves count as broken. */
const STALE = 3 * TICK;
/** After a start or a break, backups and jobs get this long to catch up before they count as missing. */
const GRACE = HOUR;
/** Reminders: a week after the first mail, after that every 30 days. */
const reminderAfter = (mails) => (mails <= 1 ? 7 * DAY : 30 * DAY);

/** @param {NodeJS.ProcessEnv} [env] */
function enabled(env = process.env) {
  return !['0', 'off', 'false'].includes(String(env.BELEGBAUM_ALERTS || '').trim().toLowerCase());
}

/** Share of the disk in percent from which it is reported. @param {NodeJS.ProcessEnv} [env] */
function diskLimit(env = process.env) {
  const n = Number(env.BELEGBAUM_ALERT_DISK_PERCENT);
  return n >= 50 && n <= 99 ? n : 80;
}

/** What this process remembers between two runs. */
const fresh = () => ({
  lastTick: 0, // last run
  since: 0, // start, or end of the last break (maintenance, suspended computer)
  probeFailures: 0,
  nextProbe: 0,
  ownRefusals: 0, // alert mails in a row that the server did not take for any instance admin
  nextSend: 0,
  errors: /** @type {Record<string, number>} */ ({}), // times in a row that a check itself failed
  unsaved: /** @type {Record<string, any>} */ ({}), // states that could not be written, e.g. because the disk is full
  chain: /** @type {null | { done: boolean, result?: any, error?: any }} */ (null), // check of the hash chain in progress
  faults: /** @type {Record<string, boolean>} */ ({}),
});
let state = fresh();
let timer = null;
let first = null;
let running = false;

/* ------------------------------------------------------------------ *
 * Checks
 * ------------------------------------------------------------------ */

/** The mail server of the instance: a connection every hour, and what happened to the mails it was given. */
async function checkMail({ now, row }) {
  if (!accountVerify.systemMailConfigured()) return { off: true };
  if (now >= state.nextProbe) {
    const works = await accountVerify.probeSystemMail();
    state.probeFailures = works ? 0 : state.probeFailures + 1;
    // A single failure may be a hiccup: look again in the next run. After that hourly, so that failed sign-ins do not get the server blocked
    state.nextProbe = state.probeFailures === 1 ? 0 : now + HOUR;
  }
  // An open fault ends with an all-clear that was delivered (see `settle`); here it only matters whether trying makes sense
  if (row.status === 'fault') return state.probeFailures ? { fault: row.reason } : { ok: true };
  if (state.probeFailures >= 2) return { fault: 'unreachable' };
  if (accountVerify.systemMailRefusals() >= 2) return { fault: 'refused' };
  if (state.ownRefusals >= 2) return { fault: 'recipients' };
  return state.probeFailures ? null : { ok: true };
}

async function checkBackup({ now, row }) {
  const hours = Number(process.env.BELEGBAUM_BACKUP_INTERVAL_H || 0);
  if (!(hours > 0)) return { off: true };
  const [newest] = (await require('./backup').listBackups()).map((b) => new Date(b.created_at).getTime()).sort((a, b) => b - a);
  // The failure itself is only in memory: after a restart the stored one counts until there is a newer backup
  const stored = row.status === 'fault' ? Date.parse(row.detail.failed_at || '') || 0 : 0;
  const failedAt = Math.max(stored, Date.parse(monitoring.snapshot().backup.last_failure_at || '') || 0);
  const detail = { last_backup_at: iso(newest) };
  if (failedAt > (newest || 0)) return { fault: 'failed', detail: { ...detail, failed_at: iso(failedAt) } };
  if (newest && now - newest <= (hours + Math.max(2, hours / 2)) * HOUR) return { ok: true };
  if (now - state.since < GRACE) return null;
  return { fault: newest ? 'too_old' : 'missing', detail };
}

async function checkJobs({ now }) {
  const schedule = require('./scheduler').schedule();
  if (!schedule) return { off: true };
  const lastRun = Date.parse(monitoring.snapshot().scheduler.last_run_at || '') || 0;
  const limit = Math.max(3 * schedule.minutes, 60) * MINUTE;
  if (now - Math.max(lastRun, schedule.since, state.since) > limit) {
    return { fault: 'stopped', detail: { last_run_at: lastRun ? new Date(lastRun).toISOString() : null } };
  }
  // Without a run since the start nothing is proven yet
  return lastRun ? { ok: true } : null;
}

/** Used share in percent as `df` shows it (space reserved for root counts as used), or null if the file system does not say. */
function usedPercent({ blocks, bfree, bavail }) {
  const used = blocks - bfree;
  return used + bavail > 0 ? Math.ceil((used / (used + bavail)) * 100) : null;
}

/** The folder itself or, as long as it does not exist, the nearest one above it. */
function existing(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  return d;
}

async function checkDisk({ row }) {
  const backup = require('./backup');
  const shares = await Promise.all([backup.backupDir(), backup.uploadDir()].map(async (dir) => usedPercent(await module.exports.statfs(existing(dir)))));
  const known = shares.filter((s) => s !== null);
  if (!known.length) return { off: true };
  const percent = Math.max(...known);
  // Three points of distance, so that a disk right at the limit does not send a mail and an all-clear in turn
  const limit = diskLimit() - (row.status === 'fault' ? 3 : 0);
  if (percent <= limit) return { ok: true };
  return { fault: 'full', scope: percent >= 95 ? ['high', 'critical'] : ['high'], detail: { percent } };
}

/** One company after the other. Reads only; nothing is ever changed or repaired here. */
async function verifyAll() {
  const archive = require('./archive');
  const { isKnownChainFinding, knownChainFindings } = require('./updateProcedure');
  const undisturbed = maintenance.watch();
  const known = await knownChainFindings();
  const companies = [];
  for (const { id } of await db.all('SELECT id FROM companies ORDER BY id')) {
    const result = await archive.verify(id);
    undisturbed();
    if (!result.ok && !isKnownChainFinding(known, id, result)) companies.push(id);
  }
  return companies.length ? { fault: 'broken', scope: companies, detail: { companies } } : { ok: true };
}

/** How long a run waits for the check of the chain. Large archives take longer; their result is picked up by a later run. */
const CHAIN_WAIT = 20 * 1000;

/** Once a day. It runs beside the other checks, which must not wait for it. */
async function checkChain({ now, row }) {
  if (!state.chain) {
    if (row.checked_at && now - row.checked_at < DAY && now >= row.checked_at) return null;
    /** @type {{ done: boolean, result?: any, error?: any }} */
    const job = { done: false };
    state.chain = job;
    const work = verifyAll().then((result) => { job.result = result; }, (error) => { job.error = error; }).finally(() => { job.done = true; });
    let wait;
    await Promise.race([work, new Promise((resolve) => { wait = setTimeout(resolve, CHAIN_WAIT); })]);
    clearTimeout(wait);
  }
  const job = state.chain;
  if (!job.done) return null;
  state.chain = null;
  if (job.error) throw job.error;
  return job.result;
}

/**
 * Companies whose last three mails all failed because of their mail server. Mails to wrong addresses are no fault of the server. Old failures
 * open no fault, but an open one only ends with a mail that went out: silence is no proof.
 */
async function checkCompanyMail({ row }) {
  if (require('./offline').isOffline()) return { off: true };
  const rows = await db.all(
    `SELECT company_id FROM (
       SELECT company_id, status, cause, row_number() OVER (PARTITION BY company_id ORDER BY id DESC) AS nr
       FROM email_log WHERE status <> 'simulated' AND (created_at > now() - interval '30 days' OR company_id = ANY(?))
     ) l WHERE nr <= 3 GROUP BY company_id HAVING COUNT(*) = 3 AND bool_and(status='failed' AND cause = ANY(?)) ORDER BY company_id`,
    [row.status === 'fault' ? row.scope : [], SERVER_CAUSES]
  );
  const companies = rows.map((r) => r.company_id);
  return companies.length ? { fault: 'refused', scope: companies, detail: { companies } } : { ok: true };
}

/** Written by `deploy/belegbaum-host offsite` after every backup and every test; the application itself cannot reach the second place. */
const offsiteFile = () => path.join(require('./backup').backupDir(), 'offsite-status.json');

/** Daily and weekly, with time for a server that was off or a slow line. */
const OFFSITE_LIMIT = { backup: 2 * DAY, test: 9 * DAY };

/** @param {'backup' | 'test'} part */
async function checkOffsite(part, { now }) {
  let status;
  try {
    status = JSON.parse(await fs.promises.readFile(offsiteFile(), 'utf8'));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return { off: true };
    throw e;
  }
  const time = (value) => Date.parse(value || '') || 0;
  const last = status[part] || {};
  const okAt = time(last.ok_at);
  const detail = { last_ok_at: iso(okAt) };
  if (time(last.failed_at) > okAt) return { fault: last.reason === 'key' ? 'key' : 'failed', detail };
  if (now - (okAt || time(status.since)) > OFFSITE_LIMIT[part]) return now - state.since < GRACE ? null : { fault: 'too_old', detail };
  return okAt ? { ok: true } : null;
}

const CHECKS = {
  mail: checkMail, backup: checkBackup, jobs: checkJobs, disk: checkDisk, chain: checkChain, company_mail: checkCompanyMail,
  offsite: (c) => checkOffsite('backup', c),
  offsite_test: (c) => checkOffsite('test', c),
};

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */

const ms = (column) => `(extract(epoch FROM ${column}) * 1000)::bigint AS ${column}`;
const iso = (time) => (time ? new Date(time).toISOString() : null);

/** Stored state per kind; kinds that were never checked get an empty one. */
async function load() {
  const rows = await db.all(
    `SELECT kind, status, reason, detail, scope, notified_scope, mails, ${['checked_at', 'opened_at', 'notified_at'].map(ms).join(', ')} FROM failure_alerts`
  );
  return KINDS.map(
    (kind) => rows.find((r) => r.kind === kind) ||
      { kind, status: 'ok', reason: '', detail: {}, scope: [], notified_scope: [], mails: 0, checked_at: null, opened_at: null, notified_at: null }
  );
}

const save = (r) =>
  db.run(
    `INSERT INTO failure_alerts (kind, status, reason, detail, scope, notified_scope, mails, checked_at, opened_at, notified_at)
     VALUES (?,?,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?)
     ON CONFLICT (kind) DO UPDATE SET status=EXCLUDED.status, reason=EXCLUDED.reason, detail=EXCLUDED.detail, scope=EXCLUDED.scope,
       notified_scope=EXCLUDED.notified_scope, mails=EXCLUDED.mails, checked_at=EXCLUDED.checked_at, opened_at=EXCLUDED.opened_at, notified_at=EXCLUDED.notified_at
     RETURNING kind`,
    r.kind, r.status, r.reason, JSON.stringify(r.detail), JSON.stringify(r.scope), JSON.stringify(r.notified_scope), r.mails,
    iso(r.checked_at), iso(r.opened_at), iso(r.notified_at)
  );

const logLine = (level, r) => console.error(JSON.stringify({ level, type: 'failure-alert', kind: r.kind, status: r.status, reason: r.reason, since: iso(r.opened_at) }));

/** Takes the result of a check into the row; an open fault keeps its beginning. */
function apply(row, result, now) {
  const next = { ...row, checked_at: now };
  if (result.off) return { ...next, status: 'off', reason: '', detail: {}, scope: [], opened_at: null, notified_at: null, notified_scope: [], mails: 0 };
  if (result.ok) return { ...next, status: 'ok' };
  // `opened_at` is still set if the all-clear is owed: for the recipients it is the same fault
  return { ...next, status: 'fault', reason: result.fault, scope: result.scope || [], detail: result.detail || {}, opened_at: row.opened_at || now };
}

/* ------------------------------------------------------------------ *
 * Mails
 * ------------------------------------------------------------------ */

/** Sends to all instance admins. @returns {Promise<boolean>} true if it reached at least one */
async function deliver(type, row, now) {
  // Nobody could get an all-clear: the fault is over all the same, unless the server still refuses the other mails
  const nobody = type === 'clear' && !accountVerify.systemMailRefusals();
  if (!accountVerify.systemMailConfigured()) return nobody;
  if (state.probeFailures || now < state.nextSend) return false;
  const contacts = await require('./auth').instanceAdminContacts();
  if (!contacts.length) return nobody;
  let reached = 0;
  let serverFault = false;
  for (const { email, locale } of contacts) {
    const { subject, text } = texts.mail(type, row, { locale, now, publicUrl: process.env.BELEGBAUM_PUBLIC_URL });
    const result = await accountVerify.sendSystemMail({ to: email, subject, text });
    if (result.status === 'sent') reached += 1;
    else if (SERVER_CAUSES.includes(result.cause || '')) serverFault = true;
  }
  // Faults of the server are counted in `sendSystemMail`; here it is about the addresses of the admins
  if (reached) state.ownRefusals = 0;
  else if (!serverFault) state.ownRefusals += 1;
  if (!reached) state.nextSend = now + HOUR;
  return reached > 0;
}

/** Sends what is due for this row and returns its new state. */
async function settle(row, now) {
  if (row.status === 'fault') {
    // That mails do not arrive cannot be said by mail; the other ways show it
    if (row.kind === 'mail') return row;
    // A company that has recovered is forgotten, so that it is reported again the next time. The levels of the disk stay until the all-clear.
    if (row.kind !== 'disk') row = { ...row, notified_scope: row.notified_scope.filter((s) => row.scope.includes(s)) };
    const added = row.scope.some((s) => !row.notified_scope.includes(s));
    const type = !row.notified_at ? 'fault' : added ? 'more' : now - row.notified_at >= reminderAfter(row.mails) ? 'reminder' : null;
    if (!type || !(await deliver(type, row, now))) return row;
    return { ...row, notified_at: now, mails: type === 'reminder' ? row.mails + 1 : 1, notified_scope: [...new Set([...row.notified_scope, ...row.scope])] };
  }
  if (row.status !== 'ok' || !row.opened_at) return row;
  // For the mail server the all-clear is also the proof: the fault stays open until it has been delivered
  if (row.kind === 'mail' && !(await deliver('clear', row, now))) return { ...row, status: 'fault' };
  if (row.kind !== 'mail' && row.notified_at && !(await deliver('clear', row, now))) return row;
  return { ...row, reason: '', detail: {}, scope: [], opened_at: null, notified_at: null, notified_scope: [], mails: 0 };
}

/* ------------------------------------------------------------------ *
 * Runs
 * ------------------------------------------------------------------ */

/** Runs a check. If it fails itself, that goes to the error log; from the third time in a row it is a fault, because nobody watches any more. */
async function checked(row, now) {
  try {
    const result = await CHECKS[row.kind]({ now, row });
    state.errors[row.kind] = 0;
    return result;
  } catch (e) {
    if (maintenance.active() || e.status === 503) return null; // from `maintenance.watch`
    monitoring.captureError(e, { source: `failure-alerts:${row.kind}` });
    state.errors[row.kind] = (state.errors[row.kind] || 0) + 1;
    return state.errors[row.kind] >= 3 ? { fault: 'unchecked' } : null;
  }
}

/** One run over all checks. */
async function run({ now = Date.now() } = {}) {
  if (running || !enabled()) return null;
  if (maintenance.active()) {
    state.since = now;
    state.unsaved = {};
    return null;
  }
  running = true;
  const stillUndisturbed = maintenance.watch();
  try {
    if (!state.since || (state.lastTick && now - state.lastTick > STALE)) state.since = now;
    const rows = [];
    for (const stored of await load()) {
      // What could not be written last time counts, otherwise the same mail would go out again
      const row = state.unsaved[stored.kind] || stored;
      let next = row;
      try {
        const result = await checked(row, now);
        // A restore may have replaced the database in the meantime
        stillUndisturbed();
        if (result) next = apply(row, result, now);
        next = await settle(next, now);
        stillUndisturbed();
        if (next !== stored) {
          state.unsaved[row.kind] = next;
          await save(next);
          delete state.unsaved[row.kind];
        }
        if (next.status === 'fault' && row.status !== 'fault') logLine('error', next);
        if (next.status !== 'fault' && row.status === 'fault') logLine('info', { ...row, status: next.status });
      } catch (e) {
        if (maintenance.active() || e.status === 503) return null; // from `maintenance.watch`
        monitoring.captureError(e, { source: `failure-alerts:${row.kind}` });
      }
      state.faults[row.kind] = next.status === 'fault';
      rows.push(next);
    }
    state.lastTick = now;
    return rows;
  } finally {
    running = false;
  }
}

function start({ logger = console } = {}) {
  if (timer) return;
  if (!enabled()) {
    logger.log('  Failure alerts disabled (BELEGBAUM_ALERTS=0).');
    return;
  }
  state.since = Date.now();
  const tick = () => run().catch((e) => monitoring.captureError(e, { source: 'failure-alerts' }));
  first = setTimeout(tick, FIRST_TICK);
  timer = setInterval(tick, TICK);
  first.unref();
  timer.unref();
  logger.log(`  Failure alerts active${accountVerify.systemMailConfigured() ? '' : ' (without BELEGBAUM_SMTP_HOST only in the interface and the log)'}.`);
}

function stop() {
  clearTimeout(first);
  clearInterval(timer);
  first = null;
  timer = null;
}

/** State for the interface and for the query from outside. */
async function overview({ now = Date.now() } = {}) {
  const active = !!timer;
  const reference = state.lastTick || state.since;
  return {
    active,
    // The checks themselves stand still: then "no fault" means nothing
    stale: active && now - reference > STALE,
    last_check_at: iso(state.lastTick),
    mail_configured: accountVerify.systemMailConfigured(),
    checks: active
      ? (await load()).map((r) => ({
        kind: r.kind,
        status: r.checked_at ? r.status : 'pending',
        reason: r.reason,
        detail: r.detail,
        checked_at: iso(r.checked_at),
        opened_at: r.status === 'fault' ? iso(r.opened_at) : null,
        notified_at: r.status === 'fault' ? iso(r.notified_at) : null,
      }))
      : [],
  };
}

/** For the metrics, from memory. */
const snapshot = () => ({ last_check_at: iso(state.lastTick), faults: { ...state.faults } });

/** For tests only: forget what this process remembers. */
function reset() {
  state = fresh();
}

module.exports = {
  KINDS, enabled, diskLimit, usedPercent, run, start, stop, overview, snapshot, reset,
  /** Separate so that tests can fill a disk. */
  statfs: (/** @type {string} */ dir) => fs.promises.statfs(dir),
};
