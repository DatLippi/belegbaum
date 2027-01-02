# Rechnungsprogramm wechseln, ohne offene Rechnungen zu verlieren

Kündige erst, wenn du drei Dinge auf deinem eigenen Rechner hast: alle Rechnungen und Belege als Dateien, die Kundenliste und
eine Liste der Rechnungen, auf der steht, was noch offen ist. Mit den beiden Listen ziehst du um. Die Dateien musst
du aufbewahren, auch wenn du sie im neuen Programm nicht brauchst.

Du weißt noch nicht, wohin? Der [Vergleich von fünf Rechnungsprogrammen](rechnungsprogramme-vergleich.md) zeigt Preise, Funktionen und was
Belegbaum fehlt.

## Vor der Kündigung sichern

| Was | Format | Wofür |
|---|---|---|
| Ausgangsrechnungen und Gutschriften | PDF, bei E-Rechnungen auch die XML-Datei | Aufbewahrung |
| Belege zu deinen Ausgaben | so, wie du sie bekommen hast | Aufbewahrung |
| Liste aller Rechnungen mit Nummer, Kunde, Datum, Fälligkeit, Netto, Steuer, Brutto und bezahltem Betrag | CSV | Umzug |
| Kunden und Artikel | CSV | Umzug |
| Buchungen, falls du im Programm auch gebucht hast | DATEV oder CSV | Steuerberatung, Prüfung |

Öffne danach ein paar Dateien aus verschiedenen Jahren. Schreib dir außerdem auf, wie viel laut altem Programm insgesamt offen
ist. An dieser Summe erkennst du später, ob der Umzug geklappt hat.

### Wie lange du alles aufbewahrst

| Unterlagen | Frist |
|---|---|
| Rechnungen und andere Buchungsbelege | 8 Jahre |
| Bücher, Aufzeichnungen, Jahresabschlüsse | 10 Jahre |
| Geschäftsbriefe, etwa Angebote und Auftragsbestätigungen | 6 Jahre |

Die Frist beginnt am Ende des Kalenderjahres. Eine Rechnung aus dem Dezember 2026 bewahrst du also bis Ende 2034 auf, und
länger, falls die Steuer für das Jahr dann noch nicht endgültig feststeht. Die acht Jahre gelten seit 2025, vorher waren es zehn.

Bei einer Betriebsprüfung kann das Finanzamt auch Einsicht in das alte Programm verlangen. Erst wenn nach dem Jahr des Wechsels fünf weitere
Kalenderjahre vorbei sind, genügt ein Datenträger, dessen Daten sich maschinell auswerten lassen. Bei einem Wechsel 2026 ist das ab 2032
so. Frag den Anbieter deshalb vor der Kündigung, ob und wie lange du dich danach noch anmelden kannst, und besprich mit deiner
Steuerberatung, ob dein Export reicht.

## So kommst du an die Daten

Diese drei Wege stehen in der öffentlichen Hilfe der Anbieter. Ausprobiert haben wir sie nicht, und Menüs ändern sich.

- **Lexware Office:** Unter **Einstellungen → Export → Weitere Exporte** gibt es die Belege als Dateien und eine CSV-Liste
  der Ausgangsbelege. Kontakte und Artikel exportierst du auf ihren eigenen Seiten über das Drei-Punkte-Menü. Nach der
  Kündigung kannst du dich laut Hilfe noch 10 Jahre lang anmelden und Belege herunterladen.
- **Papierkram:** **Einstellungen → Export** liefert ein ZIP mit CSV-Dateien und PDFs, immer für ein Jahr. Für mehrere Jahre
  startest du mehrere Exporte. Jeder steht sieben Tage zum Herunterladen bereit.
- **sevdesk:** Unter **Steuern → Mein Steuerberater** wählst du den Datei-Export. Im ZIP liegen Belegbilder, Kontakte und ein
  Buchungsstapel mit Rechnungsnummer, Name und Beträgen. Eine Spalte für den bezahlten Betrag nennt die Hilfe nicht. Die
  trägst du vor dem Umzug in der Tabelle nach.

Bei einem anderen Programm suchst du in dessen Hilfe nach „Export“ oder „Datenexport“.

## Umziehen nach Belegbaum

[Belegbaum](../../README.de.md) ist ein kostenloses, quelloffenes Rechnungsprogramm, das auf deinem Rechner oder Server läuft.
Es ist noch eine Beta. Probier den Umzug zuerst mit einer Kopie deiner Listen in einer Testfirma aus.

Alles Folgende findest du unter **Einstellungen → Import**. Jede Karte dort hat einen Knopf **Vorlage herunterladen**, der dir zeigt, welche
Spalten Belegbaum kennt. Deine Spalten dürfen anders heißen, du ordnest sie nach dem Hochladen zu.

### 1. Kunden und Artikel

1. Wähl bei „Kunden importieren“ deine Kundenliste aus und sieh die Zuordnung der Spalten durch.
2. Klick auf **Prüfen (Trockenlauf)**. Belegbaum sagt dir, wie viele Kunden es anlegen würde, und speichert noch nichts.
3. Klick auf **Importieren**.
4. Mach dasselbe mit den Artikeln bei „Produkte importieren“. Fehlt dort der Steuersatz, setzt Belegbaum 19 % ein.

