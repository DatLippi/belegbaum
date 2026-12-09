'use strict';

/**
 * Update-Prozedur (src/wartung.js) gegen eine echte Test-Datenbank: jeder Fehlerweg mit gepflanztem Fehler und
 * die saubere Kontrolle. Geprüft wird, was die Prozedur verspricht: scheitert die Vorprüfung, entsteht weder
 * Migration noch Sicherung noch Kettenglied; nach Erfolg sind alle vorher vorhandenen Glieder unverändert.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Eigene Verbindungen kennzeichnen (wie scripts/wartung.js), Sicherungen in einen Wegwerf-Ordner
process.env.PGAPPNAME = `belegbaum-test-wartung-${process.pid}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-wartung-'));
process.env.BELEGBAUM_BACKUP_DIR = path.join(tmp, 'backups');
process.env.BELEGBAUM_UPLOAD_DIR = path.join(tmp, 'uploads');

const test = require('node:test');
const assert = require('node:assert/strict');
const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const { db, init, reset, seedCompany } = require('../helpers/testDb');
const archive = require('../../src/archive');
const docs = require('../../src/documents');
const utils = require('../../src/utils');
const wartung = require('../../src/wartung');
const backup = require('../../src/backup');
const maintenance = require('../../src/maintenance');
const { loadMigrations } = require('../../src/migrations');

const opts = { skip: !enabled };
// Die letzte Migration ist idempotent (ADD COLUMN IF NOT EXISTS) und dient als „ausstehende“ Migration
const LETZTE = loadMigrations('').at(-1).id;

test.before(async () => {
  if (enabled) await init();
});

test.after(async () => {
  if (enabled) {
    await db.run('DELETE FROM schema_migrations WHERE id=?', '9999_zukunft');
    await db.migrate({ logger: { log: () => {} } });
    await db.pool.end();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Firma mit 3 Kettengliedern und 2 Archivversionen einer Rechnung. */
async function firmaMitKette(name = 'Test GmbH') {
  await reset();
  // Marke „Update unvollständig“ eines vorigen Tests entfernen (reset() leert schema_migrations nicht)
  await db.run('DELETE FROM schema_migrations WHERE id=?', wartung.MARKE);
  // Das Update-Protokoll gehört zum Zustand der Datenbank: mit ihr zurückgesetzt, beginnt jeder Test ohne offenen Lauf
  fs.rmSync(wartung.protokollDatei(), { force: true });
  await db.migrate({ logger: { log: () => {} } });
  const { company, client } = await seedCompany();
  if (name !== 'Test GmbH') await db.run('UPDATE companies SET name=? WHERE id=?', name, company.id);
  for (const i of [1, 2, 3]) await utils.log(company.id, null, 'test', null, 'probe', `Eintrag ${i}`);
  const inv = await docs.createInvoice(company, { client_id: client.id, items: [{ description: 'A', quantity: 1, unit_price: 100, tax_rate: 19 }] });
  await archive.archiveDocument(company, 'invoice', inv, null);
  await archive.archiveDocument(company, 'invoice', { ...inv, notes: 'zweite Version' }, null);
  return company;
}

async function ausstehendMachen() {
  await db.run('DELETE FROM schema_migrations WHERE id=?', LETZTE);
}

async function angewendet(id) {
  return !!(await db.get('SELECT 1 AS da FROM schema_migrations WHERE id=?', id));
}

function sicherungen() {
  const dir = process.env.BELEGBAUM_BACKUP_DIR;
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.tar.gz')) : [];
}

async function kette(companyId) {
  return db.all('SELECT seq, hash, event_type FROM audit_chain WHERE company_id=? ORDER BY seq', companyId);
}

async function belege(companyId) {
  return db.all('SELECT id, hash FROM archive_documents WHERE company_id=? ORDER BY id', companyId);
}

/** Pflanzt einen Fehler in die WORM-Tabelle (Trigger nur für diese Anweisung aus). */
async function manipuliere(sql) {
  await db.exec('ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain;');
  try {
    await db.exec(sql);
  } finally {
    await db.exec('ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain;');
  }
}

test('Update: saubere Datenbank mit ausstehender Migration – gesichert, migriert, Kette unverändert, Nachweis angehängt', opts, async () => {
  const company = await firmaMitKette();
  const ketteVorher = await kette(company.id);
  const belegeVorher = await belege(company.id);
  await ausstehendMachen();

  const r = await wartung.update();

  assert.equal(r.ok, true, r.fehler);
  assert.deepEqual(r.migrationen, [LETZTE]);
  assert.equal(await angewendet(LETZTE), true);
  assert.match(r.sicherung, /^belegbaum-\d{8}-\d{6}-update\.tar\.gz$/);
  assert.ok(sicherungen().includes(r.sicherung), 'Sicherung liegt im Ordner');
  // Alle vorher vorhandenen Glieder bitgleich, genau ein neues Glied system.update dahinter
  const ketteNachher = await kette(company.id);
  assert.deepEqual(ketteNachher.slice(0, ketteVorher.length), ketteVorher);
  assert.equal(ketteNachher.length, ketteVorher.length + 1);
  assert.equal(ketteNachher.at(-1).event_type, 'system.update');
  assert.deepEqual(await belege(company.id), belegeVorher);
  assert.equal((await archive.verify(company.id, { deep: true })).ok, true);
  // Protokollzeile
  const [letzter] = await wartung.leseProtokoll(1);
  assert.equal(letzter.ok, true);
  assert.deepEqual(letzter.migrationen, [LETZTE]);
});

test('Update: nichts ausstehend – keine Sicherung, kein Kettenglied, Exit ok (Kontrolle)', opts, async () => {
  const company = await firmaMitKette();
  const ketteVorher = await kette(company.id);
  const vorherSicherungen = sicherungen().length;

  const r = await wartung.update();

  assert.equal(r.ok, true, r.fehler);
  assert.deepEqual(r.migrationen, []);
  assert.equal(r.sicherung, null);
  assert.equal(sicherungen().length, vorherSicherungen);
  assert.deepEqual(await kette(company.id), ketteVorher);
  assert.equal((await wartung.pruefen()).ok, true);
});

test('Update: manipulierte Kette – Abbruch in der Vorprüfung, nichts migriert, gesichert oder angehängt', opts, async () => {
  const company = await firmaMitKette();
  await manipuliere(`UPDATE audit_chain SET message='manipuliert' WHERE company_id=${company.id} AND seq=2`);
  const ketteVorher = await kette(company.id);
  // Genau ein Befund (nichts steht aus) muss schon reichen, damit pruefen nicht „in Ordnung“ meldet
  const nurKette = await wartung.pruefen();
  assert.equal(nurKette.ok, false);
  assert.equal(nurKette.befunde.length, 1);
  await ausstehendMachen();
  const vorherSicherungen = sicherungen().length;

  const r = await wartung.update();

  assert.equal(r.ok, false);
  assert.equal(r.schritt, 'vorpruefung');
  assert.equal(r.veraendert, false);
  assert.match(r.details.join(' '), /Firma \d+ \(Test GmbH\)/);
  assert.equal(await angewendet(LETZTE), false, 'Migration darf nicht laufen');
  assert.equal(sicherungen().length, vorherSicherungen, 'keine Sicherung');
  assert.deepEqual(await kette(company.id), ketteVorher, 'kein Kettenglied');
  const p = await wartung.pruefen();
  assert.equal(p.ok, false);
  assert.ok(p.befunde.some((b) => b.includes('Test GmbH')));
});

test('Update: Datenbank neuer als Programm (unbekannte Migration) – Abbruch vor jedem Schreiben', opts, async () => {
  const company = await firmaMitKette();
  const ketteVorher = await kette(company.id);
  await ausstehendMachen();
  await db.run('INSERT INTO schema_migrations (id) VALUES (?)', '9999_zukunft');
  try {
    const r = await wartung.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.match(r.fehler, /9999_zukunft/);
    assert.equal(await angewendet(LETZTE), false);
    assert.deepEqual(await kette(company.id), ketteVorher);
    const p = await wartung.pruefen();
    assert.deepEqual(p.schema.unbekannt, ['9999_zukunft']);
  } finally {
    await db.run('DELETE FROM schema_migrations WHERE id=?', '9999_zukunft');
  }
});

test('Prüfen/Update: abgeschalteter WORM-Trigger wird gemeldet, Update verweigert', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    const p = await wartung.pruefen();
    assert.equal(p.ok, false);
    assert.equal(p.worm.find((w) => w.tabelle === 'archive_documents').zustand, 'abgeschaltet');
    const r = await wartung.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.equal(await angewendet(LETZTE), false);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
});

test('Nachprüfung: neu geschriebene, in sich stimmige Kette fällt beim Vergleich auf', opts, async () => {
  const company = await firmaMitKette();
  const vorher = await wartung.firmenStand();
  // Kette komplett ersetzen: gleiche Länge, gültige Hashes, anderer Inhalt – verify allein sieht das nicht
  await manipuliere(`DELETE FROM audit_chain WHERE company_id=${company.id}`);
  await db.exec(`DELETE FROM activity_log WHERE company_id=${company.id}`);
  for (const i of [1, 2, 3]) await archive.appendAuditEntry(company.id, { entity: 'test', action: 'probe', message: `Anders ${i}`, payload: { i } });
  assert.equal((await archive.verify(company.id)).ok, true);
  const abweichungen = await wartung.vergleiche(vorher);
  assert.equal(abweichungen.length, 1);
  assert.match(abweichungen[0].grund, /Kette bis Glied Nr\. 3/);
  // Kontrolle: unverändert → keine Abweichung
  assert.deepEqual(await wartung.vergleiche(await wartung.firmenStand()), []);
});

