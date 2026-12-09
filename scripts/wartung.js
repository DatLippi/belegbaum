'use strict';

/**
 * Wartung der Datenbank und der GoBD-Nachweiskette – Befehle für Betreiber.
 *
 *   node scripts/wartung.js pruefen   [--schnell] [--json]       lesende Prüfung (npm run db:pruefen)
 *   node scripts/wartung.js update    [--schnell] [--json] [--immer-sichern] [--trotz-verbindungen] [--kette-bekannt "<Begründung>"]
 *                                                                 Update-Prozedur (npm run db:update)
 *   node scripts/wartung.js zurueck <Sicherung> --ja              Rückweg ohne Server (ohne anschließende Migration)
 *   node scripts/wartung.js protokoll [--json]                    letzte Update-Läufe
 *   node scripts/wartung.js siegel    [--json]                    letzter Hash von Kette und Archiv je Firma
 *                                                                 (zum Aufbewahren außerhalb der Datenbank)
 *   node scripts/wartung.js siegel --vergleiche < siegel.json     früheres Siegel gegen den heutigen Stand prüfen
 *
 * Exit-Codes: 0 in Ordnung · 1 Befund bzw. Abbruch, nichts verändert · 2 Abbruch, Datenbank verändert ·
 * 64 falscher Aufruf. `deploy/belegbaum-host` wertet 1 und 2 unterschiedlich aus (altes Image zurück bzw. angehalten).
 *
 * Logik: src/wartung.js. Anleitung: docs/betrieb.md („Updates“).
 */

// Eigene Verbindungen kennzeichnen, damit die Prüfung auf fremde Verbindungen (laufender Server) sie nicht mitzählt
process.env.PGAPPNAME = `belegbaum-wartung-${process.pid}`;
// Fehler meldet das CLI selbst in Klartext (src/monitoring.js lässt die JSON-Zeile dann weg)
process.env.BELEGBAUM_CLI = '1';

const db = require('../src/db');
const wartung = require('../src/wartung');

const SCHRITTE = {
  vorpruefung: 'Vorprüfung',
  sicherung: 'Sicherung',
  migration: 'Migrationen',
  nachpruefung: 'Nachprüfung',
  protokoll: 'Nachweis',
  fertig: 'Fertig',
};

const HILFE = `Belegbaum-Wartung

  pruefen     prüft Datenbank und Nachweiskette, ändert nichts
  update      Update-Prozedur: Vorprüfung → Sicherung → Migrationen → Nachprüfung → Nachweis
  zurueck     Rückweg ohne Server: eine Sicherung zurückspielen (<Datei> --ja), ohne danach zu migrieren
  protokoll   die letzten Update-Läufe
  siegel      letzter Hash von Kette und Archiv je Firma, zum Aufbewahren außerhalb der Datenbank
              mit --vergleiche: ein früheres Siegel (JSON auf der Standardeingabe) gegen heute prüfen

Optionen:
  --schnell             ohne Tiefenprüfung der archivierten PDFs (schneller bei großen Archiven)
  --json                Ergebnis als JSON (für Überwachung)
  --immer-sichern       update: auch sichern, wenn keine Migration aussteht
  --vergleiche          siegel: früheres Siegel von der Standardeingabe lesen und vergleichen
  --trotz-werkzeug      update: auch wenn pg_dump nicht zur Server-Hauptversion passt (die Sicherung ließe sich dann
                        nicht zurückspielen)
  --kette-bekannt "<Begründung>"
                        update: trotz einer schon vorher bekannten Kettenstörung aktualisieren (mindestens vier Wörter:
                        Ursache und wo sie dokumentiert ist). Die Begründung steht im Protokoll und in der Kette; die
                        Störung wird nicht repariert und muss danach dieselbe sein
  --ja                  zurueck: wirklich ausführen
  --verluste-ok         zurueck: bestätigen, dass Kettenglieder und Belege verloren gehen, die nach der Sicherung
                        entstanden sind (sie bleiben in der „pre-restore“-Sicherung)
  --trotz-verbindungen  update: auch bei offenen Verbindungen anderer Programme (nur, wenn sicher kein
                        Belegbaum-Server mehr läuft)

Beispiele:
  npm run db:pruefen                              alles prüfen (dasselbe wie: node scripts/wartung.js pruefen)
  npm run db:update                               Update nach git pull, Server vorher anhalten
  node scripts/wartung.js siegel --json > siegel-$(date +%F).json
  node scripts/wartung.js siegel --vergleiche < siegel-2026-12-07.json

Exit-Codes: 0 in Ordnung · 1 Befund/Abbruch ohne Änderung · 2 Abbruch nach Änderung · 64 falscher Aufruf
Anleitung: docs/betrieb.md, Abschnitt „Updates“`;

