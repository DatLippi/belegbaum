# E-Rechnung ohne Abo: was ab 2027 gilt und was du brauchst

Für E-Rechnungen brauchst du kein Abo. Zum Empfangen genügt ein E-Mail-Postfach, zum Schreiben ein Programm, das
XRechnung oder ZUGFeRD erzeugt. Solche Programme gibt es auch kostenlos; Belegbaum ist eines davon.

## Ab wann du E-Rechnungen schreiben musst

Die Pflicht betrifft Rechnungen zwischen Unternehmen in Deutschland. Entscheidend ist, wann du die Leistung erbracht hast.

| Leistung erbracht | Dein Umsatz im Vorjahr | Papier oder einfaches PDF noch erlaubt? |
|---|---|---|
| bis 31.12.2026 | egal | ja, wenn die Rechnung bis 30.06.2027 beim Kunden ist |
| 2027 | bis 800.000 € | ja, wenn die Rechnung bis 31.12.2027 beim Kunden ist |
| 2027 | über 800.000 € | nein |
| ab 2028 | egal | nein |

Für 2027 zählt also dein Umsatz aus 2026. Ein einfaches PDF darfst du nur schicken, wenn der Kunde damit einverstanden
ist. Papier geht in der Übergangszeit immer.

Auch danach brauchst du keine E-Rechnung für:

- Privatkunden
- Rechnungen bis 250 € brutto
- Leistungen, die du als [Kleinunternehmer](e-rechnung-kleinunternehmer.md) erbringst
- viele steuerfreie Umsätze, etwa die Vermietung von Wohnungen

Für Rechnungen an Behörden gelten eigene Regeln. Der Bund verlangt E-Rechnungen schon seit 2020.

## Empfangen musst du sie schon jetzt

Seit dem 1. Januar 2025 muss jedes Unternehmen in Deutschland E-Rechnungen annehmen können, auch ein sehr kleines. Was du
mit der Datei machst, steht unter [XRechnung öffnen](xrechnung-oeffnen.md).

## XRechnung oder ZUGFeRD?

Beide Formate erfüllen die Vorgaben.

- **ZUGFeRD** ist ein PDF, in dem die Rechnungsdaten zusätzlich als XML stecken. Dein Kunde kann es wie bisher öffnen.
  Das ist für die meisten Geschäftskunden der einfachste Weg. ZUGFeRD gilt ab Version 2.0.1, aber nicht in den Profilen
  MINIMUM und BASIC-WL.
- **XRechnung** ist eine reine XML-Datei. Behörden verlangen meist dieses Format und dazu ihre Leitweg-ID.

Weichen PDF und XML in einer ZUGFeRD-Datei voneinander ab, gilt das XML.

## So geht es mit Belegbaum

Belegbaum ist kostenlos und quelloffen (MIT-Lizenz). Es läuft auf deinem Rechner oder deinem Server, und deine Daten bleiben
dort. Dafür kümmerst du dich selbst um Einrichtung, Updates und Sicherungen. Ein gemieteter Server kostet extra.

1. Richte Belegbaum ein: [zum Ausprobieren mit Docker](../../README.de.md#schnellstart-mit-docker) oder
   [auf einem eigenen Server](../selbst-hosten.md).
2. Trag unter **Einstellungen → Firma & Nummern** Anschrift, E-Mail, Telefon und deine USt-IdNr. oder Steuernummer ein.
   Die Bankverbindung kommt unter **Zahlungen & Bank** dazu.
3. Bei neuen Firmen ist auf derselben Seite im Abschnitt **E-Rechnung** „Rechnungs-PDFs als ZUGFeRD / Factur-X erzeugen“
   schon eingeschaltet. Nutzt du Belegbaum seit 2026 oder länger, schalte es dort ein.
4. Leg den Kunden mit Anschrift und E-Mail-Adresse an, schreib die Rechnung und klick auf **Ausstellen**.
5. Der Knopf heißt jetzt **PDF (ZUGFeRD)**. Eine XRechnung bekommst du unter **Weitere → XRechnung (XML)**. Beide Dateien
   kannst du deinem Kunden per E-Mail schicken.

Fehlt eine Pflichtangabe, nennt Belegbaum sie. Bei ZUGFeRD entsteht dann nur ein normales PDF, also achte auf den Hinweis
über den Beträgen.

Belegbaum ist noch eine Beta und nicht im Dauereinsatz erprobt. Es ist nicht an PEPPOL angeschlossen, und es gibt weder
eine Zertifizierung noch eine Garantie, dass deine Rechnungen alle Vorschriften erfüllen. Bei jeder Änderung am Programm
prüfen wir Beispielrechnungen gegen die offiziellen Regeln für E-Rechnungen.

## Aufbewahren

Rechnungen musst du acht Jahre aufbewahren, gerechnet ab dem Ende des Jahres, in dem sie ausgestellt wurden. Bei einer
E-Rechnung zählt der XML-Teil: Er muss unverändert erhalten bleiben. Ein Ausdruck reicht nicht.

## Quellen

Gelesen am 28.12.2026. Diese Anleitung ist keine Steuerberatung.

- [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html),
  [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html) und
  [§ 27 Abs. 38 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html) (Übergangsfristen)
- [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html) (Rechnungen bis 250 €)
- [Fragen und Antworten des Bundesfinanzministeriums](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html),
  Stand 30.11.2026. Die Frist 30.06.2027 steht dort unter Frage 11.