test('Nachprüfung: neu geschriebenes, in sich stimmiges Belegarchiv fällt beim Vergleich auf', opts, async () => {
  const company = await firmaMitKette();
  const vorher = await wartung.firmenStand();
  const inv = await db.get('SELECT * FROM invoices WHERE company_id=? LIMIT 1', company.id);
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    await db.exec(`DELETE FROM archive_documents WHERE company_id=${company.id}`);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
  await archive.archiveDocument(company, 'invoice', { ...inv, notes: 'andere erste Version' }, null);
  await archive.archiveDocument(company, 'invoice', { ...inv, notes: 'andere zweite Version' }, null);
  assert.equal((await archive.verifyArchive(company.id)).ok, true);
  const abweichungen = await wartung.vergleiche(vorher);
  assert.equal(abweichungen.length, 1);
  assert.match(abweichungen[0].grund, /Archiv bis Version Nr\. 2/);
});

test('Update: fremde Verbindung (laufender Server) – Abbruch, mit --trotz-verbindungen erlaubt', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const { Client } = require('pg');
  const fremd = new Client({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || 'belegbaum',
    password: process.env.PGPASSWORD || 'belegbaum',
    database: process.env.PGDATABASE,
    application_name: 'belegbaum-server-probe',
  });
  await fremd.connect();
  try {
    const r = await wartung.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.equal(r.schritt, 'vorpruefung');
    assert.match(r.fehler, /belegbaum-server-probe/);
    assert.equal(await angewendet(LETZTE), false);
    const r2 = await wartung.update({ trotzVerbindungen: true });
    assert.equal(r2.ok, true, r2.fehler);
  } finally {
    await fremd.end();
  }
});

test('Update: zweites gleichzeitiges Update wird abgewiesen (Session-Sperre)', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const halter = await db.pool.connect();
  await halter.query('SELECT pg_advisory_lock($1)', [wartung.SPERR_SCHLUESSEL]);
  try {
    const r = await wartung.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.match(r.fehler, /anderes Update/);
    assert.equal(await angewendet(LETZTE), false);
  } finally {
    await halter.query('SELECT pg_advisory_unlock($1)', [wartung.SPERR_SCHLUESSEL]);
    halter.release();
  }
});

test('Update: Migration scheitert – veraendert ist ehrlich, Sicherung ist genannt', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    throw new Error('Probe: Migration bricht ab');
  };
  try {
    const r = await wartung.update();
    assert.equal(r.ok, false);
    assert.equal(r.schritt, 'migration');
    assert.equal(r.veraendert, true);
    assert.deepEqual(r.migrationen, [LETZTE]);
    assert.match(r.sicherung, /-update\.tar\.gz$/);
    const [letzter] = await wartung.leseProtokoll(1);
    assert.equal(letzter.ok, false);
    assert.equal(letzter.veraendert, true);
  } finally {
    db.migrate = echt;
  }
});

test('Serverstart: ausstehende Migration läuft über die Prozedur; bei kaputter Kette kein Start', opts, async () => {
  const still = { log: () => {} };
  let company = await firmaMitKette();
  await ausstehendMachen();
  const r = await wartung.beimStart({ logger: still });
  assert.equal(r.ok, true);
  assert.equal(await angewendet(LETZTE), true);
  assert.equal((await kette(company.id)).at(-1).event_type, 'system.update');

  // Aktuell → nichts zu tun
  assert.deepEqual(await wartung.beimStart({ logger: still }), { uebersprungen: true });

  company = await firmaMitKette();
  await manipuliere(`UPDATE audit_chain SET message='x' WHERE company_id=${company.id} AND seq=1`);
  await ausstehendMachen();
  await assert.rejects(() => wartung.beimStart({ logger: still }), /Vorprüfung|vorpruefung/);
  assert.equal(await angewendet(LETZTE), false);
});

test('Serverstart in Neustart-Schleife: gescheiterter Lauf wird nicht wiederholt, keine weiteren Sicherungen', opts, async () => {
  const still = { log: () => {} };
  await firmaMitKette();
  await ausstehendMachen();
  fs.rmSync(wartung.protokollDatei(), { force: true }); // ohne Vorgeschichte aus den Tests davor
  const echt = db.migrate;
  db.migrate = async () => {
    throw new Error('Probe: Migration bricht ab');
  };
  try {
    await assert.rejects(() => wartung.beimStart({ logger: still }), /migration/);
    const nachErstemVersuch = sicherungen().length;
    for (let i = 0; i < 3; i++) await assert.rejects(() => wartung.beimStart({ logger: still }), /Kein neuer Versuch/);
    assert.equal(sicherungen().length, nachErstemVersuch, 'Neustarts legen keine Sicherungen an');
  } finally {
    db.migrate = echt;
  }
  // Ausdrücklicher Befehl versucht es erneut – und gelingt jetzt
  const r = await wartung.update();
  assert.equal(r.ok, true, r.fehler);
  assert.deepEqual(await wartung.beimStart({ logger: still }), { uebersprungen: true });
});

test('CLI: Exit-Codes von pruefen, siegel --vergleiche und update', opts, async () => {
  const { spawnSync } = require('child_process');
  const cli = path.join(__dirname, '..', '..', 'scripts', 'wartung.js');
  const lauf = (args, input) => spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', env: { ...process.env } });

  const company = await firmaMitKette();
  assert.equal(lauf(['pruefen', '--schnell']).status, 0);
  const siegel = lauf(['siegel', '--json']);
  assert.equal(siegel.status, 0);
  assert.equal(lauf(['siegel', '--vergleiche'], siegel.stdout).status, 0);
  assert.equal(lauf(['siegel', '--vergleiche'], 'kein json').status, 64);
  assert.equal(lauf(['gibtsnicht']).status, 64);

  await manipuliere(`UPDATE audit_chain SET message='manipuliert' WHERE company_id=${company.id} AND seq=1`);
  const vergleich = lauf(['siegel', '--vergleiche'], siegel.stdout);
  assert.equal(vergleich.status, 1);
  assert.match(vergleich.stdout, /Abweichung/);
  assert.equal(lauf(['pruefen', '--schnell']).status, 1);
  await ausstehendMachen();
  const update = lauf(['update']);
  assert.equal(update.status, 1, update.stdout);
  assert.match(update.stdout, /nicht verändert/);
  assert.equal(await angewendet(LETZTE), false);
});

test('Abbruch nach Änderung: Marke bleibt in der Datenbank, Start gesperrt, Fortsetzen schließt ab', opts, async () => {
  const still = { log: () => {} };
  const company = await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    throw new Error('Probe: Abbruch nach der Migration');
  };
  let erst;
  try {
    erst = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(erst.veraendert, true);
  const p = await wartung.pruefen();
  assert.equal(p.ok, false);
  assert.ok(p.schema.unvollstaendig, 'Marke steht');
  assert.deepEqual(p.schema.unbekannt, [], 'Marke zählt nicht als unbekannte Migration');
  await assert.rejects(() => wartung.beimStart({ logger: still }), /nicht abgeschlossen/);
  // im Container nennt die Meldung die Compose-Befehle
  process.env.BELEGBAUM_CONTAINER = '1';
  try {
    await assert.rejects(() => wartung.beimStart({ logger: still }), /docker compose run --rm belegbaum npm run db:update/);
  } finally {
    delete process.env.BELEGBAUM_CONTAINER;
  }

  // Zweiter Lauf: nichts steht mehr aus, trotzdem kein „nichts zu tun“ und keine neue Sicherung
  const vorherSicherungen = sicherungen();
  const zweit = await wartung.update();
  assert.equal(zweit.ok, true, zweit.fehler);
  assert.equal(zweit.fortsetzung, true);
  assert.equal(zweit.sicherung, erst.sicherung, 'die Sicherung des ersten Laufs bleibt der Rückweg');
  assert.deepEqual(sicherungen().filter((n) => !vorherSicherungen.includes(n)), [], 'keine neue Sicherung des halben Stands');
  const glied = (await kette(company.id)).at(-1);
  assert.equal(glied.event_type, 'system.update');
  const text = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(text.message, /Fortsetzung/);
  assert.equal((await wartung.schemaStand()).unvollstaendig, null, 'Marke entfernt');
  assert.deepEqual(await wartung.beimStart({ logger: still }), { uebersprungen: true });
});

test('Migration scheitert ohne Änderung: veraendert=false, Marke wieder entfernt', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async () => {
    throw new Error('Probe: scheitert sofort');
  };
  try {
    const r = await wartung.update();
    assert.equal(r.ok, false);
    assert.equal(r.schritt, 'migration');
    assert.equal(r.veraendert, false);
    assert.equal((await wartung.schemaStand()).unvollstaendig, null);
  } finally {
    db.migrate = echt;
  }
});