function ziel() {
  const port = process.env.PGPORT && process.env.PGPORT !== '5432' ? `:${process.env.PGPORT}` : '';
  return `${process.env.PGDATABASE || 'belegbaum'} @ ${process.env.PGHOST || '127.0.0.1'}${port}`;
}

// Farbe nur im Terminal und ohne NO_COLOR (https://no-color.org); in Logs und Pipes bleibt die Ausgabe schlicht
const FARBE = process.stdout.isTTY && !process.env.NO_COLOR;
const farbe = (code, text) => (FARBE ? `\x1b[${code}m${text}\x1b[0m` : text);
const ZEICHEN = { '✓': farbe('32', '✓'), '✗': farbe('31', '✗'), '·': farbe('2', '·') };

function zeile(zeichen, titel, text) {
  console.log(`  ${ZEICHEN[zeichen] || zeichen} ${titel.padEnd(13)} ${text}`);
}

function ergebnis(ok, text) {
  console.log(`${farbe(ok ? '1;32' : '1;31', 'Ergebnis:')} ${text}`);
}

/** Was als Nächstes zu tun ist – je Befundart ein Satz. */
function weiter(r) {
  const tipps = [];
  if (r.schema.unvollstaendig) {
    tipps.push(['bestand', 'fingerabdruck', 'anker'].includes(r.offenerArt)
      ? 'Nur der Rückweg hilft (ein Fortsetzen meldet denselben Befund): die Sicherung von vor dem Update zurückspielen (docs/betrieb.md „Updates“).'
      : 'Update fortsetzen (npm run db:update) oder die Sicherung von vor dem Update zurückspielen (docs/betrieb.md „Updates“).');
  }
  if ((r.schema.neu || r.schema.ausstehend.length) && !r.schema.unvollstaendig && r.firmen.every((f) => f.ok)) tipps.push('Schema anlegen bzw. aktualisieren: npm run db:update (Server vorher anhalten).');
  if (r.schema.unbekannt.length) tipps.push('Den neueren Programmstand einsetzen, zu dem diese Datenbank gehört; nichts zurückdrehen.');
  if (r.worm.some((w) => !w.ok)) tipps.push('Schreibschutz wieder einschalten: ALTER TABLE <tabelle> ENABLE TRIGGER <trigger>; und klären, wer ihn abgeschaltet hat.');
  if (r.firmen.some((f) => !f.ok)) tipps.push('Kette nicht reparieren: Ursache klären (Zugriffe auf die Datenbank, letzte Sicherungen) und dokumentieren; Verfahrensdokumentation Abschnitt 12.');
  return tipps;
}

