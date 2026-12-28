# Beiträge

Danke für das Interesse an Belegbaum. Beiträge sind als Issue oder Pull Request willkommen.

## Sprache

Code, Kommentare, Befehle, Commit-Nachrichten, Issues und Pull Requests sind auf Englisch; ältere deutsche Stellen
werden gerade umgestellt. Issues auf Deutsch sind auch willkommen. Die Doku in `docs/` ist deutsch. Texte für Kunden
(PDF, Mail, Portal) und die Oberfläche brauchen immer Deutsch und Englisch. Auf Deutsch duzt die Verwaltung, Texte für
Kunden siezen.

## Ablauf

1. Bei größeren Änderungen zuerst ein Issue anlegen und den Ansatz kurz beschreiben.
2. Einen eigenen Branch aus `main` anlegen.
3. Die Regeln in [`AGENTS.md`](AGENTS.md) einhalten; sie gelten für Menschen und KI-Werkzeuge gleichermaßen.
4. Tests ergänzen und lokal ausführen (siehe unten).
5. Doku im selben Pull Request anpassen: `README.md`, `AGENTS.md`, `docs/` und bei neuen Endpunkten `src/openapi.js`.
6. Pull Request gegen `main` stellen und die Vorlage ausfüllen. `main` nimmt ihn erst an, wenn die CI für den
   aktuellen Stand grün ist.

Sicherheitslücken nicht als Issue melden, sondern wie in [`SECURITY.md`](SECURITY.md) beschrieben.

## Tests

```bash
npm run check                 # TypeScript-Prüfung und ESLint, warnungsfrei
npm test                      # Unit-Tests
npm run test:integration      # mit lokaler PostgreSQL: Datenbank- und HTTP-Tests
```

Bei Änderungen an der Oberfläche zusätzlich `npm run test:ui` gegen einen laufenden Server mit Demo-Daten, bei
E-Rechnungen `npm run validate:einvoice` (Java 11+). Einzelheiten in [`AGENTS.md`](AGENTS.md#tests).

## Stil

- Backend: CommonJS mit `'use strict';`, zwei Leerzeichen Einrückung. Frontend: ES-Module ohne Build-Schritt.
- HTML in der Oberfläche nur über den Template-Tag `html` aus `public/js/ui.js`.
- Schemaänderungen nur als neue Migration in `src/migrations/`; bestehende Datenbanken erhalten sie über
  `npm run db:update` (Update-Prozedur, ADR-0013).
- Neue Laufzeit-Abhängigkeiten nur mit Begründung im Pull Request; die Lizenz muss zur MIT-Lizenz passen und wird in
  [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) ergänzt, wenn Code mitgeliefert wird.
- Kleine, in sich geschlossene Commits mit aussagekräftiger Nachricht.

## Daten

Nur erfundene Daten verwenden: keine echten Kunden, Rechnungen, Zugangsdaten oder Schlüssel in Code, Tests, Issues
oder Screenshots. Für Bankverbindungen die offiziellen Beispiel-IBANs nehmen, etwa `DE89370400440532013000`.

## Lizenz

Mit einem Beitrag stimmst du zu, dass er unter der [MIT-Lizenz](LICENSE) des Projekts veröffentlicht wird.
