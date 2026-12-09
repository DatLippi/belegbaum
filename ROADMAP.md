# Roadmap

Offene Punkte für Belegbaum. Die Reihenfolge ist eine Empfehlung, keine Zusage. Vorschläge und Mitarbeit sind
willkommen, siehe [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Abnahmen

- **Online-Zahlungen:** Stripe und PayPal mit echten Sandbox-Zugängen durchspielen und das Ergebnis festhalten
  ([`docs/zahlungen.md`](docs/zahlungen.md)). Bis dahin gilt die Anbindung als experimentell.
- **Anzahlungsrechnungen:** steuerliche Darstellung von einer Steuerberatung prüfen lassen; danach XRechnung mit
  `PrepaidAmount` (BT-113) statt Abzugspositionen erwägen.
- **Produktivbetrieb:** Erfahrungen aus einem echten Einsatz sammeln, insbesondere zu Backup, Restore und Updates.

## E-Rechnung

- Volle Schematron-Prüfung beim Einlesen empfangener E-Rechnungen.
- Weitere ZUGFeRD-Profile (XRECHNUNG, EXTENDED) und mehrere Verweise auf Vorrechnungen.
- OAuth2 für das E-Rechnungs-Postfach (große Mail-Anbieter verlangen sonst ein App-Passwort).
- PEPPOL-Anbindung (braucht einen Zugangspunkt).

## Funktionen

- **Import von Altbeständen mit Originalnummer und Status.** Heute kommen importierte Rechnungen als Entwurf mit neuer
  Nummer. Vorher klären, wie solche Belege in DATEV-Export, Umsatzsteuer-Auswertung, Nummernkreis und Archiv zählen,
  damit nichts doppelt gebucht wird (etwa als eigene Belegart nur für Kundensaldo und Mahnwesen).
- Spaltenzuordnung beim CSV-Import in der Oberfläche; Import von Positionen mit Produktbezug.
- Rechte je Datensatz (etwa nur eigene Projekte oder Aufgaben).
- Weitere Zahlungsanbieter (zum Beispiel Mollie) und Bank-Anbindung statt CSV-Import.
- Eigene Schriften und Layouts für PDFs je Firma; eigene Domain und eigenes CSS für das Kundenportal.
- Weitere Sprachen, auch eine Sprache mit Schrift von rechts nach links.
- Zeitzone je Firma statt je Instanz.

## Sicherheit und GoBD

- Laufende Härtung nach Befunden und Meldungen ([`SECURITY.md`](SECURITY.md)).
- Externe Verankerung der Hash-Kette, etwa regelmäßig exportierte Ketten-Hashes oder ein Zeitstempeldienst, damit
  auch ein Datenbank-Administrator sie nicht unbemerkt neu schreiben kann.

## Betrieb und Skalierung

- Hintergrundjobs in einer Warteschlange mit eigenem Worker statt im Serverprozess.
- Gemeinsamer Zustand für Rate-Limits und Wartungsmodus, damit mehrere Instanzen nebeneinander laufen können.
- Schnellere Suche für große Datenbestände (vorher messen, siehe [`docs/betrieb.md`](docs/betrieb.md#last--und-performancetest)).
- Release-Linien mit Changelog.

## Begleit-App

Eine Begleit-App für Mobilgeräte ist in Arbeit; sie ist nicht Teil dieses Repositorys. Die Schnittstellen dafür
(App-Anmeldung, Konfliktprüfung und Abgleich, Push) sind in ADR-0010 bis ADR-0012 beschrieben.