async function befehlPruefen(opts) {
  const r = await wartung.pruefen({ tief: !opts.schnell });
  if (opts.json) {
    console.log(JSON.stringify(r, null, 2));
    return r.ok ? 0 : 1;
  }
  console.log(`Belegbaum-Prüfung · Version ${r.version} · Datenbank ${ziel()}\n`);
  const s = r.schema;
  if (s.unvollstaendig) zeile('✗', 'Update', `vom ${s.unvollstaendig} nicht abgeschlossen`);
  if (s.neu) zeile('✗', 'Schema', 'noch nicht angelegt');
  else {
    const offen = s.ausstehend.length ? `, ${s.ausstehend.length} ausstehend` : ', keine ausstehend';
    const fremd = s.unbekannt.length ? `, ${s.unbekannt.length} unbekannt (Datenbank neuer als Programm)` : '';
    zeile(s.ausstehend.length || s.unbekannt.length ? '✗' : '✓', 'Schema', `${s.angewendet.length} Migrationen angewendet${offen}${fremd}`);
  }
  if (r.worm.length) {
    const alle = r.worm.every((w) => w.ok);
    zeile(alle ? '✓' : '✗', 'Schreibschutz', alle ? `aktiv (${r.worm.map((w) => w.tabelle).join(', ')})` : r.worm.map((w) => `${w.tabelle}: ${w.zustand}`).join(', '));
  }
  for (const f of r.firmen) {
    const text = `Firma ${f.id} ${f.name}: ${wartung.anzahl(f.kette.anzahl, 'Kettenglied', 'Kettenglieder')}, ${wartung.anzahl(f.archiv.anzahl, 'Archivversion', 'Archivversionen')}`;
    zeile(f.ok ? '✓' : '✗', 'Kette', f.ok ? text : `${text} – ${f.grund}`);
  }
  if (!s.neu && !r.firmen.length) zeile('✓', 'Kette', 'noch keine Firma angelegt');
  console.log('');
  if (r.ok) {
    ergebnis(true, `alles in Ordnung${r.tief ? ', tief geprüft' : ', ohne PDF-Tiefenprüfung (--schnell)'}.`);
    return 0;
  }
  ergebnis(false, `${wartung.anzahl(r.befunde.length, 'Befund', 'Befunde')}. Die Prüfung hat nichts verändert.`);
  for (const t of weiter(r)) console.log(`Weiter: ${t}`);
  return 1;
}

