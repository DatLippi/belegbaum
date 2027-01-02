'use strict';

/**
 * Verdict on a database and attachments that `belegbaum-host offsite` has restored from the second place: into a throwaway database for the
 * weekly test, or into a new instance. Reads only.
 *
 * It differs from `updateProcedure.check` in what is no fault of the backup: migrations that are still pending (the backup is from before the
 * last update) and faults of the chain that were confirmed during an update. Those are notes.
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');
const backup = require('./backup');
const procedure = require('./updateProcedure');

/** Attachments the database knows, and how many of their files are there. */
async function attachments() {
  const rows = await db.all("SELECT filename FROM attachments WHERE filename <> ''");
  const missing = rows.filter((r) => !fs.existsSync(path.join(backup.uploadDir(), path.basename(r.filename))));
  return { count: rows.length, missing: missing.length };
}

/** @returns {Promise<{ ok: boolean, companies: number, links: number, documents: number, files: number, findings: string[], notes: string[] }>} */
async function verdict() {
  const { schema, worm, firmen: companies } = await procedure.check({ deep: true });
  const findings = [];
  const notes = [];
  const result = (files) => ({
    ok: findings.length === 0,
    companies: companies.length,
    links: companies.reduce((n, c) => n + c.kette.anzahl, 0),
    documents: companies.reduce((n, c) => n + c.archiv.anzahl, 0),
    files,
    findings,
    notes,
  });
  if (schema.neu) {
    findings.push('The restored database is empty.');
    return result(0);
  }
  if (schema.unvollstaendig) findings.push(`The backup was taken in the middle of the update ${schema.unvollstaendig}.`);
  if (schema.unbekannt.length) findings.push('The backup is from a newer program version than this one.');
  if (schema.ausstehend.length) notes.push(`The backup is from before the last update (${procedure.count(schema.ausstehend.length, 'migration', 'migrations')} pending).`);
  for (const w of worm) if (!w.ok) findings.push(`The write protection of ${w.tabelle} is missing (trigger ${w.trigger}).`);
  const known = await procedure.knownChainFindings();
  for (const c of companies) {
    if (c.ok) continue;
    const confirmed = known.some((k) => k.id === c.id && procedure.sameReason(k.grund, c.grund));
    (confirmed ? notes : findings).push(`Company ${c.id}: ${c.grund}${confirmed ? ' (confirmed during an update)' : ''}.`);
  }
  const files = await attachments();
  // A few files can be deleted between the copy of the database and that of the files. More means that the backup or the instance has lost some,
  // and then the older backups must stay
  const many = files.missing === files.count || files.missing > Math.max(3, files.count / 100);
  if (files.missing) (many ? findings : notes).push(`${files.missing} of ${files.count} attachments have no file.`);
  return result(files.count - files.missing);
}

module.exports = { verdict };
