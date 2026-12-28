# ADR-0008: Oberflächensprache je Benutzer, Wörterbuch je Ansicht

- **Status:** Angenommen
- **Datum:** 2026-09-30

## Kontext

Die Verwaltungsoberfläche war fest deutsch; übersetzt waren nur die Kundenoberflächen (Portal, öffentliche Beleglinks)
und Belege/Mails, jeweils nach `companies.locale`. Für die vollständige Admin-Übersetzung (P3) war zu klären, wessen
Sprache gilt, wie die Texte organisiert werden und wie sie ohne Build-Schritt in die Vanilla-JS-Views kommen.
Mehrere Personen einer Firma können unterschiedliche Sprachen sprechen; Belege müssen dagegen in der Sprache gehen,
die die Firma mit ihren Kunden vereinbart hat.

## Entscheidung

- **Sprache je Benutzer** (`users.locale`, Migration `0023_user_locale`, Standard `de`): gilt nur für die
  Verwaltungsoberfläche. `companies.locale` steuert weiterhin Belege, PDFs, Mails, Portal und öffentliche Links.
  `GET /api/auth/me` liefert die Sprache, `PUT /api/settings/profile` ändert sie; der Umschalter sitzt in der Topbar
  und auf der Anmeldeseite (dort nur lokal, bei der Registrierung übernommen).
- **Eigenes Modul** `public/js/i18n/admin.js` neben dem Kunden-Wörterbuch `public/js/i18n.js`: `at(key, vars)` mit
  Rückfall auf Deutsch, Platzhalter `{name}`, Pluralformen über `Intl.PluralRules`, Formatierung von Zahlen, Beträgen
  und Daten über `Intl` (`money()`, `number()`, `date()` in `ui.js` folgen der Benutzersprache).
- **Ein Wörterbuch je Ansicht** (`public/js/i18n/locales/<view>.js`, Namespace = Dateiname) plus `common.js` für
  gemeinsame Texte. So lassen sich Ansichten unabhängig (auch parallel) übersetzen, ohne dass alle in dieselbe Datei
  schreiben. Texte werden bei jedem Rendern geholt, nie beim Laden des Moduls zwischengespeichert; gemeinsame
  Bezeichnungen wie `STATUS_LABEL` sind Getter.
- **Kein Markup im Wörterbuch:** Texte sind reiner Text und gehen über den `html`-Tag ins DOM (ADR-0007). Sätze mit
  Links werden in Text- und Linkschlüssel geteilt.
- **Prüfung:** `scripts/i18n-check.mjs` (DE/EN-Parität, gleiche Platzhalter, ungenutzte Schlüssel, verbliebene
  deutsche Literale je View); der UI-Smoke läuft mit `BELEGBAUM_UI_LOCALE=en` auch auf Englisch und wertet fehlende
  Schlüssel/Übersetzungen als Fehler.
- **RTL** ist nur vorbereitet (`lang`/`dir` am `<html>`-Element, logische CSS-Eigenschaften); angeboten werden Deutsch
  und Englisch.

## Konsequenzen

- Neue Oberflächentexte brauchen einen Schlüssel in DE **und** EN; sonst meldet der UI-Smoke (EN) den Rohschlüssel.
- Fehlermeldungen des Servers bleiben vorerst deutsch (Fehlercodes statt Texte wären ein eigener Schritt), ebenso die
  vom Server gelieferten Bezeichnungen im Report-Builder.
- Eine weitere Sprache bedeutet eine weitere Spalte in jedem Wörterbuch und einen Eintrag in `SUPPORTED_LOCALES`; eine
  RTL-Sprache zusätzlich eine Sichtprüfung der Layouts.

## Nachtrag 30.09.2026

- **Report-Builder:** Datenquellen, Felder, Operatoren, Funktionen, Zeiträume, Hinweise und Spaltenköpfe (auch
  CSV) kommen in der Sprache des Benutzers; englische Bezeichnungen stehen in `EN` in `src/reportBuilder.js`.
- **Fehlermeldungen des Servers:** statt Fehlercodes ein Übersetzungskatalog (`src/errorMessages.js`). Der Code
  wirft weiter deutsche Meldungen; die Middleware `localizeErrors` übersetzt beim Antworten (Header `X-UI-Locale` der
  angezeigten Oberfläche → Portal-Firma → `users.locale`). Werte werden als Muster erkannt (`{0}`), eingesetzte deutsche
  Begriffe mitübersetzt. `test/errorMessages.test.js` liest alle Meldungen aus dem Quellcode und erzwingt die Übersetzung.
  Nachteil gegenüber Fehlercodes: die deutsche Meldung ist der Schlüssel – Umformulieren heißt, den Katalogeintrag
  mitzuändern (der Test meldet es).

## Nachtrag 28.12.2026

- **Fehlermeldungen des Servers:** Der Katalog ist umgedreht. Der Code wirft englische Meldungen, die deutsche Fassung
  steht in `src/locales/errors.de.js`. Nutzer sehen dieselben Texte wie vorher, und ohne Sprachangabe antwortet die API
  weiter deutsch. Schlüssel ist jetzt die englische Meldung; wer sie umformuliert, ändert den Katalogeintrag mit.
  Protokoll und Hash-Kette speichern ihre Texte weiter auf Deutsch.