async function befehlUpdate(opts) {
  if (!opts.json) console.log(`Belegbaum-Update · Version ${require('../package.json').version} · Datenbank ${ziel()}\n`);
  const r = await wartung.update({
    tief: !opts.schnell,
    immerSichern: opts['immer-sichern'],
    trotzVerbindungen: opts['trotz-verbindungen'],
    trotzWerkzeug: opts['trotz-werkzeug'],
    ketteBekannt: typeof opts['kette-bekannt'] === 'string' ? opts['kette-bekannt'] : '',
    melde: opts.json ? () => {} : (schritt, text) => zeile('✓', SCHRITTE[schritt] || schritt, text),
  });
  const code = r.ok ? 0 : r.veraendert ? 2 : 1;
  if (opts.json) {
    const ausgabe = { ...r, exit: code };
    delete ausgabe.siegel; // Siegel und Fingerabdruck stehen im Protokoll, nicht in der Ausgabe
    delete ausgabe.fingerabdruck;
    if (ausgabe.bekannteStoerung) ausgabe.bekannteStoerung = { begruendung: ausgabe.bekannteStoerung.begruendung, befunde: ausgabe.bekannteStoerung.befunde };
    console.log(JSON.stringify(ausgabe, null, 2));
    return code;
  }
  const ordner = require('../src/backup').backupDir();
  if (r.ok) {
    console.log('');
    const ohnePdf = opts.schnell ? ' (ohne PDF-Tiefenprüfung)' : '';
    if (r.bekannteStoerung) {
      // Die bestätigte Störung ist nicht behoben: die Kette ist weiterhin nicht intakt, auch wenn das Update gelang
      ergebnis(true, 'Update abgeschlossen; Nachweiskette weiterhin NICHT intakt (bestätigte Störung, nicht repariert)' + ohnePdf + '.');
    } else {
      ergebnis(true, (r.migrationen.length || r.fortsetzung ? 'Update abgeschlossen, Nachweiskette intakt' : 'Datenbank ist aktuell, Nachweiskette intakt') + ohnePdf + '.');
    }
    if (r.sicherung) {
      console.log(`Sicherung: ${require('path').join(ordner, r.sicherung)}`);
      console.log('Hinweis: Sie ersetzt keine externe Sicherung (anderer Rechner oder Speicherort).');
    }
    return 0;
  }
  zeile('✗', SCHRITTE[r.schritt] || r.schritt, r.fehler || 'unbekannter Fehler');
  for (const d of r.details || []) console.log(`  ${' '.repeat(15)} · ${d}`);
  console.log('');
  if (!r.veraendert) {
    // Nicht erreichbar: dieser Lauf hat nichts verändert, den Stand (auch eine stehende Marke) aber nicht gesehen
    ergebnis(false, r.art === 'unerreichbar'
      ? 'abgebrochen. Die Datenbank ist nicht erreichbar: dieser Lauf hat nichts verändert, ihren Stand (auch ein offenes Update) konnte er nicht prüfen.'
      : 'abgebrochen. Die Datenbank wurde nicht verändert; der bisherige Programmstand kann weiterlaufen.');
    console.log(`Weiter: ${WEITER[r.art] || WEITER.vorpruefung}`);
    return 1;
  }
  ergebnis(false, 'abgebrochen, nachdem die Datenbank verändert wurde. Der Server startet so nicht (Marke „Update unvollständig“).');
  // Fehlt nach dem Update Bestand (Benutzer, Firmen, Belege), meldet auch ein Fortsetzen denselben Befund: dann hilft nur der Rückweg
  const fortsetzen = !['bestand', 'fingerabdruck', 'anker'].includes(r.art || '');
  const nr = (n) => `  ${fortsetzen ? n : 1}.`;
  const grundRueckweg = r.art === 'bestand' ? 'der Bestand fehlt' : r.art === 'anker' ? 'der Ausgangsstand des Updates fehlt im Protokoll' : 'Kette oder Archiv sind angefasst worden';
  console.log(fortsetzen ? 'Weiter, eins von beiden:' : `Weiter (Fortsetzen hilft hier nicht, ${grundRueckweg}): nur der Rückweg.`);
  if (process.env.INSTANZ) {
    // Läuft unter belegbaum-host: nur dessen Befehle, die npm-Schritte gelten hier nicht
    if (fortsetzen) console.log('  1. Fortsetzen: Ursache beheben (Meldung oben), dann erneut deploy/belegbaum-host update.');
    console.log(`${nr(2)} Zurück auf den Stand vor dem Update: deploy/belegbaum-host zurueck ${process.env.INSTANZ}`);
  } else if (wartung.imContainer()) {
    // Docker-Compose-Installation: die Befehle laufen auf dem Host, nicht im Container
    const wege = wartung.composeWege(r.sicherung);
    if (fortsetzen) {
      console.log('  1. Fortsetzen: Ursache beheben (Meldung oben), dann auf dem Host erneut');
      console.log(`       ${wege.fortsetzen}`);
    }
    console.log(`${nr(2)} Zurück auf den Stand vor dem Update, auf dem Host:`);
    console.log(`       ${wege.zurueck}`);
    console.log('     und danach den vorherigen Programmstand (git checkout, docker compose up -d --build) einsetzen.');
  } else {
    const datei = r.sicherung ? require('path').join(ordner, r.sicherung) : '<Sicherung aus dem Protokoll>';
    if (fortsetzen) console.log('  1. Fortsetzen: Ursache beheben (Meldung oben), dann erneut npm run db:update.');
    console.log(`${nr(2)} Zurück auf den Stand vor dem Update: Server anhalten, dann`);
    console.log(`       node scripts/wartung.js zurueck ${datei} --ja`);
    console.log('     und danach den vorherigen Programmstand einsetzen und starten.');
  }
  if (r.sicherung && !process.env.INSTANZ && !wartung.imContainer()) console.log(`Sicherung: ${require('path').join(ordner, r.sicherung)}`);
  if (r.vorherigerStand) {
    const v = r.vorherigerStand;
    console.log(`Vorheriger Programmstand: ${v.commit} (Version ${v.version}, letzter erfolgreicher Lauf ${new Date(v.at).toLocaleString('de-DE', { timeZone: process.env.BELEGBAUM_TIMEZONE || 'Europe/Berlin' })}); z. B. git checkout ${v.commit}.`);
  } else {
    console.log(`Vorheriger Programmstand: im Protokoll nicht verzeichnet (git reflog zeigt, was vor dem Update ausgecheckt war).${wartung.programmStand() ? '' : ' Künftig festhalten: BELEGBAUM_BUILD=$(git rev-parse --short HEAD) setzen (docs/betrieb.md).'}`);
  }
  console.log('Anleitung: docs/betrieb.md, Abschnitt „Updates“.');
  return 2;
}

