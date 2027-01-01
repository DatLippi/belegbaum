'use strict';

/**
 * Lightweight in-process scheduler. At a fixed interval it runs the recurring
 * tasks that used to be started only manually via the /run endpoints:
 *  - due recurring invoices and quotes
 *  - due recurring expenses
 *  - dunning run
 *
 * Controlled by environment variables:
 *  - BELEGBAUM_SCHEDULER=0            switch the scheduler off
 *  - BELEGBAUM_SCHEDULER_INTERVAL_MIN interval in minutes (default 30)
 *  - BELEGBAUM_DUNNING_MAX / BELEGBAUM_DUNNING_SECONDS  mail budget per company and run (default 50 / 120 s)
 *
 * The complete run holds a global lock; a manual run of a company locks only this company.
 *  - BELEGBAUM_BACKUP_INTERVAL_H      automatic backups every N hours (default 0 = off)
 *
 * Whether these jobs and backups really run is watched by src/failureAlerts.js, on a timer of its own.
 */

const db = require('./db');
const recurring = require('./recurring');
const recurringQuotes = require('./recurringQuotes');
const recurringExpenses = require('./recurringExpenses');
const dunning = require('./dunning');
const einvoiceInbox = require('./einvoiceInbox');
const maintenance = require('./maintenance');
const monitoring = require('./monitoring');
const sync = require('./sync');
const push = require('./push');
const offline = require('./offline');
const { readEnv } = require('./envAliases');

let timer = null;
let backupTimer = null;
/** Interval and start of the timer, for src/failureAlerts.js. @type {{ minutes: number, since: number } | null} */
let active = null;
let running = false;
/** Companies for which a manual run from the settings is in progress (locked per company, not globally). */
const companyRuns = new Set();

/**
 * Budget per company and run for dunning letters and payment reminders: a slow mail server of one company must not
 * hold up the run of the other companies; whatever is left over comes in the next run.
 */
const MAIL_BUDGET = {
  maxPerRun: Number(readEnv('BELEGBAUM_DUNNING_MAX') || 50),
  deadlineMs: Number(readEnv('BELEGBAUM_DUNNING_SECONDS') || 120) * 1000,
};

/**
 * Runs all due jobs (idempotent, protected against overlap) – across all companies or, with `companyId`,
 * only for one company (manual run from the settings; company admins never start runs of other tenants).
 */
async function runAllJobs({ logger = console, companyId = null } = {}) {
  if (running) return { skipped: true, reason: 'A scheduler run is already active' };
  if (companyId && companyRuns.has(Number(companyId))) return { skipped: true, reason: 'A scheduler run is already active' };
  if (maintenance.active()) return { skipped: true, reason: 'Maintenance mode is active' };
  // A manual run locks only its own company; the complete run skips it in the meantime.
  if (companyId) companyRuns.add(Number(companyId));
  else running = true;
  const started = Date.now();
  const summary = { companies: 0, recurring_invoices: 0, recurring_quotes: 0, recurring_expenses: 0, reminders: 0, reminders_before: 0, einvoice_imported: 0, errors: [] };
  try {
    const companies = companyId
      ? await db.all('SELECT * FROM companies WHERE id=?', companyId)
      : await db.all('SELECT * FROM companies ORDER BY id');
    for (const company of companies) {
      if (!companyId && companyRuns.has(Number(company.id))) continue;
      summary.companies += 1;
      await runCompanyJobs(company, summary);
    }
    // Across companies: remove deletion notes for the app after the retention period (only in the complete run)
    if (!companyId) {
      try {
        summary.tombstones_purged = await sync.purgeTombstones();
      } catch (e) {
        summary.errors.push(`sync-tombstones: ${e.message}`);
        monitoring.captureError(e, { source: 'scheduler:sync-tombstones' });
      }
      try {
        await push.purgeSent();
      } catch (e) {
        summary.errors.push(`push-sent: ${e.message}`);
        monitoring.captureError(e, { source: 'scheduler:push-sent' });
      }
    }
  } finally {
    if (companyId) companyRuns.delete(Number(companyId));
    else running = false;
  }
  summary.duration_ms = Date.now() - started;
  if (summary.errors.length) logger.error('Scheduler errors:', summary.errors.join(' | '));
  if (!companyId) monitoring.recordSchedulerRun(summary);
  return summary;
}

