# Alternative zu sevdesk, Lexware Office, Papierkram und FastBill

Belegbaum passt, wenn du Rechnungen ohne Abo schreiben willst, deine Daten auf deinem eigenen Rechner oder Server liegen sollen und du
dich um diesen selbst kümmerst. Soll das Programm die Umsatzsteuer-Voranmeldung ans Finanzamt schicken, die Umsätze bei der Bank abholen oder
Löhne abrechnen, nimm ein anderes.

Diesen Vergleich schreiben die Entwickler von Belegbaum, also keine neutrale Stelle. Die vier anderen Programme haben wir nicht getestet. Was hier
über sie steht, haben wir am **02.01.2027** auf ihren eigenen Seiten gelesen. Preise und Tarife ändern sich, schau vor der Entscheidung dort nach.

## Was es kostet

Preise im Monat bei monatlicher Zahlung, ohne Umsatzsteuer und ohne Rabatte für neue Kunden.

| Programm | Preis | Kostenlos |
|---|---|---|
| Belegbaum | keine Lizenzkosten, aber Strom oder Miete für den Server und deine Zeit | ja, alle Funktionen |
| [Lexware Office](https://www.lexware.de/preise/) | 7,90 € (S), 12,90 € (M), 21,90 € (L), 32,90 € (XL) | 30 Tage zum Testen |
| [sevdesk](https://sevdesk.de/produktuebersicht/) | 12,90 € (Rechnung), 25,90 € (Buchhaltung), 34,90 € (Buchhaltung Pro) | dauerhaft mit 3 Rechnungen im Monat |
| [Papierkram](https://www.papierkram.de/preise/) | 15,90 € (S), 29,90 € (M), 59,90 € (L) | dauerhaft im Tarif Free |
| [FastBill](https://www.fastbill.com/preise) | 10 € (Solo), 15 € (Plus), 30 € (Pro), 59 € (Premium) | 14 Tage zum Testen |

Bei sevdesk stammen die Preise aus der Produktübersicht vom 03.12.2026. Die [Preisseite](https://sevdesk.de/preise/) nennt je nach Laufzeit
auch niedrigere.

## Was die Programme können

Jede Angabe steht auf der Seite, die oben in der Spalte verlinkt ist. Kommt sie von einer anderen Seite, ist sie selbst verlinkt. „Nicht
gefunden“ heißt: Auf den öffentlichen Seiten des Anbieters stand dazu nichts. Das Programm kann es trotzdem können, frag im Zweifel nach.

| | Belegbaum | [Lexware Office](https://www.lexware.de/preise/) | [sevdesk](https://sevdesk.de/preise/) | [Papierkram](https://www.papierkram.de/preise/) | [FastBill](https://www.fastbill.com/preise) |
|---|---|---|---|---|---|
| Wo es läuft | auf deinem Rechner oder Server | beim Anbieter | beim Anbieter | beim Anbieter | beim Anbieter |
| E-Rechnungen schreiben | XRechnung und ZUGFeRD | XRechnung und ZUGFeRD ab M | XRechnung und ZUGFeRD in allen Tarifen | als XML in allen Tarifen, XRechnung und ZUGFeRD ab S | XRechnung und ZUGFeRD in allen Tarifen |
| Mahnungen | ja, mit Stufen und Gebühren | ab M | Erinnerungen ab Rechnung, Mahnstufen ab Buchhaltung | ab S | alle Tarife |
| Umsätze von der Bank | nur als Datei (CAMT.053 oder CSV) | Abruf in allen Tarifen | Abruf ab Buchhaltung | Abruf ab S | Abruf in allen Tarifen, in Solo für 1 Konto |
| Belege automatisch auslesen | nur E-Rechnungen | alle Tarife | ab Buchhaltung | ab S, mit KI dort für 15 Belege im Monat | alle Tarife |
| Umsatzsteuer-Voranmeldung | Zahlen zum Abtippen bei ELSTER\* | geht ans Finanzamt, ab L | geht ans Finanzamt, ab Buchhaltung | XML-Datei zum Hochladen bei ELSTER, ab S | geht ans Finanzamt, alle Tarife |
| EÜR | Übersicht zum Übertragen\* | ab L | ab Buchhaltung | ab S | alle Tarife, neu („Labs“) |
| Fertige Bilanz | nein | [nein, die erstellt die Steuerkanzlei](https://www.lexware.de/funktionen/jahresabschluss-erstellen/) | [nein, nur die Daten dafür](https://sevdesk.de/produktuebersicht/) | [nein, die erstellt die Steuerkanzlei](https://www.papierkram.de/aktuelles/jahresabschluss-vorbereiten/) | nicht gefunden |
| Lohnabrechnung | nein | gegen Aufpreis | [nein](https://hilfe.sevdesk.de/de/articles/12425656-verbuchung-von-lohn-und-lohnnebenkosten) | nicht gefunden | nicht gefunden |
| Kassenbuch | ja\* | ab L | ab Buchhaltung | alle Tarife | nicht gefunden |
| Handy-App | nein, läuft im Browser des Handys | alle Tarife | [ja, für iOS und Android](https://sevdesk.de/produktuebersicht/) | ab S | zum Scannen von Belegen |
| Schnittstelle für eigene Programme (API) | ja | in XL | in Buchhaltung Pro | ab M (Beta) | alle Tarife |

\* Vorschau, nicht steuerlich geprüft, und erst aktiv, wenn du es einschaltest.

## Wann ein anderes Programm besser passt

- **Du willst die Voranmeldung nicht abtippen.** Lexware Office, sevdesk und FastBill schicken sie ans Finanzamt. Papierkram erzeugt eine
  Datei, die du bei ELSTER hochlädst.
- **Die Umsätze sollen von selbst kommen.** Alle vier rufen Bankkonten ab, je nach Tarif. In Belegbaum
  lädst du den [Kontoauszug als Datei](camt-053-oeffnen.md) hoch.
- **Du hast Angestellte.** Unter den vieren haben wir eine Lohnabrechnung nur bei
  [Lexware Office](https://www.lexware.de/funktionen/lohnabrechnung/) gefunden, als Zusatz.
- **Du fotografierst viele Belege.** Die anderen lesen Belege automatisch aus, je nach Tarif. In Belegbaum tippst du Betrag und Datum
  ein, außer bei E-Rechnungen.
- **Du willst keinen Server pflegen.** Die anderen vier laufen beim Anbieter, du meldest dich nur an. Schreibst du wenige Rechnungen, reicht
  dir vielleicht schon der kostenlose Tarif von sevdesk oder Papierkram.
- **Du brauchst jemanden am Telefon.** [Lexware Office](https://www.lexware.de/preise/) und [sevdesk](https://sevdesk.de/preise/)
  (ab Tarif Rechnung) nennen eine telefonische Hilfe. Fragen zu Belegbaum stellst du
  [auf GitHub](https://github.com/DatLippi/belegbaum/issues), und eine Antwortzeit versprechen wir nicht.

Musst du eine Bilanz aufstellen, zum Beispiel mit einer GmbH, sprich vor der Wahl mit deiner Steuerberatung.

## Wann Belegbaum passt

- Du schreibst Angebote, Rechnungen und E-Rechnungen und willst dafür kein Abo.
- Kundendaten und Belege sollen auf deinem eigenen Gerät liegen.
- Mehrere Leute oder Firmen arbeiten damit. Belegbaum hat keine Tarife und verlangt nichts pro Person oder Firma.
- Um die Steuer kümmert sich deine Steuerberatung, oder du trägst die Zahlen selbst bei ELSTER ein.
- Du kannst mit Docker umgehen oder kennst jemanden, der es kann.
- Du willst den Quellcode lesen oder ändern. Er steht unter der MIT-Lizenz.

## Was du über Belegbaum wissen solltest

- Es ist eine Beta, entwickelt von einer Person mit KI-Werkzeugen und noch nicht im Dauereinsatz erprobt.
- **Ans Finanzamt schickt es nichts.** Bankabruf, Lohnabrechnung, doppelte Buchführung und Bilanz fehlen ebenfalls.
- Die Steuerfunktionen sind eine **Vorschau und nicht steuerlich geprüft**. Ein Testat oder Zertifikat gibt es nicht.
- Einrichtung, Updates und eine Kopie der Sicherung an einem zweiten Ort sind deine Aufgabe.

Zum Ausprobieren brauchst du Docker und einen Rechner: [Schnellstart](../../README.de.md#schnellstart-mit-docker). Für den Alltag richtest du es
auf einem [eigenen Server](../selbst-hosten.md) oder einem [NAS](../nas-coolify.md) ein. Was du vor einer Kündigung sicherst und wie offene
Rechnungen mitkommen, steht unter [Rechnungsprogramm wechseln](rechnungsprogramm-wechseln.md).

## Quellen

Alle Seiten gelesen am 02.01.2027.

- Lexware Office: [Preise und Vergleich der Versionen](https://www.lexware.de/preise/),
  [Jahresabschluss](https://www.lexware.de/funktionen/jahresabschluss-erstellen/),
  [Lohnabrechnung](https://www.lexware.de/funktionen/lohnabrechnung/)
- sevdesk: [Preise](https://sevdesk.de/preise/), [Produktübersicht](https://sevdesk.de/produktuebersicht/),
  [Lohn verbuchen](https://hilfe.sevdesk.de/de/articles/12425656-verbuchung-von-lohn-und-lohnnebenkosten)
- Papierkram: [Preise und Funktionen](https://www.papierkram.de/preise/),
  [Jahresabschluss vorbereiten](https://www.papierkram.de/aktuelles/jahresabschluss-vorbereiten/)
- FastBill: [Preise und Funktionen](https://www.fastbill.com/preise). Die Hilfeseiten ließen sich nicht abrufen.
- Belegbaum: [Funktionen und Grenzen](../../README.de.md#was-belegbaum-kann), geprüft an Version 0.17.0 und dem Quellcode

Lexware Office, sevdesk, Papierkram und FastBill sind Marken ihrer Inhaber. Belegbaum gehört zu keinem dieser Anbieter. Stimmt etwas nicht
mehr, [sag uns Bescheid](https://github.com/DatLippi/belegbaum/issues), dann ändern wir es.
