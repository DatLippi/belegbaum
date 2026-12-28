# ADR-0013: Update-Prozedur mit Nachweis der Kette

- **Status:** Angenommen
- **Datum:** 2026-12-07

## Kontext

Bis Version 0.9 bestand ein Update aus vier Handschritten (Backup, neuer Stand, Start, Prüfung per
`GET /api/audit/verify?deep=1`). Der Serverstart spielte ausstehende Migrationen ohne jede Prüfung ein, und
`belegbaum-host update` sicherte zwar per `pg_dump`, prüfte aber weder vorher noch nachher die Nachweiskette. Ob ein
Update die GoBD-Kette unberührt gelassen hat, war nirgends belegt, und nach einem gescheiterten Update gab es keinen
festgelegten Rückweg.

## Entscheidung

- Eine Prozedur in `src/updateProcedure.js` für alle Wege: `npm run db:update`, `deploy/belegbaum-host update` (im
  Einmal-Container mit dem neuen Image, bevor die Anwendung startet) und den Serverstart, wenn eine bestehende
  Datenbank ausstehende Migrationen hat.
- Feste Schritte: **Vorprüfung** (rein lesend: keine fremde Verbindung, Datenbank nicht neuer als das Programm, beide
  WORM-Trigger aktiv, Kette und Archiv jeder Firma tief geprüft) → **Sicherung** (App-Backup `kind: update`) →
  **Migrationen** → **Nachprüfung** (jede Firma tief geprüft; letztes Kettenglied und letzte Archivversion von vorher
  tragen denselben Hash) → **Nachweis** (Glied `system.update` je Firma, Zeile in `update-log.jsonl`).
- Vergleich über das letzte Glied von vorher: Jedes Glied enthält den Hash seines Vorgängers, und `verify` rechnet
  jedes Glied nach. Stimmt das Glied Nr. n_vorher noch und ist die Kette gültig, sind alle n_vorher Glieder
  unverändert. Eine neu geschriebene, in sich stimmige Kette fällt dadurch ebenfalls auf.
- Vor der ersten Migration setzt die Prozedur die Marke `~update-unvollstaendig` in `schema_migrations` und entfernt
  sie erst nach bestandener Nachprüfung. Damit ist „verändert“ eine Eigenschaft der Datenbank, nicht des einzelnen
  Laufs: Solange die Marke steht, startet der Server nicht, und jeder weitere Abbruch ist Exit 2. Eine Sicherung von
  vor dem Update enthält die Marke nicht, ein Rückweg entfernt sie also von selbst. (Anlass: Der Judge der ersten
  Runde hat gezeigt, dass ein Verbindungsabbruch mitten in den Migrationen sonst als „nichts verändert“ galt.)
- Der Rückweg (`maintenance.js rollback`, Oberfläche, `belegbaum-host rollback`) leert das Schema und spielt den Dump in
  **einer** Transaktion ein (`pg_restore` erzeugt das SQL, `psql` führt es aus): `--clean` allein löscht nur, was im
  Dump steht, und scheitert an Tabellen mit Fremdschlüsseln, die erst das gescheiterte Update angelegt hat (Judge,
  Runde 4). Bricht `pg_restore` ab, wird `psql` beendet, ohne den Strom zu schließen – nichts wird übernommen.