/** Ein Satz je Fehlerart für Abbrüche ohne Änderung. */
const WEITER = {
  verbindungen: 'Server und andere Programme auf dieser Datenbank anhalten (Namen in der Meldung), dann erneut. Nur wenn sicher kein Belegbaum-Prozess mehr läuft: --trotz-verbindungen.',
  sperre: 'Warten, bis das andere Update fertig ist (node scripts/wartung.js protokoll), dann erneut.',
  unbekannt: 'Den neueren Programmstand einsetzen, zu dem diese Datenbank gehört; nichts zurückdrehen.',
  werkzeug: 'pg_dump/pg_restore in der Hauptversion des Datenbankservers bereitstellen (BELEGBAUM_PG_DUMP/BELEGBAUM_PG_RESTORE), dann erneut. Nur wenn der Rückweg anders gesichert ist: --trotz-werkzeug.',
  worm: 'Schreibschutz wieder einschalten (ALTER TABLE <tabelle> ENABLE TRIGGER <trigger>) und klären, wer ihn abgeschaltet hat; dann erneut.',
  kette: 'Kette nicht reparieren: Ursache klären und dokumentieren (Verfahrensdokumentation Abschnitt 12). Bis dahin den bisherigen Stand nutzen. Vorgehen, wenn trotzdem aktualisiert werden muss: docs/betrieb.md „Kette schon vor dem Update gebrochen“.',
  unerreichbar: `Verbindung prüfen (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE; Ziel ${ziel()}), dann erneut.`,
  sicherung: 'Sicherung ermöglichen (pg_dump vorhanden und passend zur Serverversion? Platz im Sicherungsordner?), dann erneut.',
  migration: 'Ursache der Migration beheben (Meldung oben), dann erneut; bis dahin den bisherigen Programmstand nutzen.',
  vorpruefung: 'Befund ansehen (npm run db:pruefen), klären, dann erneut.',
};

/**
 * Rückweg ohne Server: spielt eine Sicherung (Update-Sicherung aus dem Sicherungsordner) zurück, ohne danach zu
 * migrieren. Danach den vorherigen Programmstand einsetzen. Ohne --ja zeigt der Befehl nur, was er täte.
 */