Die Kunden müssen vor den Rechnungen da sein und genauso geschrieben werden. „Café Morgenrot“ und „Cafe Morgenrot GmbH“ sind für
Belegbaum zwei verschiedene Kunden.

### 2. Rechnungen mit ihrer alten Nummer

Nimm dafür „**Altbelege** importieren“, nicht „Rechnungen importieren“. Der gewöhnliche Import legt Entwürfe mit neuen Nummern
an. Würdest du die verschicken, hättest du dieselbe Leistung zweimal berechnet.

Jede Rechnung braucht Nummer, Kunde, Datum, Beträge und eine Angabe zur Zahlung: „Bezahlt“, „Offen“ oder „Status“. Bei den
Beträgen genügen Netto und Brutto oder einer davon mit dem Steuersatz. Hat eine Rechnung zwei Steuersätze, bekommt sie für jeden
eine eigene Zeile mit derselben Nummer. Nimm auch die Fälligkeit mit, denn ohne sie mahnt Belegbaum eine offene Rechnung nicht.

<img src="../media/anleitungen/umstieg-altbelege.png" alt="Altbelege prüfen: zugeordnete Spalten, darunter Rechnungssumme, bezahlt und offen" width="360">

Vergleich nach dem Trockenlauf den offenen Betrag mit der Summe, die du dir aufgeschrieben hast. Weicht er ab, fehlt meist eine
Rechnung oder ein Zahlungsstand. Zeilen mit Fehlern und ausgelassene Rechnungen nennt Belegbaum einzeln.
Erst wenn die Summe stimmt, klickst du auf **Importieren**.

Danach stehen die Rechnungen mit Originalnummer in der Liste. Offene buchst du als bezahlt, gleichst sie mit dem
[Kontoauszug](camt-053-oeffnen.md) ab oder mahnst sie.

![Rechnungsliste nach dem Umzug: alte Nummern, eine bezahlte, eine teilbezahlte und zwei offene Rechnungen](../media/anleitungen/umstieg-rechnungen.png)

### 3. Neue Rechnungen weiterzählen

Jede Rechnungsnummer darf es nur einmal geben. War deine letzte `RE-2026-0145`, stellst du unter **Einstellungen → Firma &
Nummern → Nummernkreise** die nächste Nummer auf 146 und speicherst. Sieht deine Nummer anders aus, änderst du das
Präfix gleich daneben und den Aufbau unter **Nummern-Vorlagen**. Ab diesem Moment schreibst du im alten Programm keine Rechnung mehr, sonst vergeben beide dieselbe Nummer.

## Was nicht mitkommt

- **Die Rechnung selbst.** Belegbaum übernimmt Beträge, aber keine Positionen. Für alte Rechnungen gibt es deshalb kein PDF. Das
  Original ist die Datei, die du gesichert hast.
- **Gutschriften, Entwürfe und stornierte Rechnungen.**
- **Der Tag früherer Zahlungen.** Belegbaum kennt nur den Betrag, der schon bezahlt war.
- **Bisherige Mahnungen.** Die Mahnstufen beginnen von vorn, und ihre Fristen zählen frühestens ab dem Tag des Umzugs.
- **Umsatz und Umsatzsteuer der alten Rechnungen.** Die gehören ins alte Programm. Geht nach dem Umzug Geld auf eine alte Rechnung
  ein, zählt die Zahlung in Belegbaum. Im Monat des Wechsels brauchst du die Zahlen aus beiden Programmen.

Am einfachsten wechselst du zum Monatsanfang, wenn der Vormonat im alten Programm fertig ist. Wie Belegbaum alte Rechnungen steuerlich
behandelt, ist eine **Vorschau und nicht steuerlich geprüft**. Besprich den Wechsel mit deiner Steuerberatung, vor allem, wenn du
dabei auch zwischen Soll- und Ist-Versteuerung wechselst.

Hast du dich vertan, öffne die Rechnung und wähl **Weitere → Übernahme zurücknehmen**. Das geht, solange du in Belegbaum noch
nichts dazu gebucht hast. Alle Einzelheiten stehen im [Tutorial](../tutorial.md#umstieg-aus-einem-anderen-programm).

## Quellen

Gelesen am 30.12.2026.

- [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html): Fristen und ihr Beginn in Absatz 3 und 4, Wechsel des Programms in
  Absatz 6
- [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html): acht Jahre für Rechnungen
- [Art. 97 § 19a EGAO](https://www.gesetze-im-internet.de/aoeg_1977/art_97__19a.html): ab wann die acht Jahre gelten
- [§ 14 Abs. 4 Nr. 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html): einmalige, fortlaufende Rechnungsnummer
- Lexware Office: [Weitere Exporte](https://help.lexware.de/de-form/articles/548298-weitere-exporte-listen-belege-und-konten-aus-lexware-office-exportieren),
  [Kontakte und Artikel](https://help.lexware.de/de-form/articles/662043-accountwechsel-mit-deinen-daten-in-einen-neuen-lexware-office-account-umziehen)
- Papierkram: [Datenexport](https://www.papierkram.de/hilfe/datenexport/)
- sevdesk: [Export](https://hilfe.sevdesk.de/de/articles/9373838-export)
