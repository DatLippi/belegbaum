'use strict';

/**
 * Update-Prozedur und Instandhaltungsprüfung für Datenbank und GoBD-Nachweiskette.
 *
 * Aufrufer: `scripts/wartung.js` (CLI, `npm run db:pruefen` / `npm run db:update`) und darüber
 * `deploy/belegbaum-host update|pruefen` (im Container mit dem neuen Image, bevor die Anwendung startet).
 *
 * `pruefen()` liest nur: Verbindung, Schema-Stand, WORM-Trigger, Kette und Belegarchiv jeder Firma.
 *
 * `update()` läuft in festen Schritten und bricht beim ersten Fehler ab:
 *   1. Vorprüfung (rein lesend) – scheitert sie, wird nichts gesichert, migriert oder protokolliert.
 *   2. Sicherung (`backup.createBackup({ kind: 'update' })`) – nur, wenn Migrationen ausstehen.
 *   3. Migrationen (`db.migrate()`, jede in eigener Transaktion).
 *   4. Nachprüfung – jede Firma tief geprüft, und die vor dem Update vorhandenen Glieder sind unverändert
 *      (das Glied Nr. n_vorher trägt noch den Hash von vorher; die Hash-Verkettung bindet alle früheren daran).
 *   5. Je Firma ein Kettenglied `system.update` (nur bei angewendeten Migrationen) und eine Zeile im
 *      Update-Protokoll `<Backup-Ordner>/update-log.jsonl` (jeder Lauf, auch gescheiterte).
 *
 * Die Prozedur repariert nie: eine schon vorher gebrochene Kette wird gemeldet, nicht verändert
 * (AGENTS.md, Regel 4 und 6).
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const db = require('./db');
const archive = require('./archive');
const backup = require('./backup');
const { loadMigrations } = require('./migrations');
const pkg = require('../package.json');

const WORM_TRIGGER = [
  { tabelle: 'audit_chain', trigger: 'belegbaum_worm_audit_chain' },
  { tabelle: 'archive_documents', trigger: 'belegbaum_worm_archive_documents' },
];

/**
 * Marke in `schema_migrations`, solange ein Update Migrationen begonnen, aber die Nachprüfung noch nicht bestanden
 * hat. Sie steht in der Datenbank selbst: Eine Sicherung von vor dem Update enthält sie nicht, ein Rückweg entfernt sie
 * also von allein. Solange sie steht, startet der Server nicht und jeder Abbruch gilt als „verändert“ (Exit 2).
 */
const MARKE = '~update-unvollstaendig';

/** Schlüssel der Session-Sperre: höchstens ein Update gleichzeitig je Datenbank. */
const SPERR_SCHLUESSEL = 0x62656c65; // „bele“

/** „1 Firma“, „3 Firmen“. */
function anzahl(n, eins, mehr) {
  return `${n} ${n === 1 ? eins : mehr}`;
}

/** Lange Migrationslisten kürzen: „0001_baseline … 0042_user_look“. */
function liste(ids) {
  return ids.length > 4 ? `${ids[0]} … ${ids[ids.length - 1]}` : ids.join(', ');
}

/** Bekannte Migrationen dieses Codes gegen die in der Datenbank angewendeten. */
async function schemaStand() {
  const bekannt = loadMigrations('').map((m) => m.id);
  const t = await db.get("SELECT to_regclass('schema_migrations') IS NOT NULL AS da");
  // applied_at steht in der Sitzungszeit der Datenbank (meist UTC); für die Meldung in Geschäftszeit umrechnen
  const zeilen = t && t.da
    ? await db.all(
        `SELECT id, to_char((applied_at AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE ?, 'DD.MM.YYYY HH24:MI') AS zeit
           FROM schema_migrations ORDER BY id`,
        process.env.BELEGBAUM_TIMEZONE || 'Europe/Berlin'
      )
    : [];
  const marke = zeilen.find((r) => r.id === MARKE);
  const angewendet = zeilen.filter((r) => r.id !== MARKE).map((r) => r.id);
  const set = new Set(angewendet);
  return {
    neu: !(t && t.da),
    unvollstaendig: marke ? String(marke.zeit) : null,
    angewendet,
    ausstehend: bekannt.filter((id) => !set.has(id)),
    unbekannt: angewendet.filter((id) => !bekannt.includes(id)),
  };
}

/** Beide WORM-Trigger müssen existieren und aktiv sein (tgenabled 'O' oder 'A'). */
async function wormStand() {
  const zeilen = await db.all(
    `SELECT c.relname AS tabelle, t.tgname AS trigger, t.tgenabled::text AS an
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.oid IN (to_regclass('audit_chain'), to_regclass('archive_documents'))`
  );
  return WORM_TRIGGER.map((w) => {
    const z = zeilen.find((r) => r.tabelle === w.tabelle && r.trigger === w.trigger);
    const aktiv = !!z && (z.an === 'O' || z.an === 'A');
    return { ...w, ok: aktiv, zustand: !z ? 'fehlt' : aktiv ? 'aktiv' : 'abgeschaltet' };
  });
}

/**
 * Andere Sitzungen auf dieser Datenbank (z. B. ein noch laufender Server). Eigene Verbindungen tragen
 * denselben `application_name` (die CLI setzt `PGAPPNAME`) und zählen nicht.
 */
async function fremdeVerbindungen() {
  const r = await db.get(
    `SELECT COUNT(*) AS n, string_agg(DISTINCT coalesce(nullif(application_name, ''), 'ohne Namen'), ', ') AS namen
       FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
        AND application_name IS DISTINCT FROM current_setting('application_name')`
  );
  return { anzahl: r ? r.n : 0, namen: (r && r.namen) || '' };
}

/** Läuft der Prozess in einem Docker-Container (Compose-Installation)? Dann nennen die Hinweise die Compose-Befehle. */
function imContainer() {
  return process.env.BELEGBAUM_CONTAINER === '1' || fs.existsSync('/.dockerenv');
}

/** Compose-Formen der Wege nach einem unvollständigen Update (Dienstname `belegbaum`, siehe docker-compose.yml). */
function composeWege(sicherung) {
  return {
    // Der Dienst startet mit `restart: unless-stopped` nach jedem Abbruch neu: erst anhalten, dann fortsetzen, dann wieder starten
    fortsetzen: 'docker compose stop belegbaum && docker compose run --rm belegbaum npm run db:update && docker compose up -d belegbaum',
    zurueck: `docker compose stop belegbaum && docker compose run --rm belegbaum node scripts/wartung.js zurueck ${sicherung || '<Sicherung>'} --ja`,
  };
}

/** „pg_dump (PostgreSQL) 18.3 / pg_restore (PostgreSQL) 18.3“ für Meldungen. */
function versionen(w) {
  return [w.pg_dump_version, w.pg_restore_version].filter(Boolean).join(' / ') || 'pg_dump/pg_restore';
}

/** Meldung zu offenen fremden Verbindungen; der Belegbaum-Server nennt sich `belegbaum-server` (siehe src/server.js). */
function verbindungsMeldung(v) {
  const namen = v.namen ? v.namen.split(', ') : [];
  const server = namen.includes('belegbaum-server');
  const rest = namen.filter((n) => n !== 'belegbaum-server');
  const wer = [server ? 'der Belegbaum-Server läuft noch' : null, rest.length ? `andere: ${rest.join(', ')}` : null].filter(Boolean).join('; ');
  return `${anzahl(v.anzahl, 'andere Verbindung', 'andere Verbindungen')} zur Datenbank offen (${wer})`;
}

