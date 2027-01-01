'use strict';

/**
 * Maintenance of the database and the GoBD chain of evidence – commands for operators.
 *
 *   node scripts/maintenance.js check     [--fast] [--json]          read-only check (npm run db:check)
 *   node scripts/maintenance.js update    [--fast] [--json] [--always-backup] [--ignore-connections]
 *                                         [--known-chain-fault "<reason>"]   update procedure (npm run db:update)
 *   node scripts/maintenance.js rollback <backup> --yes              way back without a server (without a migration
 *                                                                    afterwards)
 *   node scripts/maintenance.js log       [--json]                   latest update runs
 *   node scripts/maintenance.js seal      [--json]                   last hash of chain and archive per company
 *                                                                    (for keeping outside the database)
 *   node scripts/maintenance.js seal --compare < seal.json           check an earlier seal against today's state
 *   node scripts/maintenance.js check-restored                       verdict on a restored backup (src/restoreDrill.js),
 *                                                                    called by `belegbaum-host offsite`
 *
 * The German names of the commands and options (and the script name scripts/wartung.js) keep working, see
 * OLD_COMMANDS and OLD_OPTIONS.
 *
 * Exit codes: 0 in order · 1 finding or abort, nothing changed · 2 abort, database changed ·
 * 64 wrong call. `deploy/belegbaum-host` treats 1 and 2 differently (back to the old image, or stopped).
 *
 * Logic: src/updateProcedure.js. Guide: docs/betrieb.md ("Updates").
 */

// Mark our own connections, so that the check for foreign connections (running server) does not count them
process.env.PGAPPNAME = `belegbaum-maintenance-${process.pid}`;
// The CLI reports errors itself in plain text (src/monitoring.js then omits the JSON line)
process.env.BELEGBAUM_CLI = '1';

const db = require('../src/db');
const procedure = require('../src/updateProcedure');

/** Names of the steps as the update log stores them, in words for people. */
const STEPS = {
  vorpruefung: 'Pre-check',
  sicherung: 'Backup',
  migration: 'Migrations',
  nachpruefung: 'Post-check',
  protokoll: 'Record',
  fertig: 'Done',
};

/** Former German names; installations use them in cron jobs and scripts. */
const OLD_COMMANDS = {
  pruefen: 'check',
  zurueck: 'rollback',
  protokoll: 'log',
  siegel: 'seal',
  'rueckweg-vermerken': 'record-rollback',
  hilfe: 'help',
};
const OLD_OPTIONS = {
  schnell: 'fast',
  'immer-sichern': 'always-backup',
  'trotz-verbindungen': 'ignore-connections',
  'trotz-werkzeug': 'ignore-tools',
  'kette-bekannt': 'known-chain-fault',
  vergleiche: 'compare',
  ja: 'yes',
  'verluste-ok': 'accept-losses',
};

const HELP = `Belegbaum maintenance

  check       checks database and chain of evidence, changes nothing
  update      update procedure: pre-check → backup → migrations → post-check → record
  rollback    way back without a server: restore a backup (<file> --yes) without migrating afterwards
  log         the latest update runs
  seal        last hash of chain and archive per company, for keeping outside the database
              with --compare: check an earlier seal (JSON on standard input) against today's state

Options:
  --fast                without the deep check of the archived PDFs (faster with large archives)
  --json                result as JSON (for monitoring)
  --always-backup       update: back up even if no migration is pending
  --compare             seal: read an earlier seal from standard input and compare
  --ignore-tools        update: even if pg_dump does not match the major version of the server (the backup could then
                        not be restored)
  --known-chain-fault "<reason>"
                        update: go ahead despite a chain fault that was known before (at least four words: the cause
                        and where it is documented). The reason goes to the log and the chain; the fault is not
                        repaired and must be the same afterwards
  --yes                 rollback: really do it
  --accept-losses       rollback: confirm that chain links and documents created after the backup are lost
                        (they stay in the "pre-restore" backup)
  --ignore-connections  update: even with open connections of other programs (only if you are sure that no
                        Belegbaum server is running any more)

Examples:
  npm run db:check                                check everything (same as: node scripts/maintenance.js check)
  npm run db:update                               update after git pull, stop the server first
  node scripts/maintenance.js seal --json > seal-$(date +%F).json
  node scripts/maintenance.js seal --compare < seal-2026-12-07.json

Exit codes: 0 in order · 1 finding/abort without a change · 2 abort after a change · 64 wrong call
Guide (German): docs/betrieb.md, section "Updates"`;