async function befehlZurueck(opts, datei) {
  const path = require('path');
  const fs = require('fs');
  const backup = require('../src/backup');
  if (!datei) {
    console.error(`Welche Sicherung? node scripts/wartung.js zurueck <Datei> --ja\nSicherungsordner: ${backup.backupDir()}`);
    return 64;
  }
  const pfad = datei.includes('/') ? path.resolve(datei) : path.join(backup.backupDir(), datei);
  if (!fs.existsSync(pfad)) {
    console.error(`Fehler: Die Sicherung gibt es nicht: ${pfad}`);
    return 1;
  }
  const verbindungen = await wartung.fremdeVerbindungen();
  if (verbindungen.anzahl && !opts['trotz-verbindungen']) {
    console.error(`Fehler: ${wartung.verbindungsMeldung(verbindungen)}. Erst den Server anhalten.`);
    console.error(`Weiter: ${WEITER.verbindungen}`);
    return 1;
  }
  const werkzeuge = await backup.toolsInfo();
  if (!werkzeuge.psql_version) {
    console.error('Fehler: psql wurde nicht gefunden; das Zurückspielen braucht es (BELEGBAUM_PSQL setzen oder postgresql-client installieren). Nichts wurde geändert.');
    return 1;
  }
  if (!werkzeuge.compatible && !opts['trotz-werkzeug']) {
    console.error(`Fehler: pg_restore (${werkzeuge.pg_restore_version || 'nicht gefunden'}) passt nicht zur Hauptversion ${werkzeuge.server_major || '?'} des Datenbankservers; die Sicherung ließe sich nicht zurückspielen. Nichts wurde geändert.`);
    console.error(`Weiter: ${WEITER.werkzeug}`);
    return 1;
  }
  console.log(`Das ersetzt die Datenbank ${ziel()} und die Anlagen vollständig durch ${path.basename(pfad)};`);
  console.log('vorher entsteht eine Sicherung des jetzigen Stands (Art „pre-restore“). Es wird danach nicht migriert.');
  // Was nach der Sicherung entstanden ist, fehlt danach in der Datenbank: vorher nennen und bestätigen lassen
  const verluste = await backup.verlusteGegen(await backup.readManifest(pfad));
  // Die Sicherung des abgebrochenen Updates zurückspielen: was seit ihr geschrieben wurde, hat das Update selbst geschrieben
  // (der Server läuft wegen der Marke nicht); das ist kein Verlust, der eine Bestätigung braucht
  const offenesUpdate = (await wartung.schemaStand()).unvollstaendig
    ? (await wartung.offenerLauf()).erster : null;
  const vomUpdate = !!(offenesUpdate && offenesUpdate.sicherung === path.basename(pfad));
  if (verluste !== null && !backup.verlusteLeer(verluste) && vomUpdate) {
    console.log('Das Zurückspielen verwirft, was das abgebrochene Update selbst geschrieben hat (es bleibt in der „pre-restore“-Sicherung):');
    for (const t of backup.verlusteText(verluste)) console.log(`  · ${t}`);
  } else if (verluste === null) {
    console.log('Hinweis: Diese Sicherung trägt keinen Kettenstand; ob Kettenglieder oder Belege verloren gehen, lässt sich nicht vorab sagen.');
  } else if (!backup.verlusteLeer(verluste)) {
    console.log('Achtung: Das verwirft, was nach dieser Sicherung entstanden ist (es bleibt nur in der „pre-restore“-Sicherung):');
    for (const t of backup.verlusteText(verluste)) console.log(`  · ${t}`);
    if (!opts['verluste-ok']) {
      console.log('Zum Ausführen trotzdem --ja --verluste-ok anhängen.');
      return 64;
    }
  } else {
    console.log('Es geht nichts verloren: alle Kettenglieder, Belege und Benutzer stehen schon in dieser Sicherung.');
  }
  if (!opts.ja) {
    console.log('Zum Ausführen --ja anhängen.');
    return 64;
  }
  try {
    const r = await backup.restoreBackup({ archivePath: pfad, label: path.basename(pfad), migrate: false });
    for (const v of r.verify) zeile(v.ok ? '✓' : '✗', 'Kette', `Firma ${v.company_id}: ${v.ok ? 'intakt' : 'NICHT intakt'}`);
    console.log('');
    ergebnis(r.verify.every((v) => v.ok), `Sicherung eingespielt (Stand ${r.backup_created_at}); vorheriger Stand gesichert in ${r.pre_restore_backup}.`);
    console.log(`Bestand: ${wartung.bestandText(await wartung.bestandStand())}.`);
    console.log('Weiter: den vorherigen Programmstand einsetzen und starten; alle Benutzer müssen sich neu anmelden.');
    return r.verify.every((v) => v.ok) ? 0 : 2;
  } catch (e) {
    console.error(`Fehler: ${e.roh || e.message}`);
    if (e.veraendert) {
      console.error('Die Sicherung ist eingespielt, ein Folgeschritt ist gescheitert: Die Datenbank ist verändert. Befund mit npm run db:pruefen; die Wiederherstellung lässt sich wiederholen.');
      return 2;
    }
    console.error('Die Wiederherstellung läuft in einer Transaktion: Die Datenbank ist unverändert. Befund mit npm run db:pruefen.');
    return 1;
  }
}

/** Vermerkt im Update-Protokoll, dass eine Sicherung außerhalb dieses Programms zurückgespielt wurde (belegbaum-host zurueck). */
async function befehlRueckwegVermerken(opts, datei) {
  if (!datei) {
    console.error('Welche Sicherung? node scripts/wartung.js rueckweg-vermerken <Name der Sicherung>');
    return 64;
  }
  await wartung.protokolliereRueckweg({ sicherung: require('path').basename(datei), quelle: 'host' });
  console.log(`Rückweg im Update-Protokoll vermerkt (${require('path').basename(datei)}).`);
  return 0;
}