/** Stand je Firma: Prüfergebnis plus Zahl und letzter Hash von Kette und Archiv. */
async function firmenStand({ tief = true } = {}) {
  const firmen = await db.all('SELECT id, name FROM companies ORDER BY id');
  const ergebnis = [];
  for (const f of firmen) {
    const v = await archive.verify(f.id, { deep: tief });
    const kette = await db.get('SELECT COUNT(*) AS n, MAX(seq) AS seq FROM audit_chain WHERE company_id=?', f.id);
    const letzteKette = kette && kette.n ? await db.get('SELECT hash FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', f.id) : null;
    const belege = await db.get('SELECT COUNT(*) AS n FROM archive_documents WHERE company_id=?', f.id);
    const letzterBeleg = belege && belege.n ? await db.get('SELECT hash FROM archive_documents WHERE company_id=? ORDER BY id DESC LIMIT 1', f.id) : null;
    ergebnis.push({
      id: f.id,
      name: f.name,
      ok: v.ok,
      grund: v.ok ? '' : grundMitStelle(v),
      kette: { anzahl: kette ? kette.n : 0, hash: letzteKette ? letzteKette.hash : '' },
      archiv: { anzahl: belege ? belege.n : 0, hash: letzterBeleg ? letzterBeleg.hash : '' },
    });
  }
  return ergebnis;
}

/**
 * Vergleicht den Stand nach dem Update mit dem vorher: Jede Firma von vorher existiert noch, das Glied Nr.
 * `anzahl_vorher` trägt noch den Hash von vorher (Kette nach `seq`, Archiv nach `id`). Zusammen mit
 * `verify` (jedes Glied verweist auf den Hash seines Vorgängers) sind damit alle älteren Glieder unverändert.
 */
async function vergleiche(vorher) {
  const abweichungen = [];
  for (const f of vorher) {
    const da = await db.get('SELECT id FROM companies WHERE id=?', f.id);
    if (!da) {
      abweichungen.push({ firma: f.id, name: f.name, grund: 'Firma fehlt nach dem Update' });
      continue;
    }
    if (f.kette.anzahl) {
      const n = await db.get('SELECT COUNT(*) AS n FROM audit_chain WHERE company_id=?', f.id);
      if (n && Number(n.n) < f.kette.anzahl) {
        abweichungen.push({ firma: f.id, name: f.name, grund: `Die Kette ist kürzer als im Siegel (${n.n} statt ${f.kette.anzahl} Gliedern)` });
        continue;
      }
      const g = await db.get('SELECT hash FROM audit_chain WHERE company_id=? ORDER BY seq OFFSET ? LIMIT 1', f.id, f.kette.anzahl - 1);
      if (!g || g.hash !== f.kette.hash) abweichungen.push({ firma: f.id, name: f.name, grund: `Die Kette bis Glied Nr. ${f.kette.anzahl} ist nicht mehr dieselbe: mindestens ein Kettenglied bis dahin hat sich verändert (neu geschrieben)` });
    }
    if (f.archiv.anzahl) {
      const g = await db.get('SELECT hash FROM archive_documents WHERE company_id=? ORDER BY id OFFSET ? LIMIT 1', f.id, f.archiv.anzahl - 1);
      if (!g || g.hash !== f.archiv.hash) abweichungen.push({ firma: f.id, name: f.name, grund: `Das Archiv bis Version Nr. ${f.archiv.anzahl} ist nicht mehr dasselbe: mindestens eine Archivversion bis dahin hat sich verändert (neu geschrieben)` });
    }
  }
  return abweichungen;
}

/** Befund von archive.verify als Satz, mit der Stelle des Bruchs (Glied-Nummer bzw. Beleg und Version). */
function grundMitStelle(v) {
  if (!v.chain.ok && v.chain.reason) return `${v.chain.reason}${v.chain.broken_at != null ? ` (Glied Nr. ${v.chain.broken_at})` : ''}`;
  if (!v.archive.ok && v.archive.reason) {
    const b = v.archive.broken_at;
    return `${v.archive.reason}${b && typeof b === 'object' ? ` (${b.entity} ${b.entity_id}, Version ${b.version})` : ''}`;
  }
  return 'Kette unvollständig (Protokolleinträge ohne Kettenglied)';
}

/** Kerntabellen, deren Zeilen ein Update nie verlieren darf (Benutzer, Firmen und ihre Belege), mit Bezeichnung. */
const BESTAND_TABELLEN = [
  ['users', 'Benutzer', 'Benutzer'],
  ['companies', 'Firma', 'Firmen'],
  ['company_users', 'Mitgliedschaft', 'Mitgliedschaften'],
  ['clients', 'Kunde', 'Kunden'],
  ['invoices', 'Rechnung', 'Rechnungen'],
  ['quotes', 'Angebot', 'Angebote'],
  ['payments', 'Zahlung', 'Zahlungen'],
  ['expenses', 'Ausgabe', 'Ausgaben'],
];

/**
 * Zeilenzahl der Kerntabellen und die IDs der Benutzer und Firmen. Ein Update migriert die Datenbank an Ort und Stelle;
 * dieser Stand belegt danach, dass kein Benutzer, keine Firma und kein Beleg verloren gegangen ist.
 * @returns {Promise<{ zahlen: Record<string, number>, benutzer: number[], firmen: number[] }>}
 */
async function bestandStand() {
  /** @type {Record<string, number>} */
  const zahlen = {};
  for (const [tabelle] of BESTAND_TABELLEN) {
    const da = await db.get('SELECT to_regclass(?) AS t', tabelle);
    if (!da || !da.t) continue;
    const n = await db.get(`SELECT COUNT(*) AS n FROM ${tabelle}`);
    zahlen[tabelle] = Number(n ? n.n : 0);
  }
  const ids = async (tabelle) => (tabelle in zahlen ? (await db.all(`SELECT id FROM ${tabelle} ORDER BY id`)).map((r) => Number(r.id)) : []);
  return { zahlen, benutzer: await ids('users'), firmen: await ids('companies') };
}

/** Was nach dem Update fehlt: gesunkene Zeilenzahlen und verschwundene Benutzer-/Firmen-IDs (leer = alles erhalten). */
function bestandAbweichungen(vorher, nachher, erlaubt = []) {
  const abw = [];
  for (const [tabelle, , mehr] of BESTAND_TABELLEN) {
    if (!(tabelle in vorher.zahlen) || erlaubt.includes(tabelle)) continue;
    const a = vorher.zahlen[tabelle];
    const b = nachher.zahlen[tabelle] ?? 0;
    if (b < a) abw.push(`${mehr}: ${a} → ${b} (${a - b} weniger nach dem Update)`);
  }
  const fehlt = (vor, nach) => (vor || []).filter((id) => !nach.includes(id));
  const b = erlaubt.includes('users') ? [] : fehlt(vorher.benutzer, nachher.benutzer);
  if (b.length) abw.push(`Benutzer mit ID ${b.slice(0, 5).join(', ')}${b.length > 5 ? ' …' : ''} gibt es nach dem Update nicht mehr`);
  const f = erlaubt.includes('companies') ? [] : fehlt(vorher.firmen, nachher.firmen);
  if (f.length) abw.push(`Firma mit ID ${f.slice(0, 5).join(', ')}${f.length > 5 ? ' …' : ''} gibt es nach dem Update nicht mehr`);
  return abw;
}