- Die Nachprüfung belegt auch, dass der **Bestand** erhalten ist (Zeilenzahlen der Kerntabellen, IDs der Benutzer und
  Firmen); die Fortsetzung vergleicht Siegel und Bestand von vor dem abgebrochenen Update (im Protokoll gespeichert).
  Das Manifest jeder Sicherung trägt den Kettenstand (aus demselben Snapshot wie der Dump), damit `rollback` und die
  Oberfläche vorab nennen können, was ein Zurückspielen verwirft. Eine vom Betreiber bestätigte, unverändert bleibende
  Kettenstörung erlaubt das Update mit Begründung (`--known-chain-fault`), ohne etwas zu reparieren; weil `verify` dann nur den
  ersten Befund meldet, ersetzt ein Fingerabdruck über den ganzen Zeileninhalt von Kette und Archiv die Prüfung (Runde 6,
  F1). Das Protokoll kennt das Ende eines offenen Updates (Rückweg-Eintrag, `fortsetzung`-Kennzeichen je Lauf), damit eine
  Fortsetzung nie gegen den Stand eines früheren, zurückgenommenen Laufs rechnet (Runde 6, F3). Fehlender Bestand führt nur
  zum Rückweg; Ausnahmen erklärt eine Migration mit `removes`. Der Ausgangsstand (Siegel, Bestand, Fingerabdruck, Sicherung) steht als Eintrag „begonnen“ im Protokoll, geschrieben VOR der
  Marke und bei jedem Update, auch mit intakter Kette; die Fortsetzung prüft nur gegen diesen Anker und weicht ohne ihn auf
  den Rückweg aus (Runde 8). Der Fingerabdruck läuft über feste Spalten ohne PDF-Inhalt (Runde 9, F3/F4); eine Störung, die beim Beginn nicht schon bekannt war, kann
  eine Fortsetzung nie mit `--known-chain-fault` übergehen (F1); `onStart` und `check` lesen den Anker wie die CLI (F2/F7).
  „Nur der Rückweg“ bleibt bis zum Rückweg bestehen (`check`, Serverstart); der Rückweg mit der Sicherung des offenen Updates verlangt
  keine Verlustbestätigung für das, was das Update selbst geschrieben hat (Runde 10).
  Die Marke wird vor Sperre und Verbindungsprüfung gelesen, damit auch
  ein früher Abbruch als „verändert“ im Protokoll steht (Runde 7, F1/F5); der Fingerabdruck des ersten Laufs steht im
  Protokoll und gilt für jede Fortsetzung (F2). Offen bleibt bewusst: Die Begründung zu `--known-chain-fault` ist freier Text
  des Betreibers und nicht an den Befund gebunden; Befunde und Begründung stehen zur Prüfung im Protokoll (`kette_befunde`).
- Exit-Codes trennen die Fälle: 1 = abgebrochen, Datenbank im Stand von vor dem Update; 2 = Update begonnen und nicht
  abgeschlossen (auch bei unklarem Zustand oder Absturz). `belegbaum-host`
  startet bei 1 das vorherige Image (`belegbaum:vorher`) wieder und lässt die Instanz bei 2 angehalten; `rollback`
  spielt die `pg_dump`-Sicherung von eben ein.
- Die Prozedur repariert nie. Eine vorher gebrochene Kette blockiert das Update und wird gemeldet.
- `pg_try_advisory_lock` verhindert zwei gleichzeitige Updates auf einer Datenbank.

## Verworfene Alternativen

- **Nur Doku (vier Handschritte):** hängt davon ab, dass jemand die Prüfung tatsächlich aufruft und das Ergebnis
  vergleicht; der Serverstart migrierte trotzdem ungeprüft.
- **Prüfung nur nach dem Update:** zeigt einen Bruch, kann aber nicht sagen, ob er vorher schon da war, und ein
  Update auf einer schon gebrochenen Kette verwischt die Spur.
- **Automatischer Rückbau (down-Migrationen):** ADR-0003 sieht keinen Rückbau vor; die Sicherung vor den Migrationen
  ist der Rückweg.
- **Prozedur als eigenes Image oder eigener Dienst:** mehr Teile, gleiche Prüflogik; der Einmal-Container mit dem
  Anwendungsimage nutzt genau den Code, der danach läuft.

## Konsequenzen

- Ein Serverstart mit ausstehenden Migrationen braucht `pg_dump` (wie jedes Backup) und dauert so lange wie die tiefe
  Prüfung aller Archiv-PDFs. `BELEGBAUM_UPDATE_ON_START=0` stellt das alte Verhalten her.
- Jede Migration in einer bestehenden Datenbank hinterlässt je Firma ein Kettenglied `system.update`; das ist der
  Nachweis der Verfahrensänderung (Verfahrensdokumentation, Abschnitt 7, „Programm-Updates“).
- Sicherungen der Art `update` werden wie manuelle nicht automatisch rotiert.