async function befehlProtokoll(opts) {
  const eintraege = await wartung.leseProtokoll(20);
  if (opts.json) {
    console.log(JSON.stringify(eintraege, null, 2));
    return 0;
  }
  if (!eintraege.length) {
    console.log(`Noch kein Update-Lauf protokolliert (${wartung.protokollDatei()}).`);
    return 0;
  }
  for (let i = 0; i < eintraege.length; i += 1) {
    const e = eintraege[i];
    // Der Anker „begonnen“ erscheint nur, wenn der Lauf nie zu Ende kam (kein Schlusseintrag mit derselben Sicherung folgt)
    const neuer = eintraege[i - 1];
    if (e.ereignis === 'begonnen' && neuer && !neuer.ereignis && neuer.sicherung === e.sicherung) continue;
    const was = e.ereignis === 'begonnen' ? 'Update begonnen (Ausgangsstand gesichert, noch nicht abgeschlossen)' : e.schritt === 'zurueck' ? 'Sicherung zurückgespielt' : e.ok ? (e.migrationen.length ? wartung.anzahl(e.migrationen.length, 'Migration', 'Migrationen') : 'nichts zu tun') : `abgebrochen bei ${SCHRITTE[e.schritt] || e.schritt}: ${e.fehler}`;
    const zeit = new Date(e.at).toLocaleString('de-DE', { timeZone: process.env.BELEGBAUM_TIMEZONE || 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'medium' });
    const folge = e.ok || e.ereignis === 'begonnen' ? '' : e.veraendert ? '  (Datenbank verändert)' : '  (nichts verändert)';
    console.log(`${zeit}  ${e.ok ? '✓' : e.ereignis === 'begonnen' ? '·' : '✗'}  Version ${e.version}  ${was}${folge}${e.sicherung ? `  · Sicherung ${e.sicherung}` : ''}${e.commit ? `  · Stand ${e.commit}` : ''}`);
  }
  return 0;
}

// Ausbau „Siegel“ (eigenständig; zum Entfernen: diese Funktion und den Eintrag in `befehle` löschen)
async function befehlSiegel(opts) {
  if (opts.vergleiche) return siegelVergleichen(opts);
  const firmen = await wartung.firmenStand({ tief: false });
  const siegel = {
    erstellt: new Date().toISOString(),
    version: require('../package.json').version,
    datenbank: ziel(),
    firmen: firmen.map((f) => ({ id: f.id, name: f.name, ok: f.ok, kette: f.kette, archiv: f.archiv })),
  };
  if (opts.json) {
    console.log(JSON.stringify(siegel, null, 2));
  } else {
    console.log(`Belegbaum-Siegel · ${siegel.erstellt} · Version ${siegel.version} · Datenbank ${siegel.datenbank}\n`);
    for (const f of siegel.firmen) {
      console.log(`  ${f.ok ? '✓' : '✗'} Firma ${f.id} ${f.name}`);
      console.log(`      Kette   Glied ${f.kette.anzahl}  ${f.kette.hash || '–'}`);
      console.log(`      Archiv  Version ${f.archiv.anzahl}  ${f.archiv.hash || '–'}`);
    }
    console.log('\nAußerhalb der Datenbank aufbewahren (z. B. mit der externen Sicherung). Später zeigt der Vergleich mit');
    console.log('dem Glied gleicher Nummer, ob ältere Einträge unverändert sind (Verfahrensdokumentation, Abschnitt 7).');
  }
  return firmen.every((f) => f.ok) ? 0 : 1;
}

async function siegelVergleichen(opts) {
  let alt;
  try {
    alt = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  } catch (e) {
    console.error(`Siegel nicht lesbar (JSON von „siegel --json“ auf der Standardeingabe erwartet): ${e.message}`);
    return 64;
  }
  const vorher = (Array.isArray(alt && alt.firmen) ? alt.firmen : []).filter(
    (f) => f && Number.isInteger(f.id) && f.kette && f.archiv && Number.isInteger(f.kette.anzahl) && Number.isInteger(f.archiv.anzahl)
  );
  if (!vorher.length) {
    console.error('Das Siegel enthält keine Firmen.');
    return 64;
  }
  const abweichungen = await wartung.vergleiche(vorher);
  const heute = await wartung.firmenStand({ tief: false });
  const kaputt = heute.filter((f) => vorher.some((v) => v.id === f.id) && !f.ok);
  const ok = !abweichungen.length && !kaputt.length;
  if (opts.json) {
    console.log(JSON.stringify({ ok, siegel_vom: alt.erstellt || null, abweichungen, kaputt: kaputt.map((f) => ({ id: f.id, grund: f.grund })) }, null, 2));
    return ok ? 0 : 1;
  }
  console.log(`Siegel vom ${alt.erstellt || '(ohne Datum)'} gegen den Stand von heute\n`);
  for (const f of vorher) {
    const a = abweichungen.filter((x) => x.firma === f.id);
    const k = kaputt.find((x) => x.id === f.id);
    const text = `Firma ${f.id} ${f.name || ''}: Glied ${f.kette.anzahl}, Archivversion ${f.archiv.anzahl}`;
    if (!a.length && !k) zeile('✓', 'unverändert', text);
    for (const x of a) zeile('✗', 'verändert', `${text} – ${x.grund}`);
    if (k) zeile('✗', 'Kette', `${text} – ${k.grund}`);
  }
  console.log(`\nErgebnis: ${ok ? 'alle Einträge bis zum Siegel sind unverändert.' : 'Abweichung gefunden – Ursache klären, nichts reparieren (Verfahrensdokumentation, Abschnitt 12).'}`);
  return ok ? 0 : 1;
}