/**
 * Fingerabdruck von Kette und Belegarchiv je Firma über den ganzen Inhalt der Zeilen (nicht nur die Hash-Spalte):
 * Anzahl und md5 über die md5 aller Zeilen. Bei einer bestätigten Kettenstörung ersetzt er die Prüfung durch
 * `archive.verify`, die nur den ersten Befund meldet: jede weitere Änderung an Kette oder Archiv fällt hier auf.
 */
/**
 * Spalten, über die der Fingerabdruck gebildet wird: der Inhalt der Zeile ohne das PDF (dafür `pdf_hash`) und ohne
 * später angefügte Spalten. Eine Migration, die eine Spalte an eine WORM-Tabelle hängt, ändert ihn so nicht; das Lesen
 * der PDFs entfällt.
 */
const FINGER_SPALTEN = {
  audit_chain: ['id', 'company_id', 'seq', 'event_type', 'entity', 'entity_id', 'user_id', 'message', 'payload', 'payload_hash', 'prev_hash', 'hash', 'occurred_at'],
  archive_documents: ['id', 'company_id', 'entity', 'entity_id', 'version', 'number', 'document_date', 'status', 'content', 'content_hash', 'pdf_hash', 'prev_hash', 'hash', 'archived_by', 'occurred_at'],
};
/** SQL-Ausdruck, der eine Zeile (Alias `t`) als Text über die festen Spalten bildet. */
const fingerZeile = (tabelle) => `concat_ws('|', ${FINGER_SPALTEN[/** @type {'audit_chain' | 'archive_documents'} */ (tabelle)].map((c) => `COALESCE(t.${c}::text, '~')`).join(', ')})`;

async function kettenFingerabdruck() {
  const kette = await db.all('SELECT company_id, COUNT(*)::int AS n FROM audit_chain GROUP BY company_id');
  const archiv = await db.all('SELECT company_id, COUNT(*)::int AS n FROM archive_documents GROUP BY company_id');
  /** @type {Record<string, { kette: [number, string], archiv: [number, string] }>} */
  const stand = {};
  const zeile = async (tabelle, ordnung, id, n) => {
    const r = await db.get(
      `SELECT md5(COALESCE(string_agg(md5(${fingerZeile(tabelle)}), '' ORDER BY t.${ordnung}), '')) AS h FROM (SELECT * FROM ${tabelle} WHERE company_id=? ORDER BY ${ordnung} LIMIT ?) t`, id, n);
    return /** @type {[number, string]} */ ([n, r ? r.h : '']);
  };
  for (const k of kette) stand[k.company_id] = { kette: await zeile('audit_chain', 'seq', k.company_id, k.n), archiv: [0, ''] };
  for (const a of archiv) {
    stand[a.company_id] = stand[a.company_id] || { kette: [0, ''], archiv: [0, ''] };
    stand[a.company_id].archiv = await zeile('archive_documents', 'id', a.company_id, a.n);
  }
  return stand;
}

/**
 * Bei bestätigter Störung meldet `archive.verify` nur den ersten Befund: Was nach dem Stand von vor dem Update angehängt
 * wurde, wird deshalb einzeln geprüft (jeder Vorgänger-Hash muss der Hash des Vorgängers sein).
 */
async function angehaengteBefunde(vorher) {
  const abw = [];
  for (const [id, f] of Object.entries(vorher)) {
    for (const [art, tabelle, ordnung] of [['kette', 'audit_chain', 'seq'], ['archiv', 'archive_documents', 'id']]) {
      const n = f[art][0];
      const r = await db.all(
        `SELECT x.${ordnung} AS pos FROM (SELECT ${ordnung}, prev_hash, LAG(hash) OVER (ORDER BY ${ordnung}) AS vorg, ROW_NUMBER() OVER (ORDER BY ${ordnung}) AS rn FROM ${tabelle} WHERE company_id=?) x WHERE x.rn > ? AND x.prev_hash IS DISTINCT FROM x.vorg`,
        Number(id), n);
      if (r.length) abw.push(`Firma ${id}: ${art === 'kette' ? 'In der Kette' : 'Im Belegarchiv'} wurde nach dem Stand von vor dem Update ein Eintrag angehängt, dessen Vorgänger-Hash nicht stimmt`);
    }
  }
  return abw;
}

/** Vergleicht den Stand nach dem Update mit dem Fingerabdruck von vorher: Anhängen ist erlaubt, jede Änderung bis dahin nicht. */
async function fingerabdruckAbweichungen(vorher) {
  const abw = [];
  for (const [id, f] of Object.entries(vorher)) {
    for (const [art, tabelle, ordnung] of [['kette', 'audit_chain', 'seq'], ['archiv', 'archive_documents', 'id']]) {
      const [n, h] = f[art];
      if (!n) continue;
      const r = await db.get(
        `SELECT md5(COALESCE(string_agg(md5(${fingerZeile(tabelle)}), '' ORDER BY t.${ordnung}), '')) AS h, COUNT(*)::int AS n FROM (SELECT * FROM ${tabelle} WHERE company_id=? ORDER BY ${ordnung} LIMIT ?) t`, Number(id), n);
      if (!r || r.n < n || r.h !== h) abw.push(`Firma ${id}: ${art === 'kette' ? 'Die Kette bis zum Stand von vor dem Update ist nicht mehr dieselbe' : 'Das Belegarchiv bis zum Stand von vor dem Update ist nicht mehr dasselbe'} (mindestens ein Eintrag verändert oder entfernt)`);
    }
  }
  return abw;
}

/** Kurzfassung für die Ausgabe: „3 Benutzer, 1 Firma, 12 Kunden, 40 Rechnungen“. */
function bestandText(b) {
  return BESTAND_TABELLEN.filter(([t]) => t in b.zahlen && ['users', 'companies', 'clients', 'invoices'].includes(t))
    .map(([t, eins, mehr]) => anzahl(b.zahlen[t], eins, mehr)).join(', ');
}

/**
 * Programmstand dieses Laufs: `BELEGBAUM_BUILD` (z. B. im Docker-Image gesetzt) oder der Git-Commit des Programmordners;
 * sonst null. Das Protokoll hält ihn fest, damit nach einem Abbruch feststeht, auf welchen Stand es zurückgeht.
 */