function databaseTarget() {
  const port = process.env.PGPORT && process.env.PGPORT !== '5432' ? `:${process.env.PGPORT}` : '';
  return `${process.env.PGDATABASE || 'belegbaum'} @ ${process.env.PGHOST || '127.0.0.1'}${port}`;
}

// Colour only in the terminal and without NO_COLOR (https://no-color.org); in logs and pipes the output stays plain
const COLOUR = process.stdout.isTTY && !process.env.NO_COLOR;
const colour = (code, text) => (COLOUR ? `\x1b[${code}m${text}\x1b[0m` : text);
const SIGNS = { '✓': colour('32', '✓'), '✗': colour('31', '✗'), '·': colour('2', '·') };

function line(sign, title, text) {
  console.log(`  ${SIGNS[sign] || sign} ${title.padEnd(13)} ${text}`);
}

function result(ok, text) {
  console.log(`${colour(ok ? '1;32' : '1;31', 'Result:')} ${text}`);
}

/** What to do next – one sentence per kind of finding. */
function nextSteps(r) {
  const tips = [];
  if (r.schema.unvollstaendig) {
    tips.push(['bestand', 'fingerabdruck', 'anker'].includes(r.offenerArt)
      ? 'Only the way back helps (resuming reports the same finding): restore the backup from before the update (docs/betrieb.md "Updates").'
      : 'Resume the update (npm run db:update) or restore the backup from before the update (docs/betrieb.md "Updates").');
  }
  if ((r.schema.neu || r.schema.ausstehend.length) && !r.schema.unvollstaendig && r.firmen.every((f) => f.ok)) tips.push('Create or update the schema: npm run db:update (stop the server first).');
  if (r.schema.unbekannt.length) tips.push('Use the newer program version this database belongs to; do not turn anything back.');
  if (r.worm.some((w) => !w.ok)) tips.push('Switch the write protection on again: ALTER TABLE <table> ENABLE TRIGGER <trigger>; and find out who switched it off.');
  if (r.firmen.some((f) => !f.ok)) tips.push('Do not repair the chain: find the cause (access to the database, latest backups) and document it; docs/GoBD-Verfahrensdokumentation.md section 12.');
  return tips;
}

async function commandCheck(opts) {
  const r = await procedure.check({ deep: !opts.fast });
  if (opts.json) {
    console.log(JSON.stringify(r, null, 2));
    return r.ok ? 0 : 1;
  }
  console.log(`Belegbaum check · version ${r.version} · database ${databaseTarget()}\n`);
  const s = r.schema;
  if (s.unvollstaendig) line('✗', 'Update', `of ${s.unvollstaendig} not complete`);
  if (s.neu) line('✗', 'Schema', 'not created yet');
  else {
    const open = s.ausstehend.length ? `, ${s.ausstehend.length} pending` : ', none pending';
    const foreign = s.unbekannt.length ? `, ${s.unbekannt.length} unknown (database newer than the program)` : '';
    line(s.ausstehend.length || s.unbekannt.length ? '✗' : '✓', 'Schema', `${s.angewendet.length} migrations applied${open}${foreign}`);
  }
  if (r.worm.length) {
    const all = r.worm.every((w) => w.ok);
    line(all ? '✓' : '✗', 'Protection', all ? `active (${r.worm.map((w) => w.tabelle).join(', ')})` : r.worm.map((w) => `${w.tabelle} ${procedure.WORM_STATE_TEXT[w.zustand]}`).join(', '));
  }
  for (const f of r.firmen) {
    const text = `Company ${f.id} ${f.name}: ${procedure.count(f.kette.anzahl, 'chain link', 'chain links')}, ${procedure.count(f.archiv.anzahl, 'archive version', 'archive versions')}`;
    line(f.ok ? '✓' : '✗', 'Chain', f.ok ? text : `${text} – ${f.grund}`);
  }
  if (!s.neu && !r.firmen.length) line('✓', 'Chain', 'no company created yet');
  console.log('');
  if (r.ok) {
    result(true, `everything in order${r.tief ? ', checked deeply' : ', without the deep check of the PDFs (--fast)'}.`);
    return 0;
  }
  result(false, `${procedure.count(r.befunde.length, 'finding', 'findings')}. The check has changed nothing.`);
  for (const t of nextSteps(r)) console.log(`Next: ${t}`);
  return 1;
}