test('Migration scheitert und der Stand ist nicht lesbar: gilt als verändert', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const echtMigrate = db.migrate;
  const echtGet = db.get;
  db.migrate = async () => {
    db.get = async () => {
      throw new Error('Probe: Verbindung weg');
    };
    throw new Error('Probe: Verbindung weg');
  };
  let r;
  try {
    r = await wartung.update();
  } finally {
    db.migrate = echtMigrate;
    db.get = echtGet;
  }
  assert.equal(r.ok, false);
  assert.equal(r.veraendert, true);
  // aufräumen: Fortsetzung schließt ab
  assert.equal((await wartung.update()).ok, true);
});

test('Tiefenprüfung: fehlendes archiviertes PDF wird gemeldet, mit Stelle; Kette mit Glied-Nummer', opts, async () => {
  const company = await firmaMitKette();
  const inv = await db.get('SELECT * FROM invoices WHERE company_id=? LIMIT 1', company.id);
  await archive.archiveOriginal(company, 'invoice', { ...inv, notes: 'mit PDF' }, Buffer.from('%PDF-1.4 probe'), null, undefined);
  assert.equal((await archive.verifyArchive(company.id, { deep: true })).ok, true);
  assert.equal((await wartung.pruefen({ tief: true })).ok, true);
  // PDF-Bytes verschwinden, der Hash bleibt stehen
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    await db.exec(`UPDATE archive_documents SET pdf=NULL WHERE company_id=${company.id} AND pdf IS NOT NULL`);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
  assert.equal((await archive.verifyArchive(company.id)).ok, true, 'ohne Tiefenprüfung bleibt es unbemerkt');
  const v = await archive.verifyArchive(company.id, { deep: true });
  assert.equal(v.ok, false);
  assert.match(v.reason, /PDF fehlt/);
  const r = await wartung.pruefen({ tief: true });
  assert.equal(r.ok, false);
  assert.match(r.firmen[0].grund, /PDF fehlt \(invoice \d+, Version \d+\)/);
  // Kette: Glied-Nummer im Befund
  await firmaMitKette();
  await manipuliere("UPDATE audit_chain SET message='anders' WHERE seq=3");
  const k = await wartung.pruefen({ tief: true });
  assert.match(k.firmen[0].grund, /\(Glied Nr\. 3\)/);
});

test('Siegel-Vergleich: verkürzte Kette heißt verkürzt, nicht „Glied verändert“', opts, async () => {
  await firmaMitKette();
  const vorher = await wartung.firmenStand();
  const siegel = JSON.parse(JSON.stringify(vorher));
  siegel[0].kette.anzahl = 99;
  const a = await wartung.vergleiche(siegel);
  assert.equal(a.length, 1);
  assert.match(a[0].grund, /kürzer als im Siegel \(\d+ statt 99 Gliedern\)/);
});

test('Rückweg ohne Server: nach Exit 2 spielt `wartung.js zurueck` die Sicherung ein, ohne zu migrieren', opts, async () => {
  const { spawnSync } = require('child_process');
  const company = await firmaMitKette();
  await ausstehendMachen();
  const vorherKette = await kette(company.id);
  const vorherSchema = (await wartung.schemaStand()).angewendet;
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    throw new Error('Probe: Abbruch nach der Migration');
  };
  let lauf;
  try {
    lauf = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(lauf.veraendert, true);
  assert.ok(lauf.sicherung, 'Sicherung genannt');
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'Marke steht');

  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'wartung.js'), ...args], { env: process.env, encoding: 'utf8' });
  // ohne --ja: nur ankündigen, nichts ändern
  const trocken = cli('zurueck', lauf.sicherung, '--trotz-verbindungen');
  assert.equal(trocken.status, 64, trocken.stderr);
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'unverändert');
  // mit --ja
  const r = cli('zurueck', lauf.sicherung, '--ja', '--trotz-verbindungen');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const danach = await wartung.schemaStand();
  assert.equal(danach.unvollstaendig, null, 'Marke ist weg');
  assert.deepEqual(danach.angewendet, vorherSchema, 'Stand von vor dem Update, nicht erneut migriert');
  assert.deepEqual(danach.ausstehend, [LETZTE]);
  const jetzt = await kette(company.id);
  assert.deepEqual(jetzt.slice(0, vorherKette.length), vorherKette, 'alle Glieder von vorher unverändert');
  assert.equal((await archive.verify(company.id, { deep: true })).ok, true);
  assert.match(r.stdout, /vorheriger Stand gesichert/);
  // Der Server darf mit dem Stand wieder anlaufen (beim Start läuft dann die Prozedur wie gewohnt)
  const p = await wartung.pruefen();
  assert.equal(p.schema.unvollstaendig, null);
});

test('Rückweg ohne Server: Tabelle mit Fremdschlüssel aus einer früheren Migration desselben Laufs blockiert das Zurückspielen nicht', opts, async () => {
  const { spawnSync } = require('child_process');
  const company = await firmaMitKette();
  await ausstehendMachen();
  await db.run('DROP TABLE IF EXISTS probe_fk');
  const vorherKette = await kette(company.id);
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    // wie eine neue Migration, die auf users/companies verweist; der Dump der Sicherung kennt die Tabelle nicht
    await db.run('CREATE TABLE probe_fk (id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id), company_id INTEGER REFERENCES companies(id))');
    throw new Error('Probe: zweite Migration scheitert');
  };
  let lauf;
  try {
    lauf = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(lauf.veraendert, true);
  assert.ok(lauf.sicherung);
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'wartung.js'), ...args], { env: process.env, encoding: 'utf8' });
  const r = cli('zurueck', lauf.sicherung, '--ja', '--trotz-verbindungen');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const da = await db.get("SELECT to_regclass('probe_fk') AS t");
  assert.equal(da.t, null, 'Tabelle der gescheiterten Migration ist weg');
  assert.equal((await wartung.schemaStand()).unvollstaendig, null, 'Marke ist weg');
  const jetzt = await kette(company.id);
  assert.deepEqual(jetzt.slice(0, vorherKette.length), vorherKette);
  assert.equal((await archive.verify(company.id, { deep: true })).ok, true);
});

test('Update verweigert sich, wenn pg_dump nicht zur Server-Hauptversion passt (Rückweg wäre nicht möglich)', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const vorher = process.env.BELEGBAUM_PG_DUMP;
  const dir = fs.mkdtempSync(path.join(tmp, 'falsch-'));
  const falsch = path.join(dir, 'pg_dump');
  fs.writeFileSync(falsch, '#!/bin/sh\necho "pg_dump (PostgreSQL) 99.0"\n', { mode: 0o755 });
  process.env.BELEGBAUM_PG_DUMP = falsch;
  const sicherungenVorher = sicherungen().length;
  try {
    const r = await wartung.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.equal(r.art, 'werkzeug');
    assert.match(r.fehler, /nicht zurückspielen/);
    assert.equal(await angewendet(LETZTE), false, 'nichts migriert');
    assert.equal(sicherungen().length, sicherungenVorher, 'keine Sicherung');
    assert.equal((await wartung.schemaStand()).unvollstaendig, null, 'keine Marke');
  } finally {
    if (vorher === undefined) delete process.env.BELEGBAUM_PG_DUMP;
    else process.env.BELEGBAUM_PG_DUMP = vorher;
  }
});

/** Aufruf des CLI als eigener Prozess (Exit-Code und Ausgabe wie beim Betreiber). */
function cli(...args) {
  const { spawnSync } = require('child_process');
  return spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'wartung.js'), ...args], { env: process.env, encoding: 'utf8' });
}

/** Skript, das statt eines pg-Werkzeugs läuft (Wegwerf-Ordner). */
function werkzeugSkript(name, inhalt) {
  const datei = path.join(fs.mkdtempSync(path.join(tmp, 'werkzeug-')), name);
  fs.writeFileSync(datei, `#!/bin/sh\n${inhalt}\n`, { mode: 0o755 });
  return datei;
}

test('Bestand: ein Update, das einen Benutzer verliert, besteht die Nachprüfung nicht; sonst steht der Bestand in der Ausgabe', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const meldungen = [];
  const ok = await wartung.update({ melde: (_s, t) => meldungen.push(t) });
  assert.equal(ok.ok, true, ok.fehler);
  assert.ok(meldungen.some((t) => /^Bestand erhalten: .*1 Benutzer.*1 Firma/.test(t)), meldungen.join(' | '));
  assert.ok(meldungen.some((t) => /^Kette intakt: 1 Firma, \d+ Kettenglieder, 2 Archivversionen, tief geprüft\.$/.test(t)), meldungen.join(' | '));

  await ausstehendMachen();
  const echt = db.migrate;
  const vorher = await db.get('SELECT COUNT(*) AS n FROM users');
  db.migrate = async (o) => {
    const r = await echt(o);
    // eine fehlerhafte Migration, die einen Benutzer samt Mitgliedschaft wegräumt
    await db.run('DELETE FROM company_users WHERE user_id=(SELECT MIN(id) FROM users)');
    await db.run('DELETE FROM users WHERE id=(SELECT MIN(id) FROM users)');
    return r;
  };
  let lauf;
  try {
    lauf = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(lauf.ok, false);
  assert.equal(lauf.schritt, 'nachpruefung');
  assert.equal(lauf.art, 'bestand', 'fehlender Bestand: nur der Rückweg hilft ' + lauf.details.join(' / '));
  assert.equal(lauf.veraendert, true);
  assert.ok(lauf.details.some((d) => /^Benutzer: \d+ → \d+/.test(d)), lauf.details.join(' | '));
  assert.ok(lauf.details.some((d) => /Benutzer mit ID/.test(d)));
  assert.ok(Number(vorher.n) >= 1);
});

