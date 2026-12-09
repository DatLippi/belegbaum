# ADR-0006: E-Rechnung ohne Zusatzbibliotheken, geprüft in der CI

- **Status:** Angenommen
- **Datum:** 2026-09-30

## Kontext

Seit 2025 müssen Unternehmen im inländischen B2B-Geschäft E-Rechnungen empfangen können, ab 2027 bzw. 2028 auch
ausstellen. Belegbaum exportierte bisher eine XRechnung, die gegen die offiziellen Regeln **nicht gültig** war
(Schemafehler, fehlende Pflichtangaben, Gutschrift als 380). Gebraucht wurden: eine gültige XRechnung,
ZUGFeRD/Factur-X (PDF/A-3 mit eingebettetem XML) und das Einlesen empfangener E-Rechnungen. Die verbreiteten
Bibliotheken dafür gibt es vor allem für Java und PHP; für Node wären mehrere zusätzliche Abhängigkeiten (XML-Parser,
PDF-Bearbeitung) nötig gewesen, jede mit eigener Angriffsfläche (XXE, Entitäten-Bomben) und Pflegeaufwand.

## Entscheidung

- **Erzeugen ohne neue Abhängigkeit:** XRechnung (UBL 2.1) in `src/exports.js`, CII (Profil EN 16931) in
  `src/zugferd.js`, jeweils als maskierte Zeichenketten. Pflichtangaben prüft `xrechnungIssues()` vor dem Download
  bzw. vor dem Einbetten.
- **PDF/A-3b mit pdfkit:** pdfkit 0.20 kann PDF/A-3, zugeordnete Dateien (`AFRelationship /Alternative`) und
  XMP-Metadaten. Eingebettet wird die Schrift **Liberation Sans** (SIL OFL, `src/fonts/`), weil PDF/A keine
  Standardschriften erlaubt; Zeichen ohne Glyph werden ersetzt (`glyphSafe()`).
- **Einlesen mit eigenem XML-Parser** (`src/xml.js`): lehnt DOCTYPE/ENTITY ab, begrenzt die Tiefe; das XML aus
  ZUGFeRD-PDFs holt `extractXmlFromPdf()` mit Größen- und Entpackgrenzen. `src/einvoiceImport.js` liest UBL und CII in
  ein gemeinsames Modell und prüft auf Plausibilität (Rechenregeln, Empfänger, Profile, IBAN).
- **Revisionssicher:** Kundenseitige Rechnungs-PDFs und die Archivfassung sind dasselbe ZUGFeRD-PDF; empfangene
  Originale kommen unverändert per `archive.archiveOriginal()` ins WORM-Archiv (in derselben Transaktion wie die
  Ausgabe). Lieferanten werden über USt-IdNr. oder Namen zugeordnet, nie über die IBAN.
- **Nachweis in der CI:** `npm run validate:einvoice` erzeugt Beispiele (`scripts/einvoice-samples.js`) und prüft sie
  mit dem Mustang-Validator (feste Version, SHA-256) gegen XSD, EN16931- und XRechnung-Schematron sowie PDF/A-3
  (veraPDF). Dateien fremder Erzeuger liegen als Testfälle in `test/fixtures/einvoice/`.

## Konsequenzen

- Keine neuen Laufzeit-Abhängigkeiten; Java wird nur in der CI gebraucht.
- Jede Änderung an Export oder PDF muss durch `npm run validate:einvoice`; neue Fälle kommen in die Beispiele.
- ZUGFeRD-PDFs sind größer und langsamer (~30 KB, ~60 ms) als normale PDFs – auch jede Archivversion.
- Beim Einlesen gibt es nur eine Plausibilitätsprüfung, keine vollständige Schematron-Validierung.
  ZUGFeRD 1.0, verschlüsselte PDFs und Anhänge in der E-Rechnung werden nicht verarbeitet.
- Nur das Profil EN 16931; PEPPOL-Versand und automatischer Empfang (Postfach) sind nicht Teil dieser Entscheidung.