async function commandUpdate(opts) {
  if (!opts.json) console.log(`Belegbaum update · version ${require('../package.json').version} · database ${databaseTarget()}\n`);
  const r = await procedure.update({
    deep: !opts.fast,
    alwaysBackup: opts['always-backup'],
    ignoreConnections: opts['ignore-connections'],
    ignoreTools: opts['ignore-tools'],
    knownFault: typeof opts['known-chain-fault'] === 'string' ? opts['known-chain-fault'] : '',
    report: opts.json ? () => {} : (step, text) => line('✓', STEPS[step] || step, text),
  });
  const code = r.ok ? 0 : r.veraendert ? 2 : 1;
  if (opts.json) {
    const output = { ...r, exit: code };
    delete output.siegel; // Seal and fingerprint are in the log, not in the output
    delete output.fingerabdruck;
    if (output.bekannteStoerung) output.bekannteStoerung = { begruendung: output.bekannteStoerung.begruendung, befunde: output.bekannteStoerung.befunde };
    console.log(JSON.stringify(output, null, 2));
    return code;
  }
  const folder = require('../src/backup').backupDir();
  if (r.ok) {
    console.log('');
    const withoutPdf = opts.fast ? ' (without the deep check of the PDFs)' : '';
    if (r.bekannteStoerung) {
      // The confirmed fault has not been fixed: the chain is still not intact, even if the update succeeded
      result(true, 'Update complete; chain of evidence still NOT intact (confirmed fault, not repaired)' + withoutPdf + '.');
    } else {
      result(true, (r.migrationen.length || r.fortsetzung ? 'Update complete, chain of evidence intact' : 'Database is up to date, chain of evidence intact') + withoutPdf + '.');
    }
    if (r.sicherung) {
      console.log(`Backup: ${require('path').join(folder, r.sicherung)}`);
      console.log('Note: it does not replace an external backup (another computer or storage location).');
    }
    return 0;
  }
  line('✗', STEPS[r.schritt] || r.schritt, r.fehler || 'unknown error');
  for (const d of r.details || []) console.log(`  ${' '.repeat(15)} · ${d}`);
  console.log('');
  if (!r.veraendert) {
    // Not reachable: this run changed nothing, but it did not see the state either (including a marker that may be
    // there)
    result(false, r.art === 'unerreichbar'
      ? 'aborted. The database is not reachable: this run has changed nothing, and it could not check the state (including an open update).'
      : 'aborted. The database was not changed; the previous program version can keep running.');
    console.log(`Next: ${NEXT_STEP[r.art] || NEXT_STEP.vorpruefung}`);
    return 1;
  }
  result(false, 'aborted after the database was changed. The server does not start in this state (marker "update incomplete").');
  // If data (users, companies, documents) is missing after the update, resuming reports the same finding: then only the
  // way back helps
  const canResume = !['bestand', 'fingerabdruck', 'anker'].includes(r.art || '');
  const step = (n) => `  ${canResume ? n : 1}.`;
  const rollbackReason = r.art === 'bestand' ? 'records are missing' : r.art === 'anker' ? 'the initial state of the update is missing from the log' : 'chain or archive were touched';
  console.log(canResume ? 'Next, one of these two:' : `Next (resuming does not help here, ${rollbackReason}): only the way back.`);
  if (process.env.INSTANZ) {
    // Running under belegbaum-host: only its commands, the npm steps do not apply here
    if (canResume) console.log('  1. Resume: fix the cause (message above), then run deploy/belegbaum-host update again.');
    console.log(`${step(2)} Back to the state before the update: deploy/belegbaum-host rollback ${process.env.INSTANZ}`);
  } else if (procedure.inContainer()) {
    // Docker Compose installation: the commands run on the host, not in the container
    const ways = procedure.composeCommands(r.sicherung);
    if (canResume) {
      console.log('  1. Resume: fix the cause (message above), then run again on the host');
      console.log(`       ${ways.resume}`);
    }
    console.log(`${step(2)} Back to the state before the update, on the host:`);
    console.log(`       ${ways.rollback}`);
    console.log('     and then put the previous program version in place (git checkout, docker compose up -d --build).');
  } else {
    const file = r.sicherung ? require('path').join(folder, r.sicherung) : '<backup from the log>';
    if (canResume) console.log('  1. Resume: fix the cause (message above), then run npm run db:update again.');
    console.log(`${step(2)} Back to the state before the update: stop the server, then`);
    console.log(`       node scripts/maintenance.js rollback ${file} --yes`);
    console.log('     and then put the previous program version in place and start it.');
  }
  if (r.sicherung && !process.env.INSTANZ && !procedure.inContainer()) console.log(`Backup: ${require('path').join(folder, r.sicherung)}`);
  if (r.vorherigerStand) {
    const v = r.vorherigerStand;
    console.log(`Previous program version: ${v.commit} (version ${v.version}, last successful run ${new Date(v.at).toLocaleString('en-GB', { timeZone: process.env.BELEGBAUM_TIMEZONE || 'Europe/Berlin' })}); e.g. git checkout ${v.commit}.`);
  } else {
    console.log(`Previous program version: not recorded in the log (git reflog shows what was checked out before the update).${procedure.programVersion() ? '' : ' To record it in future, set BELEGBAUM_BUILD=$(git rev-parse --short HEAD) (docs/betrieb.md).'}`);
  }
  console.log('Guide (German): docs/betrieb.md, section "Updates".');
  return 2;
}