test('Fortsetzung: das Siegel von vor dem abgebrochenen Update wird geprüft, das Kettenglied nennt alle Migrationen', opts, async () => {
  const company = await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    throw new Error('Probe: Abbruch nach der Migration');
  };
  let erst;
  try {
    erst = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(erst.veraendert, true);
  // Der Ausgangsstand steht als Anker „begonnen“ im Protokoll, geschrieben VOR der Marke
  const anker = (await wartung.leseProtokoll(10)).find((e) => e.ereignis === 'begonnen');
  assert.ok(anker, 'Anker im Protokoll');
  assert.ok(Array.isArray(anker.siegel) && anker.siegel.length === 1, 'Siegel im Anker');
  assert.ok(anker.bestand && anker.bestand.zahlen.users >= 1, 'Bestand im Anker');
  assert.ok(anker.fingerabdruck && Object.keys(anker.fingerabdruck).length === 1, 'Fingerabdruck im Anker (auch bei intakter Kette)');
  assert.equal(anker.sicherung, erst.sicherung);

  // Kette dazwischen neu geschrieben (gleiche Länge, gültige Hashes): die Fortsetzung verweigert sich
  await manipuliere(`DELETE FROM audit_chain WHERE company_id=${company.id}`);
  await db.exec(`DELETE FROM activity_log WHERE company_id=${company.id}`);
  for (const i of [1, 2, 3]) await archive.appendAuditEntry(company.id, { entity: 'test', action: 'probe', message: `Anders ${i}`, payload: { i } });
  const abgelehnt = await wartung.update();
  assert.equal(abgelehnt.ok, false);
  assert.equal(abgelehnt.veraendert, true);
  assert.equal(abgelehnt.art, 'fingerabdruck');
  assert.equal(abgelehnt.schritt, 'vorpruefung');
  assert.match(abgelehnt.fehler, /seit dem abgebrochenen Update verändert/);
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'Marke bleibt');
});

test('Fortsetzung: Kettenglied nennt auch die Migrationen des abgebrochenen Laufs', opts, async () => {
  const company = await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    throw new Error('Probe: Abbruch nach der Migration');
  };
  try {
    await wartung.update();
  } finally {
    db.migrate = echt;
  }
  const zweit = await wartung.update();
  assert.equal(zweit.ok, true, zweit.fehler);
  assert.deepEqual(zweit.migrationen, []);
  const glied = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(glied.message, new RegExp(`1 Migration \\(${LETZTE}\\)`));
});

test('Protokoll: Programmstand je Lauf; ein Abbruch nennt den Stand des letzten erfolgreichen Laufs', opts, async () => {
  await firmaMitKette();
  const vorherBuild = process.env.BELEGBAUM_BUILD;
  try {
    process.env.BELEGBAUM_BUILD = 'aaa1111';
    await ausstehendMachen();
    const ok = await wartung.update();
    assert.equal(ok.ok, true, ok.fehler);
    assert.equal((await wartung.leseProtokoll(1))[0].commit, 'aaa1111');

    process.env.BELEGBAUM_BUILD = 'bbb2222';
    await ausstehendMachen();
    const echt = db.migrate;
    db.migrate = async (o) => {
      await echt(o);
      throw new Error('Probe: Abbruch nach der Migration');
    };
    let lauf;
    try {
      lauf = await wartung.update();
    } finally {
      db.migrate = echt;
    }
    assert.equal(lauf.veraendert, true);
    assert.equal(lauf.commit, 'bbb2222');
    assert.equal(lauf.vorherigerStand.commit, 'aaa1111');
    const out = cli('update', '--json', '--trotz-verbindungen');
    // die Fortsetzung läuft hier ohne Fehler durch; entscheidend ist, dass die JSON-Ausgabe das Siegel nicht enthält
    assert.ok(!/"siegel"/.test(out.stdout));
  } finally {
    if (vorherBuild === undefined) delete process.env.BELEGBAUM_BUILD;
    else process.env.BELEGBAUM_BUILD = vorherBuild;
  }
});

test('Aufräumen: nur die jüngsten Update-Sicherungen bleiben, bei offenem Update alle', opts, async () => {
  await firmaMitKette();
  for (const n of fs.readdirSync(process.env.BELEGBAUM_BACKUP_DIR)) fs.rmSync(path.join(process.env.BELEGBAUM_BACKUP_DIR, n), { force: true });
  for (let i = 0; i < 7; i += 1) await backup.createBackup({ kind: 'update' });
  assert.equal(sicherungen().length, 7);
  // offenes Update: nichts wird gelöscht
  await db.run('INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT (id) DO NOTHING', wartung.MARKE);
  assert.deepEqual(await backup.pruneUpdateBackups(5), []);
  await db.run('DELETE FROM schema_migrations WHERE id=?', wartung.MARKE);
  const weg = await backup.pruneUpdateBackups(5);
  assert.equal(weg.length, 2);
  assert.equal(sicherungen().length, 5);
  // es sind die ältesten, die gehen
  assert.ok(weg.every((n) => sicherungen().every((b) => n < b)));
});

test('Rückweg: nennt vorher, was nach der Sicherung entstanden ist, und verlangt --verluste-ok; danach ist es weg', opts, async () => {
  const company = await firmaMitKette();
  const sicherung = await backup.createBackup({ kind: 'update' });
  assert.ok(Array.isArray(sicherung.chain) && sicherung.chain[0].chain_links >= 3, 'Kettenstand im Manifest');
  await utils.log(company.id, null, 'test', null, 'probe', 'nach der Sicherung 1');
  await utils.log(company.id, null, 'test', null, 'probe', 'nach der Sicherung 2');
  const vorherKette = (await kette(company.id)).length;

  const ohne = cli('zurueck', sicherung.name, '--ja', '--trotz-verbindungen');
  assert.equal(ohne.status, 64, ohne.stdout + ohne.stderr);
  assert.match(ohne.stdout, /Firma \d+ \(.*\): 2 Kettenglieder/);
  assert.match(ohne.stdout, /--verluste-ok/);
  assert.equal((await kette(company.id)).length, vorherKette, 'ohne Bestätigung unverändert');

  const mit = cli('zurueck', sicherung.name, '--ja', '--verluste-ok', '--trotz-verbindungen');
  assert.equal(mit.status, 0, mit.stdout + mit.stderr);
  assert.match(mit.stdout, /Bestand: 1 Benutzer, 1 Firma/);
  // 3 Glieder von der Sicherung + das Glied „Datensicherung wiederhergestellt“; die zwei späteren sind weg
  const nachher = await kette(company.id);
  assert.equal(nachher.length, vorherKette - 2 + 1);
  const glied = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(glied.message, /nicht in der Sicherung, nur in belegbaum-.*-pre-restore\.tar\.gz: Firma \d+ \(.*\): 2 Kettenglieder/);

  // Kontrolle: ohne Verlust braucht es keine Bestätigung
  const frisch = await backup.createBackup({ kind: 'update' });
  const klar = cli('zurueck', frisch.name, '--ja', '--trotz-verbindungen');
  assert.equal(klar.status, 0, klar.stdout + klar.stderr);
  assert.match(klar.stdout, /Es geht nichts verloren/);
});

test('Wiederherstellen: bricht pg_restore mitten im Einspielen ab, bleibt die Datenbank unverändert und es bleibt keine Sicherung zurück', opts, async () => {
  const company = await firmaMitKette();
  const sicherung = await backup.createBackup({ kind: 'update' });
  const benutzer = (await db.all('SELECT id FROM users ORDER BY id')).map((u) => u.id);
  const migrationen = (await db.all('SELECT id FROM schema_migrations ORDER BY id')).map((m) => m.id);
  const ketteVorher = await kette(company.id);
  const dateienVorher = sicherungen();

  const vorher = process.env.BELEGBAUM_PG_RESTORE;
  // gibt SQL aus, das die Benutzertabelle löschen würde, und bricht dann ab
  process.env.BELEGBAUM_PG_RESTORE = werkzeugSkript('pg_restore', "echo 'SELECT 1;'; sleep 1; echo 'fehler mitten im Einspielen' >&2; exit 1");
  try {
    await assert.rejects(
      () => backup.restoreBackup({ archivePath: backup.backupPath(sicherung.name), label: sicherung.name, migrate: false }),
      /** @param {any} e */ (e) => e.status === 500 && /Das Zurückspielen ist fehlgeschlagen/.test(e.message) && /fehler mitten im Einspielen/.test(e.roh) && e.veraendert === false
    );
  } finally {
    if (vorher === undefined) delete process.env.BELEGBAUM_PG_RESTORE;
    else process.env.BELEGBAUM_PG_RESTORE = vorher;
  }
  assert.deepEqual((await db.all('SELECT id FROM users ORDER BY id')).map((u) => u.id), benutzer, 'Benutzer unverändert');
  assert.deepEqual((await db.all('SELECT id FROM schema_migrations ORDER BY id')).map((m) => m.id), migrationen);
  assert.deepEqual(await kette(company.id), ketteVorher, 'Kette unverändert');
  assert.deepEqual(sicherungen(), dateienVorher, 'keine pre-restore-Sicherung zurückgeblieben');
});