function leseArgumente(argv) {
  const erlaubt = new Set(['schnell', 'json', 'immer-sichern', 'trotz-verbindungen', 'trotz-werkzeug', 'vergleiche', 'ja', 'verluste-ok']);
  const mitWert = new Set(['kette-bekannt']);
  /** @type {Record<string, boolean | string>} */
  const opts = {};
  let befehl = '';
  let datei = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [name, inline] = a.slice(2).split(/=(.*)/s);
      if (mitWert.has(name)) {
        const wert = inline !== undefined ? inline : argv[i + 1];
        if (!wert || (inline === undefined && wert.startsWith('--'))) return { fehler: `Die Option --${name} braucht einen Wert: --${name} "<Begründung>"` };
        if (inline === undefined) i += 1;
        opts[name] = wert;
        continue;
      }
      if (!erlaubt.has(name) || inline !== undefined) return { fehler: `Unbekannte Option: ${a}` };
      opts[name] = true;
    } else if (!befehl) befehl = a;
    else if ((befehl === 'zurueck' || befehl === 'rueckweg-vermerken') && !datei) datei = a;
    else return { fehler: `Unerwartetes Argument: ${a}` };
  }
  return { befehl, opts, datei };
}

let befehlName = '';

// Auch Fehler außerhalb der Promise-Kette (z. B. abgebrochene Datenbankverbindung) enden mit einem ehrlichen Exit-Code
for (const ereignis of ['uncaughtException', 'unhandledRejection']) {
  process.on(ereignis, (e) => {
    console.error(`Fehler: ${(e && /** @type {Error} */ (e).message) || e}`);
    if (befehlName === 'update') console.error('Der Zustand der Datenbank ist unklar: als „verändert“ behandeln (npm run db:pruefen zeigt den Stand).');
    process.exit(befehlName === 'update' ? 2 : 1);
  });
}

async function main() {
  const a = leseArgumente(process.argv.slice(2));
  befehlName = a.befehl || '';
  if (a.fehler) {
    console.error(`${a.fehler}\n\n${HILFE}`);
    return 64;
  }
  const befehle = { pruefen: befehlPruefen, update: befehlUpdate, protokoll: befehlProtokoll, siegel: befehlSiegel };
  befehle.zurueck = (o) => befehlZurueck(o, a.datei);
  befehle['rueckweg-vermerken'] = (o) => befehlRueckwegVermerken(o, a.datei);
  const fn = befehle[a.befehl];
  if (!fn) {
    console.log(HILFE);
    return a.befehl && !['hilfe', 'help'].includes(a.befehl) ? 64 : 0;
  }
  return fn(a.opts);
}

main()
  .then(async (code) => {
    await db.pool.end().catch(() => {});
    process.exit(code);
  })
  .catch(async (e) => {
    const verbindung = wartung.verbindungsFehler(e);
    // Für Überwachung: unter --json bleibt auch der Fehler maschinenlesbar
    if (process.argv.includes('--json') && befehlName === 'pruefen') {
      console.log(JSON.stringify({ ok: false, art: verbindung ? 'unerreichbar' : 'fehler', fehler: verbindung || e.message }));
    }
    console.error(`Fehler: ${verbindung || e.message}`);
    if (verbindung) console.error(`Weiter: ${/Zeitzone/.test(verbindung) ? 'BELEGBAUM_TIMEZONE korrigieren (z. B. Europe/Berlin), dann erneut.' : WEITER.unerreichbar}`);
    await db.pool.end().catch(() => {});
    // Ein unerwarteter Abbruch während eines Updates gilt als „verändert“ – lieber angehalten als falsch gestartet
    process.exit(befehlName === 'update' ? 2 : 1);
  });