/** One sentence per kind of error for aborts without a change. */
const NEXT_STEP = {
  verbindungen: 'Stop the server and other programs on this database (names in the message), then try again. Only if you are sure that no Belegbaum process is running any more: --ignore-connections.',
  sperre: 'Wait until the other update has finished (node scripts/maintenance.js log), then try again.',
  unbekannt: 'Use the newer program version this database belongs to; do not turn anything back.',
  werkzeug: 'Provide pg_dump/pg_restore in the major version of the database server (BELEGBAUM_PG_DUMP/BELEGBAUM_PG_RESTORE), then try again. Only if the way back is secured in another way: --ignore-tools.',
  worm: 'Switch the write protection on again (ALTER TABLE <table> ENABLE TRIGGER <trigger>) and find out who switched it off; then try again.',
  kette: 'Do not repair the chain: find the cause and document it (docs/GoBD-Verfahrensdokumentation.md section 12). Keep using the previous version until then. If you have to update anyway: docs/betrieb.md, section on a chain that was already broken before the update.',
  unerreichbar: `Check the connection (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE; target ${databaseTarget()}), then try again.`,
  sicherung: 'Make the backup possible (is pg_dump there and does it match the server version? Is there space in the backup folder?), then try again.',
  migration: 'Fix the cause of the migration error (message above), then try again; keep using the previous program version until then.',
  vorpruefung: 'Look at the finding (npm run db:check), clear it up, then try again.',
};

/**
 * Way back without a server: restores a backup (update backup from the backup folder) without migrating afterwards.
 * After that, put the previous program version in place. Without --yes the command only shows what it would do.
 */