test('Wiederherstellen: ohne psql meldet zurueck das vorher und legt keine Sicherung an', opts, async () => {
  await firmaMitKette();
  const sicherung = await backup.createBackup({ kind: 'update' });
  const dateienVorher = sicherungen();
  const vorher = process.env.BELEGBAUM_PSQL;
  process.env.BELEGBAUM_PSQL = '/nicht/vorhanden/psql';
  try {
    const r = cli('zurueck', sicherung.name, '--ja', '--trotz-verbindungen');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /psql wurde nicht gefunden/);
  } finally {
    if (vorher === undefined) delete process.env.BELEGBAUM_PSQL;
    else process.env.BELEGBAUM_PSQL = vorher;
  }
  assert.deepEqual(sicherungen(), dateienVorher);
});

test('Wiederherstellen in der Oberfläche: Migrationen danach stehen im Kettenglied', opts, async () => {
  const company = await firmaMitKette();
  await ausstehendMachen();
  const sicherung = await backup.createBackup({ kind: 'update' });
  const r = await backup.restoreBackup({ archivePath: backup.backupPath(sicherung.name), label: sicherung.name });
  assert.deepEqual(r.migrated, [LETZTE]);
  const glied = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(glied.message, new RegExp(`danach migriert: ${LETZTE}`));
});

test('Bekannte Kettenstörung: Update nur mit Begründung, die Störung bleibt unrepariert und wird im Protokoll und in der Kette vermerkt', opts, async () => {
  const company = await firmaMitKette();
  await manipuliere(`UPDATE audit_chain SET message='manipuliert' WHERE company_id=${company.id} AND seq=2`);
  await ausstehendMachen();
  // ohne Begründung und mit zu kurzer Begründung: Abbruch in der Vorprüfung
  const ohne = await wartung.update();
  assert.equal(ohne.ok, false);
  assert.equal(ohne.veraendert, false);
  assert.equal(ohne.art, 'kette');
  assert.equal(ohne.schritt, 'vorpruefung');
  assert.match(ohne.fehler, /schon vor dem Update nicht intakt/);
  assert.equal(await angewendet(LETZTE), false);
  const kurz = await wartung.update({ ketteBekannt: 'ist bekannt' });
  assert.equal(kurz.ok, false);
  assert.equal(kurz.art, 'kette');
  assert.equal(kurz.schritt, 'vorpruefung');
  assert.match(kurz.fehler, /zu kurz/);
  assert.equal(await angewendet(LETZTE), false);
  // genau drei Wörter reichen nicht, vier sind die Grenze
  const drei = await wartung.update({ ketteBekannt: 'Glied zwei bekannt' });
  assert.match(drei.fehler, /zu kurz/);
  assert.equal(await angewendet(LETZTE), false);

  const ketteVorher = await kette(company.id);
  const grund = 'Glied 2 beim Restore-Test 2026-12-01 verändert, siehe Verfahrensdokumentation 12';
  const meldungen = [];
  const r = await wartung.update({ ketteBekannt: grund, melde: (_s, t) => meldungen.push(t) });
  assert.equal(r.ok, true, r.fehler);
  assert.equal(await angewendet(LETZTE), true);
  assert.ok(meldungen.some((t) => /als bekannt bestätigt/.test(t)));
  assert.ok(!meldungen.some((t) => /^Kette intakt:/.test(t)), 'bei bestätigter Störung wird keine intakte Kette behauptet');
  // die Störung ist nicht repariert: Glied 2 bleibt, wie es war; genau ein Glied kam dazu
  const ketteNachher = await kette(company.id);
  assert.deepEqual(ketteNachher.slice(0, ketteVorher.length), ketteVorher);
  assert.equal(ketteNachher.length, ketteVorher.length + 1);
  const glied = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(glied.message, /trotz bekannter Kettenstörung \(Begründung: Glied 2 beim Restore-Test/);
  const [eintrag] = await wartung.leseProtokoll(1);
  assert.equal(eintrag.kette_bekannt, grund);
  // die Prüfung bleibt ehrlich rot
  assert.equal((await wartung.pruefen()).ok, false);
});

test('Bekannte Kettenstörung: eine andere oder neue Störung während des Updates ist weiter ein Befund', opts, async () => {
  const company = await firmaMitKette();
  await manipuliere(`UPDATE audit_chain SET message='manipuliert' WHERE company_id=${company.id} AND seq=2`);
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    // die „Migration“ verändert zusätzlich ein anderes Glied: das ist nicht das, was bestätigt wurde
    await manipuliere(`UPDATE audit_chain SET message='noch eins' WHERE company_id=${company.id} AND seq=1`);
    return res;
  };
  let r;
  try {
    r = await wartung.update({ ketteBekannt: 'Glied zwei ist bekannt' }); // genau vier Wörter: die Grenze gilt
  } finally {
    db.migrate = echt;
  }
  assert.equal(r.ok, false);
  assert.equal(r.schritt, 'nachpruefung');
  assert.equal(r.veraendert, true);
});

test('CLI: --kette-bekannt braucht einen Wert, unbekannte Optionen werden abgewiesen', opts, async () => {
  const a = cli('update', '--kette-bekannt');
  assert.equal(a.status, 64, a.stdout + a.stderr);
  assert.match(a.stderr, /braucht einen Wert/);
  const b = cli('update', '--unbekannt');
  assert.equal(b.status, 64);
});

test('Verluste beim Zurückspielen: unbekannt ohne Kettenstand, Archivversionen, neue Firmen und Benutzer zählen, abweichende Kette ist eine Obergrenze', opts, async () => {
  const company = await firmaMitKette();
  const jetzt = await db.get('SELECT COUNT(*) AS n FROM audit_chain WHERE company_id=?', company.id);
  const versionen = await db.get('SELECT COUNT(*) AS n FROM archive_documents WHERE company_id=?', company.id);
  const letzteKette = await db.get('SELECT hash FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  const letztesArchiv = await db.get('SELECT hash FROM archive_documents WHERE company_id=? ORDER BY id DESC LIMIT 1', company.id);
  const benutzer = (await db.all('SELECT id FROM users ORDER BY id')).map((u) => u.id);
  // ältere Sicherungen tragen keinen Kettenstand: unbekannt, nicht „nichts geht verloren“
  assert.equal(await backup.verlusteGegen(null), null);
  assert.equal(await backup.verlusteGegen({}), null);
  assert.equal(await backup.verlusteGegen({ chain: 'kaputt' }), null);
  // Stand wie jetzt (mit Hashes): nichts geht verloren
  const gleich = { chain: [{ company_id: company.id, chain_links: Number(jetzt.n), chain_last_hash: letzteKette.hash, archive_versions: Number(versionen.n), archive_last_hash: letztesArchiv.hash }], user_ids: benutzer };
  const nichts = await backup.verlusteGegen(gleich);
  assert.deepEqual(nichts, { firmen: [], benutzer: [] });
  assert.equal(backup.verlusteLeer(nichts), true);
  assert.equal(backup.verlusteLeer(null), false);
  // nur Archivversionen sind jünger (ohne Hash der Sicherung: Differenz): eine Version geht verloren, kein Kettenglied
  const nurBelege = await backup.verlusteGegen({ chain: [{ company_id: company.id, chain_links: Number(jetzt.n), archive_versions: Number(versionen.n) - 1 }] });
  assert.deepEqual(nurBelege.firmen.map((f) => [f.chain_links, f.archive_versions, f.abweichend]), [[0, 1, false]]);
  assert.deepEqual(backup.verlusteText(nurBelege), [`Firma ${company.id} (Test GmbH): 1 Archivversion`]);
  // eine Firma, die in der Sicherung noch nicht stand, geht samt Kette verloren
  const neu = await backup.verlusteGegen({ chain: [{ company_id: company.id + 1000, chain_links: 5, archive_versions: 5 }] });
  assert.deepEqual(neu.firmen.map((f) => [f.chain_links, f.archive_versions]), [[Number(jetzt.n), Number(versionen.n)]]);
  // abweichende Kette: gleiche Länge, anderer letzter Hash (z. B. nach einem früheren Rückweg) → Obergrenze statt „nichts“
  const abw = await backup.verlusteGegen({ chain: [{ company_id: company.id, chain_links: Number(jetzt.n), chain_last_hash: 'anderer-hash', archive_versions: Number(versionen.n), archive_last_hash: letztesArchiv.hash }], user_ids: benutzer });
  assert.deepEqual(abw.firmen.map((f) => [f.chain_links, f.archive_versions, f.abweichend]), [[Number(jetzt.n), 0, true]]);
  assert.match(backup.verlusteText(abw)[0], /Obergrenze/);
  // Benutzer, die erst nach der Sicherung angelegt wurden, werden genannt
  const mitBenutzer = await backup.verlusteGegen({ ...gleich, user_ids: [] });
  assert.equal(mitBenutzer.benutzer.length, benutzer.length);
  assert.match(backup.verlusteText(mitBenutzer).at(-1), /^1 Benutzer, die nach der Sicherung angelegt wurden \(.+@.+\)$/);
  // Mehrzahl
  assert.match(backup.verlusteText({ firmen: [{ company_id: 1, name: 'X', chain_links: 3, archive_versions: 2, abweichend: false }], benutzer: [] })[0], /3 Kettenglieder und 2 Archivversionen/);
  assert.match(backup.verlusteText({ firmen: [{ company_id: 1, name: 'X', chain_links: 1, archive_versions: 0, abweichend: false }], benutzer: [] })[0], /1 Kettenglied$/);
});

test('Bekannte Kettenstörung: ein zweiter Bruch oder ein verändertes Belegarchiv nach dem bestätigten wird erkannt, nicht „intakt“ gemeldet', opts, async () => {
  const company = await firmaMitKette();
  await manipuliere(`UPDATE audit_chain SET message='manipuliert' WHERE company_id=${company.id} AND seq=2`);
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    // zweiter Bruch HINTER dem bestätigten (den meldet verify nicht mehr, solange der erste besteht) und ein verändertes Archiv
    await manipuliere(`UPDATE audit_chain SET message='zweiter Bruch' WHERE company_id=${company.id} AND seq=3`);
    await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
    try {
      await db.exec(`UPDATE archive_documents SET number='MANIPULIERT' WHERE company_id=${company.id} AND id=(SELECT MAX(id) FROM archive_documents WHERE company_id=${company.id})`);
    } finally {
      await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
    }
    return res;
  };
  let r;
  try {
    r = await wartung.update({ ketteBekannt: 'Glied zwei ist bekannt und dokumentiert' });
  } finally {
    db.migrate = echt;
  }
  assert.equal(r.ok, false);
  assert.equal(r.schritt, 'nachpruefung');
  assert.equal(r.veraendert, true);
  assert.ok(r.details.some((d) => /Die Kette bis zum Stand von vor dem Update ist nicht mehr dieselbe/.test(d)), r.details.join(' | '));
  assert.ok(r.details.some((d) => /Das Belegarchiv bis zum Stand von vor dem Update ist nicht mehr dasselbe/.test(d)), r.details.join(' | '));
});

