# Architekturentscheidungen (ADR)

Kurze, unveränderliche Protokolle wichtiger Architekturentscheidungen. Eine überholte Entscheidung
wird nicht umgeschrieben, sondern durch einen neuen ADR mit Status *Ersetzt durch ADR-XXXX* abgelöst.

| Nr. | Titel | Status |
|---|---|---|
| [0001](0001-gobd-worm-archiv-und-hash-kette.md) | GoBD: WORM-Archiv und Hash-Kette in PostgreSQL | Angenommen |
| [0002](0002-mandantentrennung-per-assertowned.md) | Mandantentrennung über `company_id` und `assertOwned()` | Angenommen |
| [0003](0003-versionierte-migrationen.md) | Versionierte Migrationen statt Baseline-Änderungen | Angenommen |
| [0004](0004-online-zahlungen-als-plugins.md) | Online-Zahlungen als Anbieter-Plugins mit Zahlungsvorgängen | Angenommen |
| [0005](0005-rechte-je-modul.md) | Rechte je Modul statt fester Rollenlogik (ergänzt 0002) | Angenommen |
| [0006](0006-e-rechnung-ohne-zusatzbibliotheken.md) | E-Rechnung ohne Zusatzbibliotheken, geprüft in der CI | Angenommen |
| [0007](0007-http-sicherheitsschicht-ohne-zusatzbibliotheken.md) | HTTP-Sicherheitsschicht als eigene Middleware, HTML nur über den `html`-Tag | Angenommen |
| [0008](0008-oberflaechensprache-je-benutzer.md) | Oberflächensprache je Benutzer, Wörterbuch je Ansicht | Angenommen |
| [0009](0009-eine-datenbank-mit-schemata-und-rollen.md) | Eigene Datenbankrolle, Schema über `search_path` | Angenommen |
| [0010](0010-app-sitzungen-mit-refresh-token.md) | App-Sitzungen mit kurzlebigem Zugriffs-Token und rotierendem Refresh-Token | Angenommen |
| [0011](0011-konfliktpruefung-und-delta-sync.md) | Konfliktprüfung (`If-Match`, 409) und Delta-Sync (`updated_since`, Löschvermerke) für die Begleit-App | Angenommen |
| [0012](0012-push-benachrichtigungen.md) | Push-Benachrichtigungen (FCM) für die Begleit-App: Geräte je App-Sitzung, Empfänger nach Rechten, inhaltsleere Nachrichten | Angenommen |
| [0013](0013-update-prozedur-mit-kettennachweis.md) | Update-Prozedur mit Nachweis der Kette: Vorprüfung, Sicherung, Migrationen, Nachprüfung, Glied `system.update`; Serverstart migriert nur darüber | Angenommen |
| [0014](0014-sicherheitspruefung-durch-fremdes-modell.md) | Sicherheitsprüfung jedes Pull Requests durch ein Modell, das nicht von Anthropic stammt; nur Hinweise, keine Sperre | Angenommen |
| [0015](0015-kassenbuch-nur-anfuegbar.md) | Kassenbuch als nur anfügbare Tabelle, die Zahlungen und Ausgaben folgt; keine Registrierkasse | Angenommen |
| [0016](0016-anmeldung-per-passkey.md) | Anmeldung per Passkey als weiterer Weg neben dem Passwort, ohne neue Abhängigkeit | Angenommen |
| [0017](0017-abschreibung-berechnet.md) | Abschreibungen werden berechnet und nicht gespeichert; ganz gesperrte Jahre behalten ihre Beträge | Angenommen |
| [0018](0018-altbelege-aus-dem-vorgaengerprogramm.md) | Altbelege aus einem anderen Programm zählen für Saldo, Zahlung und Mahnung, nicht für den alten Umsatz | Angenommen |

Neue ADRs: nächste freie Nummer, Vorlage siehe unten, Eintrag in dieser Tabelle ergänzen.

```markdown
# ADR-XXXX: Titel

- **Status:** Vorgeschlagen | Angenommen | Abgelöst | Ersetzt durch ADR-YYYY
- **Datum:** JJJJ-MM-TT

## Kontext
## Entscheidung
## Konsequenzen
```