async function commandRollback(opts, file) {
  const path = require('path');
  const fs = require('fs');
  const backup = require('../src/backup');
  if (!file) {
    console.error(`Which backup? node scripts/maintenance.js rollback <file> --yes\nBackup folder: ${backup.backupDir()}`);
    return 64;
  }
  const archivePath = file.includes('/') ? path.resolve(file) : path.join(backup.backupDir(), file);
  if (!fs.existsSync(archivePath)) {
    console.error(`Error: this backup does not exist: ${archivePath}`);
    return 1;
  }
  const connections = await procedure.otherConnections();
  if (connections.count && !opts['ignore-connections']) {
    console.error(`Error: ${procedure.connectionsText(connections)}. Stop the server first.`);
    console.error(`Next: ${NEXT_STEP.verbindungen}`);
    return 1;
  }
  const tools = await backup.toolsInfo();
  if (!tools.psql_version) {
    console.error('Error: psql was not found; restoring needs it (set BELEGBAUM_PSQL or install postgresql-client). Nothing was changed.');
    return 1;
  }
  if (!tools.compatible && !opts['ignore-tools']) {
    console.error(`Error: pg_restore (${tools.pg_restore_version || 'not found'}) does not match the major version ${tools.server_major || '?'} of the database server; the backup could not be restored. Nothing was changed.`);
    console.error(`Next: ${NEXT_STEP.werkzeug}`);
    return 1;
  }
  console.log(`This replaces the database ${databaseTarget()} and the attachments completely with ${path.basename(archivePath)};`);
  console.log('before that, a backup of the present state is created (kind "pre-restore"). There is no migration afterwards.');
  // Whatever was created after the backup is missing from the database afterwards: name it first and have it confirmed
  const losses = await backup.lossesAgainst(await backup.readManifest(archivePath));
  // Restore the backup of the aborted update: whatever has been written since then was written by the update itself
  // (the server does not run because of the marker); that is not a loss that needs a confirmation
  const openUpdate = (await procedure.schemaState()).unvollstaendig
    ? (await procedure.openRun()).erster : null;
  const fromUpdate = !!(openUpdate && openUpdate.sicherung === path.basename(archivePath));
  if (losses !== null && !backup.noLosses(losses) && fromUpdate) {
    console.log('Restoring discards what the aborted update itself has written (it stays in the "pre-restore" backup):');
    for (const t of backup.lossText(losses)) console.log(`  · ${t}`);
  } else if (losses === null) {
    console.log('Note: this backup carries no state of the chain; whether chain links or documents are lost cannot be said beforehand.');
  } else if (!backup.noLosses(losses)) {
    console.log('Warning: this discards what was created after this backup (it only stays in the "pre-restore" backup):');
    for (const t of backup.lossText(losses)) console.log(`  · ${t}`);
    if (!opts['accept-losses']) {
      console.log('To do it anyway, add --yes --accept-losses.');
      return 64;
    }
  } else {
    console.log('Nothing is lost: all chain links, documents and users are already in this backup.');
  }
  if (!opts.yes) {
    console.log('To do it, add --yes.');
    return 64;
  }
  try {
    const r = await backup.restoreBackup({ archivePath, label: path.basename(archivePath), migrate: false });
    for (const v of r.verify) line(v.ok ? '✓' : '✗', 'Chain', `Company ${v.company_id}: ${v.ok ? 'intact' : 'NOT intact'}`);
    console.log('');
    result(r.verify.every((v) => v.ok), `Backup restored (state of ${r.backup_created_at}); previous state backed up in ${r.pre_restore_backup}.`);
    console.log(`Records: ${procedure.recordCountText(await procedure.recordCounts())}.`);
    console.log('Next: put the previous program version in place and start it; all users have to sign in again.');
    return r.verify.every((v) => v.ok) ? 0 : 2;
  } catch (e) {
    console.error(`Error: ${e.raw || e.message}`);
    if (e.veraendert) {
      console.error('The backup was restored, but a later step failed: the database has changed. See the finding with npm run db:check; you can repeat the restore.');
      return 2;
    }
    console.error('The restore runs in one transaction: the database is unchanged. See the finding with npm run db:check.');
    return 1;
  }
}

/** Records in the update log that a backup was restored outside this program (belegbaum-host rollback). */
async function commandRecordRollback(opts, file) {
  if (!file) {
    console.error('Which backup? node scripts/maintenance.js record-rollback <name of the backup>');
    return 64;
  }
  await procedure.recordRollback({ sicherung: require('path').basename(file), quelle: 'host' });
  console.log(`Way back recorded in the update log (${require('path').basename(file)}).`);
  return 0;
}

