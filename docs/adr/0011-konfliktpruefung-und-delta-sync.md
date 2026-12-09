# ADR-0011: Konfliktprüfung und Delta-Sync für die Begleit-App

- **Status:** Angenommen
- **Datum:** 2026-10-07

## Kontext

Die Begleit-App für Mobilgeräte arbeitet auch ohne Netz: Sie hält Listen im Zwischenspeicher und sammelt Änderungen (Kunden, Ausgaben mit
Beleg, Zeiten, Aufgabenstatus), bis wieder eine Verbindung besteht. Dafür fehlten der API drei Dinge:

1. **Erkennung von Konflikten.** Ändert ein Gerät offline einen Datensatz, den inzwischen jemand anderes (Web, anderes Gerät)
   geändert hat, überschrieb der „letzte Schreiber gewinnt“ still die fremde Änderung.
2. **Nur Geändertes laden.** Die App soll nicht bei jedem Abgleich alle Listen komplett laden.
3. **Gelöschtes erfahren.** Ein Delta kennt keine gelöschten Zeilen.

Die vorhandenen `updated_at`-Spalten reichten nicht: Es gab sie nur an drei von acht Tabellen, und viele Stellen (Zahlung,
Statuswechsel, Archivierung) setzten sie gar nicht.

## Entscheidung

- **`updated_at` per Trigger.** An Kunden, Rechnungen, Angeboten, Ausgaben, Zeiten, Aufgaben, Projekten und Produkten setzt
  ein `BEFORE UPDATE`-Trigger (`belegbaum_touch_updated_at`) die Spalte bei jeder **tatsächlichen** Änderung (`NEW IS DISTINCT
  FROM OLD`, wie bei Kunden seit 0036 mit `belegbaum_clients_touch`, der dort weiter gilt). Fünf Tabellen bekommen sie neu
  (`timestamptz`), alle acht einen Index `(company_id, updated_at)`. Migration `0039_sync_versionen`.
- **Konfliktprüfung über `If-Match`.** Die schreibenden `PUT`-Routen dieser acht Ressourcen nehmen den Stand, den der Aufrufer
  geändert hat, als `If-Match`-Header oder `expected_updated_at` im Körper (`src/concurrency.js`). Der Stand ist `updated_at`
  **unverändert als Text**, wie die API ihn ausliefert. Stimmt er nicht mehr, antwortet die API **409** mit
  `{ error, code: 'conflict', current }` (`current` = aktueller Datensatz); der Fehlerhandler liefert nur diese beiden Felder und
  nur bei 409. Ohne Angabe bleibt alles wie bisher („letzter Schreiber gewinnt“): Browser und Skripte sind unberührt.
  - Bei den einfachen Routen ist die Prüfung Teil der `UPDATE`-Anweisung (`… AND updated_at::text = ?`); trifft sie keine
    Zeile, entscheidet eine Nachfrage zwischen 404 und 409. So bleibt sie **atomar**, ohne Sperre.
  - Rechnungen und Angebote lesen die Zeile ohnehin unter `SELECT … FOR UPDATE`; die Prüfung folgt dort direkt danach.
- **Delta über `updated_since`.** Die Listen der acht Ressourcen nehmen `updated_since` (ISO 8601) und liefern dann zusätzlich
  `server_time`, die Datenbankzeit **vor** der Abfrage, als Stand für den nächsten Abgleich (`src/sync.js`).
  - PostgreSQL setzt `now()` auf den Transaktionsbeginn: Eine längere Transaktion kann ihre Zeilen mit einem älteren Zeitpunkt
    freigeben, als ein anderer Abgleich schon gesehen hat. Die App fragt deshalb mit **60 Sekunden Abstand** vor ihrem
    gemerkten Stand nach (`safety_seconds`). Doppelt gelieferte Zeilen ersetzen sich einfach.
  - Abgeleitete Werte (offener Betrag in der Kundenliste, Minutensumme am Projekt) ändern `updated_at` ihrer Zeile nicht. Die
    App lädt sie bei Bedarf neu, statt sich auf den Abgleich zu verlassen.
- **Löschvermerke.** Ein `AFTER DELETE`-Trigger schreibt (Firma, Art, ID, Zeitpunkt) in `sync_tombstones`;
  `GET /api/sync/deleted?since=` liefert sie je Art, gefiltert nach dem Leserecht des Moduls und nach Firma. Aufbewahrung
  **90 Tage**, danach räumt der Scheduler auf. Liegt `since` davor oder gibt es mehr als 10 000 Vermerke, meldet die Antwort
  `full_resync_required`, und die App lädt alles neu. Die Tabelle hat bewusst **keinen Fremdschlüssel** auf `companies`: Beim
  Löschen einer Firma feuern die Trigger der kaskadierend gelöschten Zeilen. Die Trigger-Funktion läuft als `SECURITY DEFINER`
  mit festem `search_path` (ADR-0009): Eine andere Datenbankrolle, die `clients` direkt
  schreibt (etwa ein Import-Werkzeug), hat womöglich weder dasselbe `search_path` noch Rechte auf `sync_tombstones`.
- **Zurücksetzen des Bestands.** Ein Backup-Restore (`pg_restore --clean`) und `seed.js --force` setzen Zeilen, `updated_at` und
  Löschvermerke zurück, ohne Vermerke zu erzeugen. Beide tragen deshalb einen Zeitpunkt in `sync_resets` ein; liegt der
  Abgleichstand der App davor, antwortet `/api/sync/deleted` mit `full_resync_required`. Die App fragt `/api/sync/deleted` darum
  **vor** dem Übernehmen der Listen ab.

## Konsequenzen

- Jede **tatsächliche** Änderung an einer dieser acht Tabellen verändert `updated_at`; ein Update ohne geänderte Werte (etwa ein
  Upsert-Import) lässt den Stand stehen, sonst gäbe es überflüssige Neuladungen und falsche 409. Tabellen mit `json`-Spalten (ohne
  Gleichheitsoperator) bräuchten dafür `jsonb`.
- Der Abgleich ist **eventually consistent**: Wer Tabellen ergänzt (z. B. Zahlungen für die App), muss Trigger, `updated_since`
  und die Löschvermerke dort mit ergänzen. Neue Routen mit `PUT` nutzen `versionClause()` aus `src/concurrency.js`.
- Die WORM-Tabellen (`audit_chain`, `archive_documents`) sind unberührt. Löschvermerke ersetzen kein GoBD-Löschprotokoll
  (`archive.archiveDeletion()` bleibt der maßgebliche Nachweis); sie dienen nur dem Abgleich und werden nach 90 Tagen entfernt.
- Der Vergleich `updated_at::text = ?` hängt am Textformat der Datenbank (Sitzungs-Zeitzone und `DateStyle`). Alle Verbindungen
  des Pools verwenden dieselben Einstellungen; ein anderer Zugriffsweg müsste sie teilen. Rechnungen und Angebote führen
  `updated_at` historisch als `timestamp` ohne Zeitzone: Der Vergleich mit `updated_since` und der Trigger rechnen über die
  Sitzungszeitzone, solange alle Sitzungen dieselbe haben (UTC), ist das korrekt. Eine Umstellung auf `timestamptz` bleibt offen.
- Das Format von `current` im 409 entspricht bei Rechnungen dem Datensatz ohne `effective_status`, `payments` und
  `available_deposits`; für Konfliktansicht und Neuladen genügt das, der vollständige Stand kommt über `GET /:id`.