test('Fortsetzung nach einem Rückweg außerhalb von wartung.js: der jüngste Lauf ohne Marke zählt, nicht der davor', opts, async () => {
  await firmaMitKette();
  const abbrechen = async () => {
    await ausstehendMachen();
    const echt = db.migrate;
    db.migrate = async (o) => {
      await echt(o);
      throw new Error('Probe: Abbruch nach der Migration');
    };
    try {
      return await wartung.update();
    } finally {
      db.migrate = echt;
    }
  };
  // Lauf A bricht ab; der Rückweg geschieht außerhalb (wie belegbaum-host zurueck): kein Protokolleintrag dazu
  await ausstehendMachen();
  const stand = await backup.createBackup({ kind: 'update' });
  const a = await abbrechen();
  assert.equal(a.veraendert, true);
  const zeilenVorRueckweg = fs.readFileSync(wartung.protokollDatei(), 'utf8');
  const r = cli('zurueck', stand.name, '--ja', '--verluste-ok', '--trotz-verbindungen');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  fs.writeFileSync(wartung.protokollDatei(), zeilenVorRueckweg); // der Rückweg-Eintrag fehlt, wie beim Host-Skript
  // ein regulär gelöschter Entwurf zwischen den Läufen: der Bestand von Lauf A gilt nicht mehr
  await db.run('DELETE FROM invoices WHERE id=(SELECT MAX(id) FROM invoices)');
  const b = await abbrechen();
  assert.equal(b.veraendert, true);
  const offen = await wartung.offenerLauf();
  assert.equal(offen.erster.sicherung, b.sicherung, 'der offene Lauf beginnt bei Lauf B');
  const fort = await wartung.update();
  assert.equal(fort.ok, true, fort.fehler + ' ' + (fort.details || []).join(' | '));
  assert.equal(fort.sicherung, b.sicherung);
  // `rueckweg-vermerken` (vom Host-Skript gerufen) beendet einen offenen Lauf im Protokoll
  const c = await abbrechen();
  assert.equal(c.veraendert, true);
  const v = cli('rueckweg-vermerken', 'belegbaum-x-update.tar.gz');
  assert.equal(v.status, 0, v.stdout + v.stderr);
  assert.equal((await wartung.offenerLauf()).eintraege.length, 0);
});

test('Vorheriger Programmstand: ein Rückweg-Eintrag zählt nicht als erfolgreicher Lauf', opts, async () => {
  await firmaMitKette();
  const vorherBuild = process.env.BELEGBAUM_BUILD;
  try {
    process.env.BELEGBAUM_BUILD = 'aaaa-X';
    await ausstehendMachen();
    assert.equal((await wartung.update()).ok, true);
    process.env.BELEGBAUM_BUILD = 'bbbb-Y';
    await wartung.protokolliereRueckweg({ sicherung: 'belegbaum-x-update.tar.gz' }); // Rückweg mit dem Programm Y
    process.env.BELEGBAUM_BUILD = 'cccc-Z';
    await ausstehendMachen();
    const echt = db.migrate;
    db.migrate = async (o) => {
      await echt(o);
      throw new Error('Probe: Abbruch nach der Migration');
    };
    let lauf;
    try {
      lauf = await wartung.update();
    } finally {
      db.migrate = echt;
    }
    assert.equal(lauf.vorherigerStand.commit, 'aaaa-X', 'Y lief nie erfolgreich');
  } finally {
    if (vorherBuild === undefined) delete process.env.BELEGBAUM_BUILD;
    else process.env.BELEGBAUM_BUILD = vorherBuild;
  }
});

test('Wiederherstellen: Wartungsmodus gilt schon vor der Sicherung des jetzigen Stands (nichts Bestätigtes geht dazwischen verloren)', opts, async () => {
  await firmaMitKette();
  const sicherung = await backup.createBackup({ kind: 'update' });
  const echtesDump = process.env.BELEGBAUM_PG_DUMP;
  const echtesRestore = process.env.BELEGBAUM_PG_RESTORE;
  const marke = path.join(tmp, 'pre-dump-lief');
  // verlangsamt pg_dump, damit der Test mitten in der Sicherung nachsehen kann; meldet, dass sie lief
  process.env.BELEGBAUM_PG_DUMP = werkzeugSkript('pg_dump', `touch "${marke}"; sleep 2; exec "${echtesDump || 'pg_dump'}" "$@"`);
  try {
    const lauf = backup.restoreBackup({ archivePath: backup.backupPath(sicherung.name), label: sicherung.name, migrate: false });
    const deadline = Date.now() + 15000;
    while (!fs.existsSync(marke) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(marke), 'die Sicherung des jetzigen Stands läuft');
    assert.equal(maintenance.status().active, true, 'Wartungsmodus ist schon aktiv, während sie läuft');
    await lauf;
  } finally {
    if (echtesDump === undefined) delete process.env.BELEGBAUM_PG_DUMP;
    else process.env.BELEGBAUM_PG_DUMP = echtesDump;
    if (echtesRestore === undefined) delete process.env.BELEGBAUM_PG_RESTORE;
    else process.env.BELEGBAUM_PG_RESTORE = echtesRestore;
  }
  assert.equal(maintenance.status().active, false, 'danach wieder frei');
});

/** Fremde Datenbankverbindung (wie ein laufender Server), bis `ende()` aufgerufen wird. */
async function fremdeVerbindung() {
  const { Client } = require('pg');
  const c = new Client({
    host: process.env.PGHOST || '127.0.0.1', port: Number(process.env.PGPORT || 5432), user: process.env.PGUSER || 'belegbaum',
    password: process.env.PGPASSWORD || 'belegbaum', database: process.env.PGDATABASE, application_name: 'belegbaum-server-probe',
  });
  await c.connect();
  return { ende: () => c.end() };
}

test('Fortsetzung: ein früher Fehlversuch (offene Verbindung) dazwischen verdeckt den Bestandsverlust nicht', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const r = await echt(o);
    await db.run('DELETE FROM company_users WHERE user_id=(SELECT MIN(id) FROM users)');
    await db.run('DELETE FROM users WHERE id=(SELECT MIN(id) FROM users)');
    return r;
  };
  let erst;
  try {
    erst = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(erst.art, 'bestand');
  assert.equal(erst.veraendert, true);

  // zweiter Versuch scheitert früh an einer offenen Verbindung: die Datenbank gilt trotzdem als verändert
  const fremd = await fremdeVerbindung();
  let frueh;
  try {
    frueh = await wartung.update();
  } finally {
    await fremd.ende();
  }
  assert.equal(frueh.ok, false);
  assert.equal(frueh.art, 'verbindungen');
  assert.equal(frueh.veraendert, true, 'die Marke steht: nicht „nichts verändert“');
  assert.equal((await wartung.leseProtokoll(1))[0].fortsetzung, true);

  // dritter Versuch: der Bestandsverlust wird weiter erkannt (Vorprüfung), der Rückweg ist genannt
  const dritt = await wartung.update();
  assert.equal(dritt.ok, false);
  assert.equal(dritt.art, 'bestand');
  assert.equal(dritt.schritt, 'vorpruefung');
  assert.equal(dritt.sicherung, erst.sicherung, 'die Sicherung des ersten Laufs steht auch bei Abbruch in der Vorprüfung');
  assert.ok(dritt.details.some((d) => /^Benutzer: \d+ → \d+/.test(d)), dritt.details.join(' | '));
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'Marke bleibt');
});