async function commandLog(opts) {
  const entries = await procedure.readUpdateLog(20);
  if (opts.json) {
    console.log(JSON.stringify(entries, null, 2));
    return 0;
  }
  if (!entries.length) {
    console.log(`No update run logged yet (${procedure.updateLogFile()}).`);
    return 0;
  }
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    // The anchor "begonnen" appears only if the run never finished (no final entry with the same backup follows)
    const newer = entries[i - 1];
    if (e.ereignis === 'begonnen' && newer && !newer.ereignis && newer.sicherung === e.sicherung) continue;
    const what = e.ereignis === 'begonnen' ? 'update begun (initial state saved, not complete yet)' : e.schritt === 'zurueck' ? 'backup restored' : e.ok ? (e.migrationen.length ? procedure.count(e.migrationen.length, 'migration', 'migrations') : 'nothing to do') : `aborted at ${STEPS[e.schritt] || e.schritt}: ${e.fehler}`;
    const time = new Date(e.at).toLocaleString('en-GB', { timeZone: process.env.BELEGBAUM_TIMEZONE || 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'medium' });
    const consequence = e.ok || e.ereignis === 'begonnen' ? '' : e.veraendert ? '  (database changed)' : '  (nothing changed)';
    console.log(`${time}  ${e.ok ? '✓' : e.ereignis === 'begonnen' ? '·' : '✗'}  version ${e.version}  ${what}${consequence}${e.sicherung ? `  · backup ${e.sicherung}` : ''}${e.commit ? `  · build ${e.commit}` : ''}`);
  }
  return 0;
}

// Extension "seal" (self-contained; to remove it: delete the two functions and the entry in `commands`)
async function commandSeal(opts) {
  if (opts.compare) return compareSeal(opts);
  const companies = await procedure.companyState({ deep: false });
  const seal = {
    erstellt: new Date().toISOString(),
    version: require('../package.json').version,
    datenbank: databaseTarget(),
    firmen: companies.map((f) => ({ id: f.id, name: f.name, ok: f.ok, kette: f.kette, archiv: f.archiv })),
  };
  if (opts.json) {
    console.log(JSON.stringify(seal, null, 2));
  } else {
    console.log(`Belegbaum seal · ${seal.erstellt} · version ${seal.version} · database ${seal.datenbank}\n`);
    for (const f of seal.firmen) {
      console.log(`  ${f.ok ? '✓' : '✗'} Company ${f.id} ${f.name}`);
      console.log(`      Chain    link ${f.kette.anzahl}  ${f.kette.hash || '–'}`);
      console.log(`      Archive  version ${f.archiv.anzahl}  ${f.archiv.hash || '–'}`);
    }
    console.log('\nKeep this outside the database (e.g. with the external backup). Later, comparing it with the link of the');
    console.log('same number shows whether older entries are unchanged (docs/GoBD-Verfahrensdokumentation.md, section 7).');
  }
  return companies.every((f) => f.ok) ? 0 : 1;
}

async function compareSeal(opts) {
  let old;
  try {
    old = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  } catch (e) {
    console.error(`Seal not readable (expected the JSON of "seal --json" on standard input): ${e.message}`);
    return 64;
  }
  const before = (Array.isArray(old && old.firmen) ? old.firmen : []).filter(
    (f) => f && Number.isInteger(f.id) && f.kette && f.archiv && Number.isInteger(f.kette.anzahl) && Number.isInteger(f.archiv.anzahl)
  );
  if (!before.length) {
    console.error('The seal contains no companies.');
    return 64;
  }
  const deviations = await procedure.compareState(before);
  const today = await procedure.companyState({ deep: false });
  const broken = today.filter((f) => before.some((v) => v.id === f.id) && !f.ok);
  const ok = !deviations.length && !broken.length;
  if (opts.json) {
    console.log(JSON.stringify({ ok, siegel_vom: old.erstellt || null, abweichungen: deviations, kaputt: broken.map((f) => ({ id: f.id, grund: f.grund })) }, null, 2));
    return ok ? 0 : 1;
  }
  console.log(`Seal of ${old.erstellt || '(no date)'} against today's state\n`);
  for (const f of before) {
    const a = deviations.filter((x) => x.firma === f.id);
    const k = broken.find((x) => x.id === f.id);
    const text = `Company ${f.id} ${f.name || ''}: link ${f.kette.anzahl}, archive version ${f.archiv.anzahl}`;
    if (!a.length && !k) line('✓', 'unchanged', text);
    for (const x of a) line('✗', 'changed', `${text} – ${x.grund}`);
    if (k) line('✗', 'Chain', `${text} – ${k.grund}`);
  }
  console.log(`\nResult: ${ok ? 'all entries up to the seal are unchanged.' : 'difference found – find the cause, repair nothing (docs/GoBD-Verfahrensdokumentation.md, section 12).'}`);
  return ok ? 0 : 1;
}

