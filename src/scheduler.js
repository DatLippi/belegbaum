'use strict';

/**
 * Leichter In-Process-Scheduler. Führt in festem Intervall die wiederkehrenden
 * Aufgaben aus, die bisher nur manuell über die /run-Endpunkte angestoßen wurden:
 *  - fällige wiederkehrende Rechnungen und Angebote
 *  - fällige wiederkehrende Ausgaben
 *  - Mahnlauf
 *
 * Steuerung über Umgebungsvariablen:
 *  - BELEGBAUM_SCHEDULER=0            Scheduler deaktivieren
 *  - BELEGBAUM_SCHEDULER_INTERVAL_MIN Intervall in Minuten (Standard 30)
 *  - BELEGBAUM_MAHNLAUF_MAX / BELEGBAUM_MAHNLAUF_SEKUNDEN  Mail-Budget je Firma und Lauf (Standard 50 / 120 s)
 *
 * Der Gesamtlauf hält eine globale Sperre; ein manueller Lauf einer Firma sperrt nur diese Firma.
 *  - BELEGBAUM_BACKUP_INTERVAL_H      automatische Backups alle N Stunden (Standard 0 = aus)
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

let timer = null;
let backupTimer = null;
let running = false;
/** Firmen, für die gerade ein manueller Lauf aus den Einstellungen läuft (je Firma gesperrt, nicht global). */
const companyRuns = new Set();

/**
 * Budget je Firma und Lauf für Mahnungen und Zahlungserinnerungen: Ein langsamer Mailserver einer Firma darf den
 * Lauf der übrigen Firmen nicht aufhalten; was übrig bleibt, kommt im nächsten Lauf.
 */
const MAIL_BUDGET = {
  maxPerRun: Number(process.env.BELEGBAUM_MAHNLAUF_MAX || 50),
  deadlineMs: Number(process.env.BELEGBAUM_MAHNLAUF_SEKUNDEN || 120) * 1000,
};

/**
 * Führt alle fälligen Jobs aus (idempotent, überlappungsgeschützt) – über alle Firmen oder, mit `companyId`,
 * nur für eine Firma (manueller Lauf aus den Einstellungen; Firmen-Admins starten nie Läufe anderer Mandanten).
 */
async function runAllJobs({ logger = console, companyId = null } = {}) {
  if (running) return { skipped: true, reason: 'Ein Scheduler-Lauf ist bereits aktiv' };
  if (companyId && companyRuns.has(Number(companyId))) return { skipped: true, reason: 'Ein Scheduler-Lauf ist bereits aktiv' };
  if (maintenance.active()) return { skipped: true, reason: 'Wartungsmodus aktiv' };
  // Ein manueller Lauf sperrt nur die eigene Firma; der Gesamtlauf überspringt sie solange.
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
    // Firmenübergreifend: Löschvermerke für die App nach der Aufbewahrungszeit entfernen (nur im Gesamtlauf)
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
  if (summary.errors.length) logger.error('Scheduler-Fehler:', summary.errors.join(' | '));
  if (!companyId) monitoring.recordSchedulerRun(summary);
  return summary;
}

/** Fällige Jobs einer Firma; Fehler je Job landen in der Zusammenfassung, die übrigen Jobs laufen weiter. */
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
    // Automatischer Mahnlauf nur, wenn die Firma ihn eingeschaltet hat (Opt-in)
    const r = company.dunning_enabled ? await dunning.run(company, MAIL_BUDGET) : { count: 0 };
    summary.reminders += r.count || 0;
  } catch (e) {
    jobFailed(summary, 'dunning', company, e);
  }
  try {
    const r = await dunning.runBeforeDue(company, MAIL_BUDGET);
    summary.reminders_before += r.count || 0;
  } catch (e) {
    jobFailed(summary, 'reminders-before', company, e);
  }
  try {
    // Push „Rechnung überfällig“: je Rechnung höchstens einmal (Entdoppelung in push_sent); ohne FCM-Zugang ein No-op
    summary.push_overdue = (summary.push_overdue || 0) + (await push.notifyOverdue(company));
  } catch (e) {
    jobFailed(summary, 'push-overdue', company, e);
  }
  try {
    // Postfach-Abruf nur, wenn eingerichtet (checkDue() prüft das selbst ohne Verbindungsaufbau)
    const r = await einvoiceInbox.checkDue(company);
    summary.einvoice_imported += r.imported || 0;
    if (r.error) summary.errors.push(`einvoice-inbox#${company.id}: ${r.error}`);
  } catch (e) {
    jobFailed(summary, 'einvoice-inbox', company, e);
  }
}

/** Fehlgeschlagenen Job in der Zusammenfassung vermerken und im Fehler-Tracking erfassen. */
function jobFailed(summary, job, company, e) {
  summary.errors.push(`${job}#${company.id}: ${e.message}`);
  monitoring.captureError(e, { source: `scheduler:${job}` });
}

function start({ logger = console, intervalMinutes = 0 } = {}) {
  if (process.env.BELEGBAUM_SCHEDULER === '0') {
    logger.log('  Scheduler deaktiviert (BELEGBAUM_SCHEDULER=0).');
    return null;
  }
  if (timer) return timer;
  const minutes = Math.max(1, intervalMinutes || Number(process.env.BELEGBAUM_SCHEDULER_INTERVAL_MIN || 30));
  timer = setInterval(() => {
    runAllJobs({ logger }).catch((e) => logger.error('Scheduler-Lauf fehlgeschlagen:', e.message));
  }, minutes * 60 * 1000);
  if (timer.unref) timer.unref();
  logger.log(`  Scheduler aktiv: alle ${minutes} Min (wiederkehrende Belege/Ausgaben, Mahnwesen).`);

  const backupHours = Number(process.env.BELEGBAUM_BACKUP_INTERVAL_H || 0);
  if (backupHours > 0 && !backupTimer) {
    backupTimer = setInterval(() => runAutoBackup({ logger }), backupHours * 60 * 60 * 1000);
    if (backupTimer.unref) backupTimer.unref();
    logger.log(`  Automatische Backups aktiv: alle ${backupHours} h.`);
  }
  return timer;
}

/** Automatisches Backup + Aufräumen alter automatischer Backups (BELEGBAUM_BACKUP_KEEP). */
async function runAutoBackup({ logger = console } = {}) {
  if (maintenance.active()) return null;
  const backup = require('./backup'); // spät laden: backup.js nutzt seinerseits den Scheduler
  try {
    const info = await backup.createBackup({ kind: 'auto' });
    await backup.pruneAutoBackups();
    return info;
  } catch (e) {
    logger.error('Automatisches Backup fehlgeschlagen:', e.message);
    return null;
  }
}

function stop() {
  if (timer) clearInterval(timer);
  if (backupTimer) clearInterval(backupTimer);
  timer = null;
  backupTimer = null;
}

/** true, solange ein Lauf aktiv ist (z. B. damit ein Restore darauf warten kann). */
function isRunning() {
  return running || companyRuns.size > 0;
}

module.exports = { runAllJobs, runAutoBackup, start, stop, isRunning };