test('offenerLauf: der jüngste Anker „begonnen“ zählt; Läufe dazwischen verdecken ihn nicht, ältere Anker werden nicht herangezogen', opts, async () => {
  await firmaMitKette();
  const zeile = (e) => JSON.stringify({ at: new Date().toISOString(), quelle: 'befehl', version: '0.9.0', migrationen: [], ausstehend: [], firmen: 1, ...e }) + '\n';
  const anker = (name) => zeile({ ereignis: 'begonnen', sicherung: name, siegel: [], bestand: { zahlen: {}, benutzer: [], firmen: [] }, fingerabdruck: {}, ausstehend: ['0042_x'] });
  fs.writeFileSync(wartung.protokollDatei(), [
    anker('belegbaum-alt-update.tar.gz'), // früherer Update, außerhalb zurückgenommen (kein Eintrag dazu)
    zeile({ ok: false, veraendert: true, sicherung: 'belegbaum-alt-update.tar.gz', schritt: 'migration' }),
    anker('belegbaum-neu-update.tar.gz'),
    zeile({ ok: false, veraendert: false, unerreichbar: true, schritt: 'vorpruefung' }),
    zeile({ ok: false, veraendert: false, schritt: 'vorpruefung', fehler: 'SSL' }), // jeder Fehlversuch dazwischen
    zeile({ ok: false, veraendert: true, fortsetzung: true, schritt: 'nachpruefung' }),
  ].join(''));
  const offen = await wartung.offenerLauf();
  assert.equal(offen.erster.sicherung, 'belegbaum-neu-update.tar.gz');
  assert.equal(offen.eintraege.length, 4, 'Anker und die drei Läufe danach');
  assert.deepEqual(offen.migrationen, ['0042_x'], 'die Migrationen des Updates stehen im Anker');

  // ein abgeschlossener Lauf oder Rückweg beendet den offenen Update: kein Anker mehr
  fs.appendFileSync(wartung.protokollDatei(), zeile({ ok: true, schritt: 'zurueck', veraendert: true }));
  const danach = await wartung.offenerLauf();
  assert.equal(danach.erster, null);
  assert.equal(danach.eintraege.length, 0);
  // ohne jeden Anker (Protokoll verloren, Läufe ohne Marke): kein erster
  fs.writeFileSync(wartung.protokollDatei(), zeile({ ok: false, veraendert: true, sicherung: 'belegbaum-x-update.tar.gz', schritt: 'migration' }));
  assert.equal((await wartung.offenerLauf()).erster, null, 'ein Lauf ohne Anker beginnt nichts');
});

test('Programmstand: ohne BELEGBAUM_BUILD der Git-Commit des Programmordners (12 Zeichen)', opts, async () => {
  const vorher = process.env.BELEGBAUM_BUILD;
  delete process.env.BELEGBAUM_BUILD;
  try {
    const stand = wartung.programmStand();
    // im Arbeitsverzeichnis mit Git: Commit; ohne (Image ohne .git): null – beides ist ehrlich, nie ein Platzhalter
    if (fs.existsSync(path.join(__dirname, '..', '..', '.git'))) assert.match(stand, /^[0-9a-f]{12}$/);
    else assert.equal(stand, null);
    process.env.BELEGBAUM_BUILD = 'x'.repeat(60);
    assert.equal(wartung.programmStand().length, 40, 'lange Kennungen werden gekürzt');
  } finally {
    if (vorher === undefined) delete process.env.BELEGBAUM_BUILD;
    else process.env.BELEGBAUM_BUILD = vorher;
  }
});

test('Bekannte Kettenstörung: der Fingerabdruck des ersten Laufs gilt auch für die Fortsetzung (kein Umgehen durch zweiten Versuch)', opts, async () => {
  const company = await firmaMitKette();
  await manipuliere(`UPDATE audit_chain SET message='manipuliert' WHERE company_id=${company.id} AND seq=2`);
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    await manipuliere(`UPDATE audit_chain SET message='zweiter Bruch' WHERE company_id=${company.id} AND seq=3`);
    return res;
  };
  let erst;
  try {
    erst = await wartung.update({ ketteBekannt: 'Glied zwei ist bekannt' });
  } finally {
    db.migrate = echt;
  }
  assert.equal(erst.ok, false);
  assert.equal(erst.art, 'fingerabdruck', 'nur der Rückweg hilft');
  // Die Ursache ist weg, die Änderung an Glied 3 aber nicht: ein zweiter Versuch darf sie nicht „unverändert“ nennen
  const zweit = await wartung.update({ ketteBekannt: 'Glied zwei ist bekannt' });
  assert.equal(zweit.ok, false, 'der zweite Versuch meldet nicht „unverändert“');
  assert.equal(zweit.art, 'fingerabdruck');
  assert.equal(zweit.schritt, 'vorpruefung');
  assert.match(zweit.fehler, /seit dem abgebrochenen Update verändert/);
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'Marke bleibt');
});

test('Verluste beim Zurückspielen: eine kürzere Kette als die der Sicherung gilt als abweichend (Obergrenze)', opts, async () => {
  const company = await firmaMitKette();
  const jetzt = Number((await db.get('SELECT COUNT(*) AS n FROM audit_chain WHERE company_id=?', company.id)).n);
  const v = await backup.verlusteGegen({ chain: [{ company_id: company.id, chain_links: jetzt + 2, chain_last_hash: 'andere', archive_versions: 0 }], user_ids: [] });
  assert.deepEqual(v.firmen.map((f) => [f.chain_links, f.abweichend]), [[jetzt, true]]);
});

test('Fortsetzung ohne Ausgangsstand im Protokoll: keine grüne Zeile, nur der Rückweg', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    throw new Error('Probe: Abbruch nach der Migration');
  };
  try {
    await wartung.update();
  } finally {
    db.migrate = echt;
  }
  fs.rmSync(wartung.protokollDatei(), { force: true }); // Datei verloren
  const r = await wartung.update();
  assert.equal(r.ok, false);
  assert.equal(r.art, 'anker');
  assert.equal(r.veraendert, true);
  assert.match(r.fehler, /Ausgangsstand .* fehlt im Update-Protokoll/);
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'Marke bleibt');
});

test('Abbruch des Prozesses mitten in der Migration (SIGKILL): der Ausgangsstand steht im Protokoll, die Fortsetzung erkennt den Bestandsverlust', opts, async () => {
  const { spawn } = require('child_process');
  await firmaMitKette();
  await ausstehendMachen();
  const patch = path.join(fs.mkdtempSync(path.join(tmp, 'patch-')), 'patch.js');
  fs.writeFileSync(patch, `
    const db = require(${JSON.stringify(path.join(__dirname, '..', '..', 'src', 'db'))});
    const echt = db.migrate;
    db.migrate = async (o) => {
      const r = await echt(o);
      await db.run('DELETE FROM company_users WHERE user_id=(SELECT MIN(id) FROM users)');
      await db.run('DELETE FROM users WHERE id=(SELECT MIN(id) FROM users)');
      await new Promise((x) => setTimeout(x, 30000)); // hier wird der Prozess beendet
      return r;
    };
  `);
  const kind = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'wartung.js'), 'update', '--trotz-verbindungen'], {
    env: { ...process.env, NODE_OPTIONS: `--require=${patch}` }, stdio: 'ignore',
  });
  const ende = new Promise((r) => kind.on('exit', r));
  // warten, bis die Benutzer weg sind (die Migration hat gelaufen und die Marke steht), dann hart beenden
  const frist = Date.now() + 30000;
  for (;;) {
    const n = await db.get('SELECT COUNT(*) AS n FROM users');
    if (Number(n.n) === 0 || Date.now() > frist) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  kind.kill('SIGKILL');
  await ende;
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'Marke steht');
  const anker = (await wartung.leseProtokoll(10)).find((e) => e.ereignis === 'begonnen');
  assert.ok(anker && anker.sicherung && anker.fingerabdruck, 'Anker steht, obwohl der Lauf nie zu Ende kam');
  const fort = await wartung.update({ trotzVerbindungen: true });
  assert.equal(fort.ok, false);
  assert.equal(fort.art, 'bestand');
  assert.equal(fort.sicherung, anker.sicherung, 'der Rückweg steht in der Meldung');
  assert.ok((await wartung.schemaStand()).unvollstaendig, 'Marke bleibt');
});

test('Migration, die eine vorher intakte Kette in der Mitte bricht: nur der Rückweg, auch mit --kette-bekannt in der Fortsetzung', opts, async () => {
  const company = await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    await manipuliere(`UPDATE audit_chain SET message='von der Migration verändert' WHERE company_id=${company.id} AND seq=2`);
    return res;
  };
  let erst;
  try {
    erst = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(erst.ok, false);
  assert.equal(erst.schritt, 'nachpruefung');
  assert.equal(erst.art, 'fingerabdruck', 'nur der Rückweg wird angeboten');
  for (const opt of [{}, { ketteBekannt: 'Ursache geklärt, siehe Verfahrensdoku' }]) {
    const fort = await wartung.update(opt);
    assert.equal(fort.ok, false);
    assert.equal(fort.art, 'fingerabdruck');
    assert.equal(fort.schritt, 'vorpruefung');
    assert.match(fort.fehler, /seit dem abgebrochenen Update verändert/);
    assert.doesNotMatch(fort.fehler, /schon vor dem Update nicht intakt/);
    assert.equal(fort.sicherung, erst.sicherung);
  }
});