/** Verdict on a backup that `belegbaum-host offsite` has just restored. */
async function commandCheckRestored() {
  const r = await require('../src/restoreDrill').verdict();
  for (const text of r.notes) line('·', 'Note', text);
  for (const text of r.findings) line('✗', 'Finding', text);
  const { count } = procedure;
  const what = [
    count(r.companies, 'company', 'companies'), count(r.links, 'chain link', 'chain links'),
    count(r.documents, 'archive version', 'archive versions'), count(r.files, 'attachment', 'attachments'),
  ].join(', ');
  line(r.ok ? '✓' : '✗', 'Restored', `${what}, checked deeply`);
  return r.ok ? 0 : 1;
}

function parseArguments(argv) {
  const allowed = new Set(['fast', 'json', 'always-backup', 'ignore-connections', 'ignore-tools', 'compare', 'yes', 'accept-losses']);
  const withValue = new Set(['known-chain-fault']);
  /** @type {Record<string, boolean | string>} */
  const opts = {};
  let command = '';
  let file = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [given, inline] = a.slice(2).split(/=(.*)/s);
      const name = Object.hasOwn(OLD_OPTIONS, given) ? OLD_OPTIONS[given] : given;
      if (withValue.has(name)) {
        const value = inline !== undefined ? inline : argv[i + 1];
        if (!value || (inline === undefined && value.startsWith('--'))) return { error: `The option --${given} needs a value: --${given} "<reason>"` };
        if (inline === undefined) i += 1;
        opts[name] = value;
        continue;
      }
      if (!allowed.has(name) || inline !== undefined) return { error: `Unknown option: ${a}` };
      opts[name] = true;
    } else if (!command) command = Object.hasOwn(OLD_COMMANDS, a) ? OLD_COMMANDS[a] : a;
    else if ((command === 'rollback' || command === 'record-rollback') && !file) file = a;
    else return { error: `Unexpected argument: ${a}` };
  }
  return { command, opts, file };
}

let commandName = '';

async function main() {
  const a = parseArguments(process.argv.slice(2));
  commandName = a.command || '';
  if (a.error) {
    console.error(`${a.error}\n\n${HELP}`);
    return 64;
  }
  const commands = {
    check: commandCheck,
    update: commandUpdate,
    log: commandLog,
    seal: commandSeal,
    'check-restored': commandCheckRestored,
    rollback: (o) => commandRollback(o, a.file),
    'record-rollback': (o) => commandRecordRollback(o, a.file),
  };
  const fn = Object.hasOwn(commands, a.command) ? commands[a.command] : null;
  if (!fn) {
    console.log(HELP);
    return a.command && a.command !== 'help' ? 64 : 0;
  }
  return fn(a.opts);
}

/** Runs the command line of this process and ends it with the exit code. */
function run() {
  // Errors outside the promise chain (e.g. a broken database connection) also end with an honest exit code
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, (e) => {
      console.error(`Error: ${(e && /** @type {Error} */ (e).message) || e}`);
      if (commandName === 'update') console.error('The state of the database is unclear: treat it as "changed" (npm run db:check shows the state).');
      process.exit(commandName === 'update' ? 2 : 1);
    });
  }

  main()
    .then(async (code) => {
      await db.pool.end().catch(() => {});
      process.exit(code);
    })
    .catch(async (e) => {
      const connectionError = procedure.connectionErrorText(e);
      // For monitoring: with --json the error stays machine-readable too
      if (process.argv.includes('--json') && commandName === 'check') {
        console.log(JSON.stringify({ ok: false, art: connectionError ? 'unerreichbar' : 'fehler', fehler: connectionError || e.message }));
      }
      console.error(`Error: ${connectionError || e.message}`);
      if (connectionError) console.error(`Next: ${/time zone/.test(connectionError) ? 'Correct BELEGBAUM_TIMEZONE (e.g. Europe/Berlin), then try again.' : NEXT_STEP.unerreichbar}`);
      await db.pool.end().catch(() => {});
      // An unexpected abort during an update counts as "changed" – better stopped than started wrongly
      process.exit(commandName === 'update' ? 2 : 1);
    });
}

if (require.main === module) run();

module.exports = { run, parseArguments, OLD_COMMANDS, OLD_OPTIONS };
