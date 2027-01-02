# CAMT.053 öffnen: Kontoauszug lesen und Zahlungen den Rechnungen zuordnen

Eine CAMT.053-Datei ist ein Kontoauszug für Programme. Ein Doppelklick zeigt dir nur Code, denn die Datei ist in XML
geschrieben. Willst du den Auszug bloß lesen, nimm das PDF deiner Bank. Die CAMT-Datei lohnt sich, wenn ein Programm deine
Zahlungseingänge mit den offenen Rechnungen vergleichen soll.

## Was in der Datei steht

Jede Buchung hat feste Felder. Gekürzt und mit erfundenen Daten sieht eine so aus:

```xml
<Ntry>
  <Amt Ccy="EUR">809.20</Amt>
  <CdtDbtInd>CRDT</CdtDbtInd>
  <BookgDt><Dt>2026-12-29</Dt></BookgDt>
  <NtryDtls><TxDtls>
    <RltdPties><Dbtr><Pty><Nm>Bäckerei Sonnenschein</Nm></Pty></Dbtr></RltdPties>
    <RmtInf><Ustrd>Rechnung RE-2026-0004 vielen Dank</Ustrd></RmtInf>
  </TxDtls></NtryDtls>
</Ntry>
```

| Feld | Bedeutung |
|---|---|
| `Amt` | Betrag und Währung |
| `CdtDbtInd` | `CRDT` ist ein Eingang, `DBIT` ein Ausgang |
| `BookgDt` | Buchungstag |
| `Dbtr` | wer gezahlt hat |
| `Ustrd` | Verwendungszweck |

Verwandte Bezeichnungen, auf die du im Onlinebanking stoßen kannst:

- **CAMT.052** enthält die Umsätze des laufenden Tages, auch vorgemerkte. Der Aufbau ist fast gleich.
- **CAMT V8** oder `camt.053.001.08` ist die Version, die in Deutschland seit November 2025 Standard ist. Davor war es V2.
- **MT940** ist das ältere Format. Seit dem 23. November 2025 gehört es nicht mehr zum Standard der Deutschen
  Kreditwirtschaft. Einzelne Banken können es trotzdem noch anbieten.
- **CSV-CAMT** ist trotz des Namens eine CSV-Datei, also eine Tabelle.

## So bekommst du die Datei von deiner Bank

1. Öffne im Onlinebanking die Umsätze deines Kontos und wähl den Zeitraum.
2. Such nach „Export“ oder „Exportieren“ und nimm **CAMT**, bei mehreren Versionen V8. Manche Banken schreiben
   „XML-Kontoauszug“.
3. Kommt ein ZIP-Archiv an, entpacke es. Darin können mehrere Dateien liegen. Bei Sparkassen sind gebuchte und
   vorgemerkte Umsätze getrennt; du brauchst die gebuchten.

Die Menüs heißen bei jeder Bank etwas anders. Findest du CAMT nicht, frag deine Bank, ob sie es für dein Konto freischalten
kann. Bis dahin geht es auch mit CSV.

Gib die Datei nicht irgendeinem Online-Umwandler. Darin stehen Namen, Kontonummern und Beträge deiner Kunden.

## Zahlungen in Belegbaum zuordnen

[Belegbaum](../../README.de.md) ist ein kostenloses, quelloffenes Rechnungsprogramm, das auf deinem Rechner oder Server
läuft. Deine Rechnungen müssen darin stehen, damit es etwas zuordnen kann.

1. Öffne **Finanzen → Bankabgleich** und klick auf **Umsätze importieren**.
2. Wähl die XML-Datei. Belegbaum zeigt dir Anzahl und Summen, bevor es etwas speichert. Vergleich sie mit deinem Auszug
   und klick auf **Importieren**. Bei mehreren Dateien machst du das für jede einzeln.
3. Klick auf **Vorschläge prüfen**. Zu jedem Eingang, für den Belegbaum eine Rechnung findet, steht der Grund dabei.
4. Sieh die Haken durch und bestätige. Erst dann bucht Belegbaum die Zahlungen.

![Vorschläge prüfen: drei Zahlungseingänge mit passender Rechnung und Grund, zwei davon angehakt](../media/tutorial/09-bankabgleich.png)

Im Bild (Demo-Daten) sind zwei Zahlungen angehakt, weil Betrag und Kunde eindeutig zu einer Rechnung passen. Die dritte ist
eine Teilzahlung. Die hakst du selbst an, wenn sie stimmt.

Was ohne Vorschlag bleibt, ordnest du in der Liste mit **Zuordnen** von Hand zu. Zahlt jemand unter anderem Namen, etwa die
Inhaberin statt der Firma, merkt sich Belegbaum das für die nächste Zahlung.

Liest du denselben Zeitraum noch einmal ein, lässt Belegbaum bekannte Umsätze aus und listet sie auf.

### Was nicht geht

- **Kein direkter Bankzugriff.** Belegbaum ruft dein Konto nicht ab. Du lädst die Datei selbst herunter.
- **Eine Zahlung, eine Rechnung.** Überweist ein Kunde mehrere Rechnungen in einer Summe, trag die Zahlungen von Hand ein
  und setz den Umsatz auf „Ignorieren“.
- **Kein ZIP und kein MT940.** Entpacke das ZIP vorher. Hast du nur MT940, exportier stattdessen CAMT oder CSV.
- **Nur gebuchte Umsätze in der Währung deiner Firma.** Vorgemerkte und fremde Währungen lässt Belegbaum aus und sagt es dir.

Belegbaum ist noch eine Beta. Den Import testen wir mit nachgebauten Dateien, nicht mit Auszügen jeder Bank. Vergleich
deshalb beim ersten Mal die Summen besonders genau. Bleibt eine Rechnung offen, hilft
[Kunde zahlt Rechnung nicht](unbezahlte-rechnung.md). Mehr Einzelheiten, auch zu CSV, stehen im
[Tutorial](../tutorial.md#kontoauszüge-im-einzelnen).

## Quellen

Gelesen am 29.12.2026.

- [Format LifeCycle der Deutschen Kreditwirtschaft](https://www.ebics.de/de/datenformate/format-lifecycle), Abschnitt
  „LifeCycle Elektronische Umsatzinformationen“: CAMT als einziger Standard, Version 08, Ende von MT940
- [Datenformate, Anlage 3 des DFÜ-Abkommens](https://www.ebics.de/de/datenformate), gültig seit 15.11.2026: Dort ist der
  Aufbau von CAMT.052 und CAMT.053 in Kapitel 7 festgelegt.
- [Hilfe zu Umsätzen der Sparkasse Göttingen](https://www.spk-goettingen.de/de/home/onlinebanking/umsaetze/umsaetze.html?lightbox=%2Fde%2Fhome%2Fonlinebanking%2Fumsaetze%2Fumsaetze%2Fglossar-umsaetze):
  Exportformate, ZIP-Datei, gebuchte und vorgemerkte Umsätze getrennt