test('Update beginnt nicht, wenn der Ausgangsstand nicht ins Protokoll geschrieben werden kann', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  fs.rmSync(wartung.protokollDatei(), { force: true });
  fs.mkdirSync(wartung.protokollDatei()); // das Protokoll ist ein Ordner: Schreiben scheitert
  const echtFehler = console.error;
  console.error = () => {};
  let r;
  try {
    r = await wartung.update();
  } finally {
    console.error = echtFehler;
    fs.rmSync(wartung.protokollDatei(), { recursive: true, force: true });
  }
  assert.equal(r.ok, false);
  assert.equal(r.art, 'protokoll');
  assert.equal(r.veraendert, false, 'noch nichts verändert');
  assert.equal(await angewendet(LETZTE), false, 'nichts migriert');
  assert.equal((await wartung.schemaStand()).unvollstaendig, null, 'keine Marke');
});

test('Migration hängt ein falsches Glied an eine intakte Kette: nur der Rückweg; auch --kette-bekannt in der Fortsetzung hilft nicht', opts, async () => {
  const company = await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run(
      "INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'falscher-vorgaenger', 'h', 'jetzt')",
      company.id, Number(m.s) + 1
    );
    return res;
  };
  let erst;
  try {
    erst = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.equal(erst.ok, false);
  assert.equal(erst.art, 'fingerabdruck', 'das Update hat die Kette gestört: nur der Rückweg');
  for (const opt of [{}, { ketteBekannt: 'Ursache geklärt, siehe Verfahrensdoku' }]) {
    const fort = await wartung.update(opt);
    assert.equal(fort.ok, false);
    assert.equal(fort.art, 'fingerabdruck');
    assert.match(fort.fehler, /das Update selbst hat sie gestört/);
    assert.doesNotMatch(fort.fehler, /schon vor dem Update nicht intakt/);
  }
  assert.equal((await wartung.pruefen()).offenerArt, 'fingerabdruck', 'die Prüfung nennt ebenfalls nur den Rückweg');
});

test('Fingerabdruck: eine später angefügte Spalte an einer WORM-Tabelle ist keine Manipulation', opts, async () => {
  await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    await db.exec('ALTER TABLE audit_chain ADD COLUMN IF NOT EXISTS signatur TEXT');
    await db.exec('ALTER TABLE archive_documents ADD COLUMN IF NOT EXISTS signatur TEXT');
    return res;
  };
  let r;
  try {
    r = await wartung.update();
  } finally {
    db.migrate = echt;
    await db.exec('ALTER TABLE audit_chain DROP COLUMN IF EXISTS signatur');
    await db.exec('ALTER TABLE archive_documents DROP COLUMN IF EXISTS signatur');
  }
  assert.equal(r.ok, true, r.fehler + ' ' + (r.details || []).join(' | '));
});

test('Serverstart im Container nennt die Sicherung des offenen Updates (Anker), nicht die eines früheren', opts, async () => {
  await firmaMitKette();
  const zeile = (e) => JSON.stringify({ at: new Date().toISOString(), quelle: 'befehl', version: '0.9.0', migrationen: [], ausstehend: [], firmen: 1, ...e }) + '\n';
  fs.writeFileSync(wartung.protokollDatei(), [
    zeile({ ok: false, veraendert: true, sicherung: 'belegbaum-frueher-update.tar.gz', schritt: 'migration' }),
    zeile({ ereignis: 'begonnen', sicherung: 'belegbaum-offen-update.tar.gz', siegel: [], bestand: { zahlen: {}, benutzer: [], firmen: [] }, fingerabdruck: {} }),
  ].join(''));
  await db.run('INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT (id) DO NOTHING', wartung.MARKE);
  process.env.BELEGBAUM_CONTAINER = '1';
  try {
    await assert.rejects(() => wartung.beimStart({ logger: { log: () => {} } }), /zurueck belegbaum-offen-update\.tar\.gz --ja/);
  } finally {
    delete process.env.BELEGBAUM_CONTAINER;
    await db.run('DELETE FROM schema_migrations WHERE id=?', wartung.MARKE);
  }
});

test('offenerLauf: auch mehr als 200 Läufe nach dem Anker verdecken ihn nicht', opts, async () => {
  await firmaMitKette();
  const zeile = (e) => JSON.stringify({ at: new Date().toISOString(), quelle: 'befehl', version: '0.9.0', migrationen: [], ausstehend: [], firmen: 1, ...e }) + '\n';
  const viele = Array.from({ length: 300 }, () => zeile({ ok: false, veraendert: true, fortsetzung: true, schritt: 'vorpruefung' })).join('');
  fs.writeFileSync(wartung.protokollDatei(), zeile({ ereignis: 'begonnen', sicherung: 'belegbaum-weit-update.tar.gz' }) + viele);
  assert.equal((await wartung.offenerLauf()).erster.sicherung, 'belegbaum-weit-update.tar.gz');
});

test('CLI: ein nicht klassifizierter Verbindungsfehler (SSL) heißt „nicht erreichbar, Stand unbekannt“, nicht „nicht verändert“', opts, async () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'wartung.js'), 'update'], {
    env: { ...process.env, PGSSLMODE: 'require' }, encoding: 'utf8',
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /nicht erreichbar: dieser Lauf hat nichts verändert, ihren Stand .* konnte er nicht prüfen/);
  assert.doesNotMatch(r.stdout, /bisherige Programmstand kann weiterlaufen/);
});

test('Bestätigte Störung: ein angehängtes Glied mit falschem Vorgänger-Hash derselben Firma wird erkannt', opts, async () => {
  const company = await firmaMitKette();
  await manipuliere(`UPDATE audit_chain SET message='manipuliert' WHERE company_id=${company.id} AND seq=2`);
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run("INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'falsch', 'h', 'jetzt')", company.id, Number(m.s) + 1);
    return res;
  };
  let r;
  try {
    r = await wartung.update({ ketteBekannt: 'Glied zwei ist bekannt und dokumentiert' });
  } finally {
    db.migrate = echt;
  }
  assert.equal(r.ok, false);
  assert.equal(r.art, 'fingerabdruck');
  assert.ok(r.details.some((d) => /ein Eintrag angehängt, dessen Vorgänger-Hash nicht stimmt/.test(d)), r.details.join(' | '));
});

test('„Nur der Rückweg“ bleibt bis zum Rückweg: ein früher Abbruch danach ändert pruefen und Serverstart nicht', opts, async () => {
  const company = await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run("INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'falsch', 'h', 'jetzt')", company.id, Number(m.s) + 1);
    return res;
  };
  try {
    await wartung.update();
  } finally {
    db.migrate = echt;
  }
  const fremd = await fremdeVerbindung();
  try {
    const frueh = await wartung.update();
    assert.equal(frueh.art, 'verbindungen');
  } finally {
    await fremd.ende();
  }
  assert.equal((await wartung.pruefen()).offenerArt, 'fingerabdruck');
  await assert.rejects(() => wartung.beimStart({ logger: { log: () => {} } }), /kann nicht fortgesetzt werden.*Zurück: Server anhalten, dann node scripts\/wartung\.js zurueck belegbaum-.*-update\.tar\.gz --ja/);
});

test('Fortsetzung ohne --schnell nach einem ersten Lauf mit --schnell: ein fehlendes PDF ist „nicht geprüft“, kein Vorwurf an das Update', opts, async () => {
  const company = await firmaMitKette();
  const inv = await db.get('SELECT * FROM invoices WHERE company_id=? LIMIT 1', company.id);
  await archive.archiveOriginal(company, 'invoice', inv, Buffer.from('%PDF-1.4 Probe'), null, undefined);
  // Archiv-PDF fehlt schon vorher (nur die Tiefenprüfung sieht das)
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    await db.exec(`UPDATE archive_documents SET pdf=NULL WHERE company_id=${company.id} AND pdf_hash <> ''`);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    await echt(o);
    throw new Error('Probe: Abbruch nach der Migration');
  };
  try {
    const erst = await wartung.update({ tief: false });
    assert.equal(erst.veraendert, true, erst.fehler + ' ' + (erst.details || []).join(' | '));
  } finally {
    db.migrate = echt;
  }
  const fort = await wartung.update({ tief: true });
  assert.equal(fort.ok, false);
  assert.equal(fort.art, 'kette', 'der Befund bestand beim Beginn (nicht geprüft): Begründung nötig, kein Vorwurf an das Update');
  assert.doesNotMatch(fort.fehler, /das Update selbst hat sie gestört/);
});

test('zurueck mit der Sicherung des abgebrochenen Updates braucht kein --verluste-ok für das, was das Update selbst geschrieben hat', opts, async () => {
  const company = await firmaMitKette();
  await ausstehendMachen();
  const echt = db.migrate;
  db.migrate = async (o) => {
    const res = await echt(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run("INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'falsch', 'h', 'jetzt')", company.id, Number(m.s) + 1);
    return res;
  };
  let erst;
  try {
    erst = await wartung.update();
  } finally {
    db.migrate = echt;
  }
  assert.ok(erst.sicherung);
  const r = cli('zurueck', erst.sicherung, '--ja', '--trotz-verbindungen');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /verwirft, was das abgebrochene Update selbst geschrieben hat/);
  const danach = await wartung.pruefen();
  assert.ok(danach.firmen.every((f) => f.ok), 'danach ist die Kette wieder intakt');
  assert.equal(danach.schema.unvollstaendig, null, 'Marke ist weg');
});