/** Due jobs of a company; errors per job end up in the summary, the other jobs carry on. */
async function runCompanyJobs(company, summary) {
  try {
    const r = await recurring.runDue(company);
    summary.recurring_invoices += r.created_count || 0;
    for (const err of r.errors || []) summary.errors.push(`recurring#${company.id}/${err.recurring_id}: ${err.error}`);
  } catch (e) {
    jobFailed(summary, 'recurring', company, e);
  }
  try {
    const r = await recurringQuotes.runDue(company);
    summary.recurring_quotes += r.created_count || 0;
    for (const err of r.errors || []) summary.errors.push(`recurring-quotes#${company.id}/${err.recurring_id}: ${err.error}`);
  } catch (e) {
    jobFailed(summary, 'recurring-quotes', company, e);
  }
  try {
    const r = await recurringExpenses.runDue(company);
    summary.recurring_expenses += r.created_count || 0;
    for (const err of r.errors || []) summary.errors.push(`recurring-expenses#${company.id}/${err.recurring_id}: ${err.error}`);
  } catch (e) {
    jobFailed(summary, 'recurring-expenses', company, e);
  }
  try {
    // Automatic dunning run only if the company has switched it on (opt-in)
    const r = company.dunning_enabled && !offline.isOffline() ? await dunning.run(company, { automatic: true, ...MAIL_BUDGET }) : { count: 0 };
    summary.reminders += r.count || 0;
  } catch (e) {
    jobFailed(summary, 'dunning', company, e);
  }
  try {
    const r = offline.isOffline() ? { count: 0 } : await dunning.runBeforeDue(company, { automatic: true, ...MAIL_BUDGET });
    summary.reminders_before += r.count || 0;
  } catch (e) {
    jobFailed(summary, 'reminders-before', company, e);
  }
  try {
    // Push "invoice overdue": at most once per invoice (deduplication in push_sent); a no-op without FCM credentials
    summary.push_overdue = (summary.push_overdue || 0) + (await push.notifyOverdue(company));
  } catch (e) {
    jobFailed(summary, 'push-overdue', company, e);
  }
  try {
    // Mailbox fetching only if set up (checkDue() checks that itself without opening a connection)
    const r = await einvoiceInbox.checkDue(company);
    summary.einvoice_imported += r.imported || 0;
    if (r.error) summary.errors.push(`einvoice-inbox#${company.id}: ${r.error}`);
  } catch (e) {
    jobFailed(summary, 'einvoice-inbox', company, e);
  }
}

/** Note a failed job in the summary and capture it in error tracking. */
function jobFailed(summary, job, company, e) {
  summary.errors.push(`${job}#${company.id}: ${e.message}`);
  monitoring.captureError(e, { source: `scheduler:${job}` });
}

function start({ logger = console, intervalMinutes = 0 } = {}) {
  if (require('./demoMode').enabled()) {
    logger.log('  Scheduler disabled (demo mode).');
    return null;
  }
  if (process.env.BELEGBAUM_SCHEDULER === '0') {
    logger.log('  Scheduler disabled (BELEGBAUM_SCHEDULER=0).');
    return null;
  }
  if (timer) return timer;
  const minutes = Math.max(1, intervalMinutes || Number(process.env.BELEGBAUM_SCHEDULER_INTERVAL_MIN || 30));
  timer = setInterval(() => {
    runAllJobs({ logger }).catch((e) => logger.error('Scheduler run failed:', e.message));
  }, minutes * 60 * 1000);
  if (timer.unref) timer.unref();
  active = { minutes, since: Date.now() };
  logger.log(`  Scheduler active: every ${minutes} min (recurring documents/expenses, dunning).`);

  const backupHours = Number(process.env.BELEGBAUM_BACKUP_INTERVAL_H || 0);
  if (backupHours > 0 && !backupTimer) {
    const hour = 60 * 60 * 1000;
    backupTimer = setInterval(
      () => backupIfDue(backupHours * hour, { logger }).catch((e) => logger.error('Automatic backup failed:', e.message)),
      Math.min(5 * 60 * 1000, backupHours * hour)
    );
    if (backupTimer.unref) backupTimer.unref();
    logger.log(`  Automatic backups active: every ${backupHours} h.`);
  }
  require('./failureAlerts').start({ logger });
  return timer;
}

let lastBackupAttempt = 0;

/**
 * Backup if the newest automatic one is older than the interval. Counted from that backup and not from the start of the server: an
 * installation that is restarted every day would otherwise never get one. After a failure the next attempt follows an hour later.
 */
async function backupIfDue(intervalMs, { logger = console, now = Date.now() } = {}) {
  if (now - lastBackupAttempt < Math.min(intervalMs, 60 * 60 * 1000)) return null;
  // If the folder cannot be read, the attempt itself fails and is recorded as a failed backup
  const newest = (await require('./backup').listBackups().catch(() => [])).find((b) => b.kind === 'auto');
  if (newest && now - new Date(newest.created_at).getTime() < intervalMs) return null;
  lastBackupAttempt = now;
  return runAutoBackup({ logger });
}

/** Automatic backup + tidying up old automatic backups (BELEGBAUM_BACKUP_KEEP). */
async function runAutoBackup({ logger = console } = {}) {
  if (maintenance.active()) return null;
  const backup = require('./backup'); // load late: backup.js itself uses the scheduler
  try {
    const info = await backup.createBackup({ kind: 'auto' });
    await backup.pruneAutoBackups();
    return info;
  } catch (e) {
    logger.error('Automatic backup failed:', e.message);
    return null;
  }
}

function stop() {
  if (timer) clearInterval(timer);
  if (backupTimer) clearInterval(backupTimer);
  timer = null;
  backupTimer = null;
  active = null;
  require('./failureAlerts').stop();
}

/** Interval in minutes and start of the running timer, or null if the background jobs are off in this process. */
const schedule = () => active;

/** true while a run is active (e.g. so that a restore can wait for it). */
function isRunning() {
  return running || companyRuns.size > 0;
}

module.exports = { MAIL_BUDGET, runAllJobs, runAutoBackup, backupIfDue, schedule, start, stop, isRunning };