function programmStand() {
  if (process.env.BELEGBAUM_BUILD) return process.env.BELEGBAUM_BUILD.slice(0, 40);
  try {
    const dir = path.join(__dirname, '..');
    if (!fs.existsSync(path.join(dir, '.git'))) return null;
    return require('child_process').execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: dir, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** Fehlerarten, nach denen nur der Rückweg hilft; sie bleiben bis zum Rückweg bestehen, auch nach späteren frühen Abbrüchen. */
const RUECKWEG_ARTEN = ['bestand', 'fingerabdruck', 'anker'];

/** Tabellen, deren Zeilen die angegebenen Migrationen ausdrücklich entfernen dürfen (`removes: ['clients']` in der Migration). */
function erklaerteEntfernungen(ids) {
  return loadMigrations('').filter((m) => ids.includes(m.id)).flatMap((m) => (Array.isArray(m.removes) ? m.removes : []));
}

/**
 * Einträge des noch offenen Update-Laufs (neueste zuerst bis zum letzten abgeschlossenen Lauf): der erste, der die
 * Datenbank verändert hat, trägt Sicherung, Siegel und Bestand von vor dem Update.
 */
async function offenerLauf() {
  const eintraege = await leseProtokoll(Number.MAX_SAFE_INTEGER); // bis zum Anker, gleich wie viele Läufe dazwischen liegen
  const offen = [];
  let erster = null;
  for (const e of eintraege) {
    if (e.ok) break; // ein abgeschlossener Lauf oder ein Rückweg beendet den offenen Lauf
    offen.push(e);
    // Der Anker „begonnen“ steht vor der Marke im Protokoll (Siegel, Bestand, Fingerabdruck, Sicherung des ersten Laufs).
    // Der jüngste Anker gehört zum offenen Update; ältere gehören zu Updates, die zurückgenommen wurden – gleich wie, und auch
    // wenn deren Ende (z. B. ein Rückweg außerhalb dieses Programms) nicht im Protokoll steht. Läufe dazwischen (frühe
    // Abbrüche, nicht erreichbare Datenbank, Fortsetzungen) ändern daran nichts.
    if (e.ereignis === 'begonnen') {
      erster = e;
      break;
    }
  }
  const migrationen = [...new Set([...offen].reverse().flatMap((e) => [...(e.migrationen || []), ...(e.ausstehend || [])]))];
  return { eintraege: offen, erster, migrationen };
}

/** Der Stand, auf den ein Rückweg zurückgeht: der letzte erfolgreiche Lauf mit anderem Programmstand, sonst der letzte erfolgreiche. */
async function vorherigerProgrammstand(aktuell) {
  // Nur echte Update-Läufe zählen; ein Rückweg-Eintrag trägt den Stand, der zurückgenommen wurde
  const ok = (await leseProtokoll(200)).filter((e) => e.ok && e.commit && e.schritt !== 'zurueck');
  const anders = ok.find((e) => e.commit !== aktuell);
  const e = anders || ok[0];
  return e ? { commit: e.commit, version: e.version, at: e.at } : null;
}

/**
 * Lesende Instandhaltungsprüfung. `ok` ist nur wahr, wenn nichts aussteht, nichts unbekannt ist, beide
 * WORM-Trigger aktiv sind und Kette und Archiv jeder Firma die (tiefe) Prüfung bestehen.
 */
async function pruefen({ tief = true } = {}) {
  const schema = await schemaStand();
  const worm = schema.neu ? [] : await wormStand();
  const firmen = schema.neu ? [] : await firmenStand({ tief });
  const befunde = [];
  if (schema.neu) befunde.push('Die Datenbank ist leer: noch kein Schema angelegt (npm run db:update legt es an).');
  if (schema.unvollstaendig) befunde.push(`Das Update vom ${schema.unvollstaendig} ist nicht abgeschlossen (Migrationen begonnen, Nachprüfung nicht bestanden).`);
  if (schema.unbekannt.length) befunde.push(`Die Datenbank kennt Migrationen, die dieser Programmstand nicht kennt: ${schema.unbekannt.join(', ')}. Das Programm ist älter als die Datenbank.`);
  if (!schema.neu && schema.ausstehend.length) befunde.push(`${anzahl(schema.ausstehend.length, 'Migration steht', 'Migrationen stehen')} aus: ${liste(schema.ausstehend)}.`);
  for (const w of worm) if (!w.ok) befunde.push(`Schreibschutz (WORM) für ${w.tabelle}: Trigger ${w.trigger} ${w.zustand}.`);
  for (const f of firmen) if (!f.ok) befunde.push(`Firma ${f.id} (${f.name}): ${f.grund}.`);
  // Hat der letzte Lauf des offenen Updates festgestellt, dass nur der Rückweg hilft, sagt die Prüfung das auch
  const offenerArt = schema.unvollstaendig ? ((await offenerLauf()).eintraege.find((e) => RUECKWEG_ARTEN.includes(e.art)) || {}).art || null : null;
  return { ok: befunde.length === 0, version: pkg.version, tief, schema, worm, firmen, befunde, offenerArt };
}

function protokollDatei() {
  return path.join(backup.backupDir(), 'update-log.jsonl');
}

/** Vermerk im Protokoll: ein Rückweg (Sicherung zurückgespielt) beendet ein offenes Update; spätere Läufe fangen neu an. */
async function protokolliereRueckweg({ sicherung, quelle = 'zurueck' }) {
  await protokolliere({
    at: new Date().toISOString(), dauer_ms: 0, quelle, version: pkg.version, ok: true, schritt: 'zurueck',
    migrationen: [], ausstehend: [], sicherung, firmen: 0, veraendert: true, fehler: null, commit: programmStand(),
  });
}

async function protokolliere(eintrag) {
  const datei = protokollDatei();
  await fsp.mkdir(path.dirname(datei), { recursive: true });
  await fsp.appendFile(datei, JSON.stringify(eintrag) + '\n', { mode: 0o600 });
}

/** Letzte Einträge des Update-Protokolls, neueste zuerst. */
async function leseProtokoll(limit = 20) {
  let text;
  try {
    text = await fsp.readFile(protokollDatei(), 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return [];
    throw e;
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((z) => {
      try {
        return JSON.parse(z);
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean)
    .reverse()
    .slice(0, limit);
}

/** Verständlicher Text für typische Verbindungsfehler, sonst null. */
function verbindungsFehler(e) {
  if (/time zone .* not recognized/i.test(String(e && e.message))) return 'Die Zeitzone ist unbekannt (BELEGBAUM_TIMEZONE, z. B. Europe/Berlin).';
  const code = e && /** @type {any} */ (e).code;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ETIMEDOUT') return 'Die Datenbank ist nicht erreichbar.';
  if (code === '28P01' || code === '28000') return 'Die Anmeldung an der Datenbank wurde abgelehnt (Benutzer oder Passwort).';
  if (code === '3D000') return 'Die Datenbank gibt es nicht (PGDATABASE).';
  if (/timeout exceeded when trying to connect/i.test(String(e && e.message))) return 'Die Datenbank antwortet nicht (Zeitüberschreitung).';
  return null;
}

/** Fehler der Prozedur: `schritt` sagt, wo sie stand, `veraendert`, ob schon geschrieben wurde. */
class UpdateFehler extends Error {
  /**
   * @param {string} message
   * @param {{ schritt: string, veraendert: boolean, details?: string[], art?: string }} info
   */
  constructor(message, { schritt, veraendert, details = [], art = schritt }) {
    super(message);
    this.schritt = schritt;
    this.veraendert = veraendert;
    this.details = details;
    /** Fehlerart für den Hinweis „Weiter:“ (verbindungen, unbekannt, worm, kette, sperre, unerreichbar, sicherung, migration, nachpruefung …) */
    this.art = art;
  }
}

/**
 * Führt das Update aus. `melde(schritt, text)` erhält den Fortschritt (für die CLI).
 *
 * @param {{ melde?: (schritt: string, text: string) => void, trotzVerbindungen?: boolean, trotzWerkzeug?: boolean, immerSichern?: boolean,
 *           tief?: boolean, quelle?: 'befehl' | 'serverstart', ketteBekannt?: string }} [opts]
 * @returns {Promise<{ ok: boolean, version: string, migrationen: string[], ausstehend: string[], sicherung: string|null,
 *           firmen: number, schritt: string, veraendert: boolean, fortsetzung?: boolean, unerreichbar?: boolean,
 *           art?: string, fehler?: string, details?: string[], commit?: string|null, vorherigerStand?: { commit: string, version: string, at: string }|null,
 *           siegel?: any[], bestand?: any }>}
 */
async function update({ melde = () => {}, trotzVerbindungen = false, trotzWerkzeug = false, immerSichern = false, tief = true, quelle = 'befehl', ketteBekannt = '' } = {}) {
  const start = new Date();
  /** @type {any} */
  const lauf = { ok: false, version: pkg.version, migrationen: [], ausstehend: [], sicherung: null, firmen: 0, schritt: 'vorpruefung', veraendert: false, commit: programmStand(), vorherigerStand: null };
  /** @type {import('pg').PoolClient | null} */
  let sperre = null;
  let sperreVerloren = false;
  const beiSperrFehler = () => { sperreVerloren = true; };
  let gesperrt = false;
  try {
    sperre = await db.pool.connect();
    // Bricht die Verbindung ab, meldet der nächste Aufruf den Fehler; ohne Listener stürzte der Prozess ab.
    // Eine verlorene Sitzung hebt die Sperre auf: das wird vor den Migrationen geprüft.
    sperre.on('error', beiSperrFehler);
    // Der Stand der Marke steht vor jeder weiteren Prüfung fest: auch ein früher Abbruch (Sperre, fremde Verbindung) weiß
    // dann, ob ein abgebrochenes Update die Datenbank schon verändert hat, und trägt das ins Protokoll
    const schema = await schemaStand();
    lauf.ausstehend = schema.ausstehend;
    // Ein abgebrochenes Update hat die Datenbank schon verändert: jeder Abbruch dieses Laufs ist dann „verändert“
    const fortsetzung = !!schema.unvollstaendig;
    lauf.veraendert = fortsetzung;
    lauf.fortsetzung = fortsetzung;
    // Der offene Lauf (Anker im Protokoll) steht ebenfalls vorab fest: die Sicherung des ersten Laufs ist der Rückweg und
    // steht in jeder Meldung, auch bei einem frühen Abbruch
    /** @type {any} */
    let offen = null;
    if (fortsetzung) {
      offen = await offenerLauf();
      if (offen.erster && offen.erster.sicherung) lauf.sicherung = offen.erster.sicherung;
    }
    const r = await sperre.query('SELECT pg_try_advisory_lock($1) AS ok', [SPERR_SCHLUESSEL]);
    gesperrt = !!(r.rows[0] && r.rows[0].ok);
    if (!gesperrt) throw new UpdateFehler('Ein anderes Update läuft gerade auf dieser Datenbank.', { schritt: 'vorpruefung', veraendert: fortsetzung, art: 'sperre' });

    // 1. Vorprüfung – rein lesend
    const verbindungen = await fremdeVerbindungen();
    if (verbindungen.anzahl && !trotzVerbindungen) {
      throw new UpdateFehler(
        `${verbindungsMeldung(verbindungen)}. Erst den Server anhalten.`,
        { schritt: 'vorpruefung', veraendert: fortsetzung, art: 'verbindungen' }
      );
    }
    if (fortsetzung) melde('vorpruefung', `Setzt das nicht abgeschlossene Update vom ${schema.unvollstaendig} fort.`);
    if (schema.unbekannt.length) {
      throw new UpdateFehler(
        `Die Datenbank ist neuer als dieses Programm (unbekannte Migrationen: ${schema.unbekannt.join(', ')}). Den neueren Programmstand verwenden.`,
        { schritt: 'vorpruefung', veraendert: fortsetzung, art: 'unbekannt' }
      );
    }
    /** @type {any[]} */
    let vorher = [];
    /** @type {any} */
    let bestandVorher = null;
    /** @type {any} */
    let ketteStand = null;
    if (schema.neu) {
      melde('vorpruefung', 'Neue, leere Datenbank: das Schema wird angelegt.');
    } else {
      const worm = await wormStand();
      const fehlt = worm.filter((w) => !w.ok);
      if (fehlt.length) {
        throw new UpdateFehler('Der Schreibschutz (WORM) der Nachweiskette ist nicht vollständig aktiv.', {
          schritt: 'vorpruefung',
          veraendert: fortsetzung,
          art: 'worm',
          details: fehlt.map((w) => `${w.tabelle}: Trigger ${w.trigger} ${w.zustand}`),
        });
      }
      bestandVorher = await bestandStand();
      if (fortsetzung) {
        // Die Fortsetzung baut auf dem Ausgangsstand auf, den der erste Lauf vor der Marke ins Protokoll geschrieben hat
        // („begonnen“: Siegel, Bestand, Fingerabdruck, Sicherung). Fehlt er, ist die Fortsetzung nicht prüfbar: nur der Rückweg.
        const erster = offen && offen.erster;
        if (!erster || !Array.isArray(erster.siegel) || !erster.bestand || !erster.fingerabdruck) {
          throw new UpdateFehler('Der Ausgangsstand des abgebrochenen Updates fehlt im Update-Protokoll. Eine Fortsetzung wäre nicht prüfbar; es bleibt der Rückweg.', {
            schritt: 'vorpruefung', veraendert: true, art: 'anker', details: [`Protokoll: ${protokollDatei()}`],
          });
        }
        const frueh = bestandAbweichungen(erster.bestand, bestandVorher, erklaerteEntfernungen([...schema.ausstehend, ...offen.migrationen]));
        if (frueh.length) {
          throw new UpdateFehler('Seit dem abgebrochenen Update fehlt Bestand. Das Update wird nicht fortgesetzt.', {
            schritt: 'vorpruefung', veraendert: true, art: 'bestand', details: frueh,
          });
        }
        const abw = await vergleiche(erster.siegel);
        if (abw.length) {
          // Fehlen nur Firmen, ist das ein Bestandsverlust, keine Veränderung der Kette; beides: nur der Rückweg
          const nurFirmen = abw.every((a) => a.grund === 'Firma fehlt nach dem Update');
          throw new UpdateFehler(nurFirmen
            ? 'Seit dem abgebrochenen Update fehlt Bestand (Firmen). Das Update wird nicht fortgesetzt.'
            : 'Die Nachweiskette hat sich seit dem abgebrochenen Update verändert. Das Update wird nicht fortgesetzt.', {
            schritt: 'vorpruefung',
            veraendert: true,
            art: nurFirmen ? 'bestand' : 'fingerabdruck',
            details: abw.map((x) => `Firma ${x.firma} (${x.name}): ${x.grund}`),
          });
        }
        const fa = await fingerabdruckAbweichungen(erster.fingerabdruck);
        if (fa.length) {
          throw new UpdateFehler('Kette oder Belegarchiv haben sich seit dem abgebrochenen Update verändert. Das Update wird nicht fortgesetzt.', {
            schritt: 'vorpruefung', veraendert: true, art: 'fingerabdruck', details: fa,
          });
        }
        melde('vorpruefung', 'Ausgangsstand von vor dem abgebrochenen Update stimmt noch: Kette, Archiv und Bestand sind seitdem nicht verändert worden.');
        ketteStand = erster.fingerabdruck;
        bestandVorher = erster.bestand;
      }
      vorher = await firmenStand({ tief });
      const kaputt = vorher.filter((f) => !f.ok);
      if (kaputt.length) {
        const begruendung = String(ketteBekannt || '').trim();
        const details = kaputt.map((f) => `Firma ${f.id} (${f.name}): ${f.grund}`);
        if (fortsetzung) {
          // Eine Störung, die beim Beginn nicht schon bekannt und bestätigt war, hat das Update selbst verursacht: nur der Rückweg
          const bekannt = (offen && offen.erster && offen.erster.kette_befunde) || [];
          // Befunde der Tiefenprüfung (PDF) kann ein Anker ohne Tiefenprüfung (--schnell) nicht kennen: kein Vorwurf an das Update
          const nichtGeprueft = (f) => offen && offen.erster && offen.erster.tief === false && tief && /PDF/i.test(f.grund);
          const neu = kaputt.filter((f) => !bekannt.some((b) => b.id === f.id && b.grund === f.grund) && !nichtGeprueft(f));
          if (neu.length) {
            throw new UpdateFehler('Die Nachweiskette war beim Beginn des abgebrochenen Updates nicht gestört; das Update selbst hat sie gestört. Das Update wird nicht fortgesetzt.', {
              schritt: 'vorpruefung', veraendert: true, art: 'fingerabdruck', details: neu.map((f) => `Firma ${f.id} (${f.name}): ${f.grund}`),
            });
          }
        }
        // Eine bekannte, geklärte Störung darf das Update nicht für immer sperren – aber nur mit einer Begründung, die im
        // Protokoll und in der Kette steht, und nur, solange sich sonst nichts ändert (Fingerabdruck). Repariert wird nie.
        if (!begruendung) {
          throw new UpdateFehler('Die Nachweiskette ist schon vor dem Update nicht intakt. Das Update ändert daran nichts.', {
            schritt: 'vorpruefung', veraendert: fortsetzung, art: 'kette', details,
          });
        }
        if (begruendung.split(/\s+/).length < 4) {
          throw new UpdateFehler('Die Begründung zur bekannten Kettenstörung ist zu kurz (mindestens vier Wörter: was ist die Ursache, wo ist sie dokumentiert).', {
            schritt: 'vorpruefung', veraendert: fortsetzung, art: 'kette', details,
          });
        }
        lauf.bekannteStoerung = { begruendung, befunde: kaputt.map((f) => ({ id: f.id, grund: f.grund })) };
        melde('vorpruefung', `Kette nicht intakt, aber als bekannt bestätigt (${begruendung}): ${details.join('; ')}.`);
      }
      // Fingerabdruck über den ganzen Inhalt von Kette und Archiv: Maßstab der Nachprüfung (angehängt werden darf, sonst
      // darf sich nichts ändern) und Teil des Ausgangsstands im Protokoll
      if (!fortsetzung && (schema.ausstehend.length || immerSichern)) ketteStand = await kettenFingerabdruck();
      const glieder = vorher.reduce((s, f) => s + f.kette.anzahl, 0);
      const belege = vorher.reduce((s, f) => s + f.archiv.anzahl, 0);
      if (!lauf.bekannteStoerung) melde('vorpruefung', `Kette intakt: ${anzahl(vorher.length, 'Firma', 'Firmen')}, ${anzahl(glieder, 'Kettenglied', 'Kettenglieder')}, ${anzahl(belege, 'Archivversion', 'Archivversionen')}${tief ? ', tief geprüft' : ''}.`);
    }
    lauf.firmen = vorher.length;
    lauf.siegel = vorher.map((f) => ({ id: f.id, name: f.name, kette: f.kette, archiv: f.archiv }));
    lauf.bestand = bestandVorher;
    lauf.fingerabdruck = ketteStand || undefined;

    if (!schema.ausstehend.length && !immerSichern && !fortsetzung) {
      lauf.ok = true;
      lauf.schritt = 'fertig';
      melde('fertig', 'Nichts zu tun: alle Migrationen sind bereits angewendet.');
      return lauf;
    }

    // 2. Sicherung – vor jeder Änderung
    lauf.schritt = 'sicherung';
    if (schema.neu) {
      melde('sicherung', 'Keine Sicherung nötig: die Datenbank ist leer.');
    } else if (fortsetzung) {
      // Eine Sicherung des halb aktualisierten Stands hilft beim Rückweg nicht; maßgeblich ist die vom ersten Lauf
      melde('sicherung', lauf.sicherung
        ? `Übersprungen: maßgeblich ist die Sicherung des abgebrochenen Laufs (${lauf.sicherung}).`
        : 'Übersprungen: maßgeblich ist die Sicherung des abgebrochenen Laufs (node scripts/wartung.js protokoll).');
    } else {
      // Die Sicherung ist der Rückweg: lässt sie sich mit den vorhandenen pg-Werkzeugen nicht zurückspielen, gibt es
      // keinen. Dann wird nichts migriert (außer ausdrücklich mit --trotz-werkzeug).
      const werkzeug = await backup.toolsInfo().catch(() => null);
      if (werkzeug && !werkzeug.compatible && !trotzWerkzeug) {
        throw new UpdateFehler(
          `Die Sicherung ließe sich nicht zurückspielen: ${versionen(werkzeug)} passt nicht zum Datenbankserver (Hauptversion ${werkzeug.server_major}).`,
          { schritt: 'sicherung', veraendert: false, art: 'werkzeug' }
        );
      }
      try {
        const info = await backup.createBackup({ kind: 'update' });
        lauf.sicherung = info.name;
        // Die Sicherung ist der Rückweg: passt pg_restore nicht zum Server, scheitert das Zurückspielen in der Oberfläche
        const warnung = werkzeug && !werkzeug.compatible
          ? ` – Achtung (--trotz-werkzeug): ${versionen(werkzeug)} passt nicht zum Server (Hauptversion ${werkzeug.server_major}); Zurückspielen scheitert vermutlich.`
          : '';
        melde('sicherung', `Gesichert: ${info.name} (${Math.round(info.size / 1024)} KB)${warnung}`);
      } catch (e) {
        throw new UpdateFehler(`Sicherung fehlgeschlagen: ${/** @type {Error} */ (e).message}`, { schritt: 'sicherung', veraendert: false, art: 'sicherung' });
      }
    }

    if (sperreVerloren) {
      throw new UpdateFehler('Die Verbindung, die das Update gegen ein zweites Update absichert, ist abgebrochen. Nichts wurde migriert.', { schritt: 'sicherung', veraendert: fortsetzung, art: 'sperre' });
    }

    // 3. Migrationen – ab der Marke gilt die Datenbank als verändert, bis die Nachprüfung bestanden ist
    lauf.schritt = 'migration';
    if (schema.ausstehend.length) {
      if (!schema.neu && !fortsetzung) {
        // Der Ausgangsstand kommt VOR der Marke ins Protokoll: bricht der Prozess danach ab (Absturz, SIGTERM), kann die
        // Fortsetzung gegen ihn prüfen. Gelingt das Schreiben nicht, ist noch nichts verändert.
        try {
          await protokolliere({
            ereignis: 'begonnen', at: new Date().toISOString(), quelle, version: pkg.version, commit: lauf.commit, ausstehend: schema.ausstehend,
            sicherung: lauf.sicherung, siegel: lauf.siegel, bestand: bestandVorher, fingerabdruck: ketteStand, tief,
            kette_befunde: lauf.bekannteStoerung ? lauf.bekannteStoerung.befunde : undefined,
          });
        } catch (e) {
          throw new UpdateFehler(`Das Update-Protokoll ließ sich nicht schreiben (${/** @type {Error} */ (e).message}); ohne den Ausgangsstand beginnt das Update nicht.`, {
            schritt: 'migration', veraendert: false, art: 'protokoll',
          });
        }
      }
      lauf.veraendert = true;
      if (!schema.neu) await db.run('INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT (id) DO NOTHING', MARKE);
      try {
        const res = await db.migrate({ logger: { log: () => {} } });
        lauf.migrationen = res.applied;
      } catch (e) {
        // Nur wenn sicher feststeht, dass keine Migration angewendet wurde, gilt der Lauf als „nicht verändert“;
        // jede Unsicherheit (z. B. abgebrochene Verbindung) bleibt „verändert“
        let unveraendert = false;
        try {
          const neu = await schemaStand();
          lauf.migrationen = schema.ausstehend.filter((id) => neu.angewendet.includes(id));
          if (!lauf.migrationen.length && !fortsetzung) {
            if (!schema.neu) await db.run('DELETE FROM schema_migrations WHERE id=?', MARKE);
            unveraendert = true;
          }
        } catch (_) {
          /* Zustand unklar → verändert */
        }
        throw new UpdateFehler(`Migration fehlgeschlagen: ${/** @type {Error} */ (e).message}`, {
          schritt: 'migration',
          veraendert: !unveraendert,
          art: 'migration',
          details: lauf.migrationen.length ? [`Bereits angewendet: ${lauf.migrationen.join(', ')}`] : [],
        });
      }
      melde('migration', `${anzahl(lauf.migrationen.length, 'Migration', 'Migrationen')} angewendet: ${liste(lauf.migrationen)}`);
    }

    if (!schema.ausstehend.length && fortsetzung) melde('migration', 'Keine Migration mehr offen (im abgebrochenen Lauf schon angewendet).');

    // 4. Nachprüfung
    lauf.schritt = 'nachpruefung';
    const danachSchema = await schemaStand();
    const worm = await wormStand();
    const nachher = await firmenStand({ tief });
    const bestandNachher = schema.neu ? null : await bestandStand();
    // Eine Migration kann ausdrücklich erklären, dass sie Zeilen einer Kerntabelle entfernt (`removes: ['clients']`)
    const erklaert = erklaerteEntfernungen([...(offen ? offen.migrationen : []), ...(lauf.migrationen || [])]);
    const bestandAbw = bestandVorher && bestandNachher ? bestandAbweichungen(bestandVorher, bestandNachher, erklaert) : [];
    // „Firma fehlt“ ist ein Bestandsverlust wie die gesunkenen Zeilenzahlen; die Bestandsprüfung nennt die Firma mit ID,
    // eine ausdrücklich erklärte Entfernung von Firmen (`removes: ['companies']`) ist erlaubt
    const abwVergleich = (await vergleiche(vorher)).filter((a) => a.grund !== 'Firma fehlt nach dem Update' || !erklaert.includes('companies'));
    const firmaFehlt = abwVergleich.filter((a) => a.grund === 'Firma fehlt nach dem Update').length;
    const vergleichDetails = abwVergleich.filter((a) => a.grund !== 'Firma fehlt nach dem Update').map((a) => `Firma ${a.firma} (${a.name}): ${a.grund}`);
    const details = [
      ...danachSchema.ausstehend.map((id) => `Migration ${id} steht noch aus`),
      ...worm.filter((w) => !w.ok).map((w) => `${w.tabelle}: Trigger ${w.trigger} ${w.zustand}`),
      // Nur die vorher bestätigte, unveränderte Störung ist erlaubt; jede andere oder neue ist ein Befund
      ...nachher.filter((f) => !f.ok && !(lauf.bekannteStoerung && lauf.bekannteStoerung.befunde.some((b) => b.id === f.id && b.grund === f.grund)))
        .map((f) => `Firma ${f.id} (${f.name}): ${f.grund}`),
      ...vergleichDetails,
      // Bei bestätigter Störung prüft der Fingerabdruck, dass sonst nichts in Kette und Archiv angefasst wurde
      ...(ketteStand ? await fingerabdruckAbweichungen(ketteStand) : []),
      ...(ketteStand && lauf.bekannteStoerung ? await angehaengteBefunde(ketteStand) : []),
      ...bestandAbw,
    ];
    if (details.length) {
      // Fehlt nur Bestand, hilft ein Fortsetzen nicht: die Ausgabe bietet dann nur den Rückweg an
      // Wurde Kette oder Archiv von vor dem Update angefasst, oder fehlt Bestand, hilft ein Fortsetzen nicht: nur der Rückweg
      const fpAbw = ketteStand ? details.filter((d) => /bis zum Stand von vor dem Update ist nicht mehr|nach dem Stand von vor dem Update ein Eintrag angehängt/.test(d)).length : 0;
      // Eine Firma, die vorher in Ordnung war und es jetzt nicht mehr ist, hat das Update gestört (auch durch ein angehängtes
      // falsches Glied): nur der Rückweg
      const neueStoerung = nachher.some((f) => !f.ok && !(lauf.bekannteStoerung && lauf.bekannteStoerung.befunde.some((b) => b.id === f.id && b.grund === f.grund)));
      const nurBestand = bestandAbw.length + firmaFehlt > 0 && details.length === bestandAbw.length;
      throw new UpdateFehler('Die Nachprüfung hat Abweichungen gefunden.', { schritt: 'nachpruefung', veraendert: lauf.veraendert, details, art: fpAbw || neueStoerung ? 'fingerabdruck' : nurBestand ? 'bestand' : 'nachpruefung' });
    }
    melde('nachpruefung', lauf.bekannteStoerung
      ? `Kette bis zum Update unverändert; die bestätigte Störung ist dieselbe geblieben (nicht repariert), Schreibschutz aktiv.`
      : `Kette unverändert und intakt (${anzahl(nachher.length, 'Firma', 'Firmen')}${tief ? ', tief geprüft' : ''}), Schreibschutz aktiv.`);
    if (bestandNachher) melde('nachpruefung', `Bestand erhalten: ${bestandText(bestandNachher)}.`);

    // 5. Nachweis in der Kette jeder Firma
    lauf.schritt = 'protokoll';
    if (lauf.migrationen.length || fortsetzung) {
      const { log } = require('./utils');
      // Bei einer Fortsetzung zählen auch die Migrationen der abgebrochenen Läufe
      const alle = [...new Set([...(offen ? offen.migrationen : []), ...lauf.migrationen])];
      const commit = programmStand();
      const text = `Update auf Version ${pkg.version}${commit ? ` (Stand ${commit})` : ''}` + (fortsetzung ? ` (Fortsetzung des Updates vom ${schema.unvollstaendig})` : '') +
        `: ${anzahl(alle.length, 'Migration', 'Migrationen')}${alle.length ? ` (${alle.join(', ')})` : ''}` +
        (lauf.sicherung ? `; Sicherung ${lauf.sicherung}` : '') +
        (lauf.bekannteStoerung ? `; trotz bekannter Kettenstörung (Begründung: ${lauf.bekannteStoerung.begruendung})` : '') +
        (tief ? '' : '; ohne PDF-Tiefenprüfung (--schnell)');
      for (const f of nachher) await log(f.id, null, 'system', null, 'update', text);
      if (nachher.length) melde('protokoll', `Update in der Kette jeder Firma vermerkt (${anzahl(nachher.length, 'neues Glied', 'neue Glieder')} system.update).`);
    }
    // Erst jetzt ist das Update abgeschlossen
    await db.run('DELETE FROM schema_migrations WHERE id=?', MARKE);
    // Update-Sicherungen werden nicht ewig gesammelt: die jüngsten bleiben (BELEGBAUM_BACKUP_KEEP_UPDATE, Standard 5)
    if (lauf.sicherung) {
      const weg = await backup.pruneUpdateBackups().catch(() => []);
      if (weg.length) melde('protokoll', `${anzahl(weg.length, 'ältere Update-Sicherung', 'ältere Update-Sicherungen')} aufgeräumt (die jüngsten bleiben).`);
    }
    lauf.veraendert = lauf.migrationen.length > 0 || fortsetzung;
    lauf.ok = true;
    lauf.schritt = 'fertig';
    return lauf;
  } catch (err) {
    // Jeder Fehler, bevor die Datenbank eine erste Antwort gab (auch ein unbekannter Verbindungsfehler wie SSL), heißt:
    // nicht erreichbar, Stand unbekannt
    const verbindung = !(err instanceof UpdateFehler) && !sperre ? (verbindungsFehler(err) || /** @type {Error} */ (err).message) : null;
    if (verbindung) lauf.unerreichbar = true;
    const e = err instanceof UpdateFehler ? err : new UpdateFehler(verbindung || /** @type {Error} */ (err).message, { schritt: lauf.schritt, veraendert: lauf.veraendert });
    lauf.fehler = e.message;
    lauf.art = verbindung ? 'unerreichbar' : e.art;
    lauf.details = e.details;
    lauf.veraendert = e.veraendert;
    lauf.schritt = e.schritt;
    if (lauf.veraendert) lauf.vorherigerStand = await vorherigerProgrammstand(lauf.commit).catch(() => null);
    return lauf;
  } finally {
    if (sperre) {
      if (gesperrt) await sperre.query('SELECT pg_advisory_unlock($1)', [SPERR_SCHLUESSEL]).catch(() => {});
      // Verbindung schließen statt zurück in den Pool: kein Listener bleibt hängen, die Sitzungssperre ist sicher weg
      sperre.release(true);
    }
    // Jeder Lauf steht im Protokoll – auch „nichts zu tun“ und Abbrüche
    await protokolliere({
      at: start.toISOString(),
      dauer_ms: Date.now() - start.getTime(),
      quelle,
      version: lauf.version,
      ok: lauf.ok,
      schritt: lauf.schritt,
      migrationen: lauf.migrationen,
      ausstehend: lauf.ausstehend,
      sicherung: lauf.sicherung,
      firmen: lauf.firmen,
      veraendert: lauf.veraendert,
      fehler: lauf.fehler || null,
      commit: lauf.commit,
      fortsetzung: lauf.fortsetzung || undefined,
      art: lauf.ok ? undefined : lauf.art,
      unerreichbar: lauf.unerreichbar || undefined,
      kette_bekannt: lauf.bekannteStoerung ? lauf.bekannteStoerung.begruendung : undefined,
      kette_befunde: lauf.bekannteStoerung ? lauf.bekannteStoerung.befunde : undefined,
    }).catch((e) => console.error(`Hinweis: Das Update-Protokoll ließ sich nicht schreiben (${e.message}).`));
  }
}

/**
 * Serverstart (`src/server.js`): Stehen in einer bestehenden Datenbank Migrationen aus, läuft dieselbe Prozedur wie
 * bei `npm run db:update`, bevor der Server Anfragen annimmt; scheitert sie, startet der Server nicht. So migriert
 * auch ein Start nach `git pull` oder mit neuem Image nie ungeprüft. Eine leere Datenbank und eine aktuelle legt bzw.
 * lässt `db.init()` wie bisher an. Fremde Verbindungen werden hier nicht geprüft (weitere Prozesse derselben
 * Instanz sind erlaubt); die Session-Sperre verhindert zwei gleichzeitige Updates.
 * `BELEGBAUM_UPDATE_BEIM_START=0` schaltet das ab (dann migriert `db.init()` ohne Prüfung, wie vor dieser Prozedur).
 */
/**
 * @param {{ logger?: { log: (text: string) => void } }} [opts]
 * @returns {Promise<any>} Ergebnis von `update()` oder `{ uebersprungen: true }`
 */
async function beimStart({ logger = console } = {}) {
  const aus = process.env.BELEGBAUM_UPDATE_BEIM_START === '0';
  // Auch ohne Prozedur startet der Server nicht auf einem halb aktualisierten Stand: danach ginge es ungeprüft weiter
  const schema = await schemaStand().catch((e) => { if (aus) return null; throw e; });
  if (!schema) return { uebersprungen: true };
  if (schema.unvollstaendig) {
    const offenerLaufStart = await offenerLauf();
    const nurRueckweg = offenerLaufStart.eintraege.some((e) => RUECKWEG_ARTEN.includes(e.art));
    if (nurRueckweg) {
      const datei = (offenerLaufStart.erster || {}).sicherung;
      throw new Error(
        `Das Update vom ${schema.unvollstaendig} ist nicht abgeschlossen und kann nicht fortgesetzt werden (Bestand fehlt, Kette oder Archiv wurden angefasst oder der Ausgangsstand fehlt); der Server startet nicht. ` +
          (imContainer() ? `Zurück: ${composeWege(datei).zurueck}` : `Zurück: Server anhalten, dann node scripts/wartung.js zurueck ${datei || '<Sicherung aus dem Protokoll>'} --ja`) + ' (docs/betrieb.md „Updates“).'
      );
    }
    throw new Error(
      `Das Update vom ${schema.unvollstaendig} ist nicht abgeschlossen; der Server startet nicht. ` +
        (imContainer()
          ? `Fortsetzen mit ${composeWege().fortsetzen}, oder die Sicherung von vor dem Update zurückspielen: ${composeWege(((await offenerLauf()).erster || {}).sicherung).zurueck} (docs/betrieb.md „Updates“).`
          : 'Fortsetzen mit npm run db:update, oder die Sicherung von vor dem Update zurückspielen (docs/betrieb.md „Updates“).')
    );
  }
  if (aus || schema.neu || (!schema.ausstehend.length && !schema.unbekannt.length)) return { uebersprungen: true };
  // Neustart-Schleife eines Supervisors: denselben gescheiterten Lauf nicht bei jedem Start wiederholen (jeder Versuch
  // legte sonst eine neue Sicherung an). Erneut versucht wird ausdrücklich mit `npm run db:update`.
  const [letzter] = await leseProtokoll(1);
  if (letzter && !letzter.ok && letzter.quelle === 'serverstart' && letzter.version === pkg.version &&
      JSON.stringify(letzter.ausstehend || []) === JSON.stringify(schema.ausstehend)) {
    throw new Error(
      `Das letzte Update beim Start (${letzter.at}) ist gescheitert (${letzter.schritt}): ${letzter.fehler}. ` +
        `Kein neuer Versuch beim Start; Befund klären, dann ${imContainer() ? composeWege().fortsetzen : 'npm run db:update (bzw. belegbaum-host update)'} ausführen.`
    );
  }
  logger.log(`  Update-Prozedur: ${anzahl(schema.ausstehend.length, 'Migration steht', 'Migrationen stehen')} aus …`);
  const r = await update({ trotzVerbindungen: true, quelle: 'serverstart', melde: (_schritt, text) => logger.log(`  ✓ ${text}`) });
  if (!r.ok) {
    const e = new Error(
      `Update-Prozedur abgebrochen (${r.schritt}): ${r.fehler}` +
        ((r.details || []).length ? ` – ${r.details.join('; ')}` : '') +
        (r.veraendert
          ? `. Die Datenbank wurde verändert; Sicherung ${r.sicherung || '(keine)'} zurückspielen, siehe docs/betrieb.md „Updates“.`
          : '. Die Datenbank ist unverändert; den vorherigen Programmstand starten und den Befund klären (npm run db:pruefen).')
    );
    throw e;
  }
  return r;
}

module.exports = { MARKE, bestandStand, bestandText, bestandAbweichungen, programmStand, offenerLauf, imContainer, composeWege, anzahl, verbindungsMeldung, verbindungsFehler, pruefen, update, beimStart, schemaStand, wormStand, fremdeVerbindungen, firmenStand, vergleiche, leseProtokoll, protokolliereRueckweg, protokollDatei, SPERR_SCHLUESSEL };
