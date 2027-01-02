# Nach dem Update: geänderte Zahlen prüfen

Seit Version 0.9.0 sind einige Rechenfehler behoben worden. Nach einem Update können deshalb auch Zahlen für vergangene Monate und Jahre
anders aussehen. Belegbaum sucht in deinen Daten nach den Belegen, die davon betroffen sind, und nennt sie unter **Nach dem Update prüfen**.
Der Hinweis darauf steht im Dashboard, solange noch Punkte offen sind. Später kommst du unter **Berichte** ganz unten wieder hin.

Hast du Belegbaum schon vor 0.17.0 benutzt, prüf außerdem deine [eingetippten Beträge](#eingetippte-beträge-vor-0170). Ob sie falsch gespeichert
sind, erkennt Belegbaum nicht.

Siehst du keinen Hinweis, ist keiner deiner Belege von einem erkennbaren Fehler betroffen. Das gilt auch, wenn du erst mit einer neueren Version
angefangen hast.

Belegbaum ändert dabei nichts von selbst. Belege, Archiv, Hash-Kette und gesperrte Zeiträume bleiben, wie sie sind. Auch „Als erledigt abhaken“ blendet
nur den Hinweis aus.

## So gehst du vor

1. Mach die Punkte unter „Zahlen für Finanzamt und Steuerberatung“ zuerst.
2. Vergleich die genannten Belege und Zeiträume mit dem, was du abgegeben hast. Ob eine Voranmeldung berichtigt werden muss, klärst du mit
   deiner Steuerberatung.
3. Korrigier, was noch falsch gespeichert ist. Was zu tun ist, steht bei jedem Punkt.
4. Hak den Punkt ab. Du kannst ihn jederzeit wieder öffnen.

Du siehst nur Punkte zu Bereichen, für die du das Leserecht hast. Zum Abhaken brauchst du das Schreibrecht für Berichte.

## Was Belegbaum erkennt

„Behoben in“ nennt die Version mit der Korrektur. Geprüft werden nur Belege aus der Zeit, bevor deine Installation diese Version bekam. In der ersten
Spalte steht der Name des Punkts in der Schnittstelle (`GET /api/reports/update-review`).

| Punkt | Behoben in | Fehler | Woran Belegbaum die Belege erkennt |
| --- | --- | --- | --- |
| `vat_discount` | 0.10.0 | Bericht „Umsatzsteuer“ ohne den Rabatt auf die Rechnung | ausgestellte Rechnungen mit Gesamtrabatt |
| `datev_old` | 0.10.0 | DATEV-Datei mit Entwürfen, falschen Konten und Vorzeichen | gar nicht; der Punkt erscheint, sobald es Rechnungen oder Ausgaben aus dieser Zeit gibt |
| `fee_discounted` | 0.10.0 | Rabatt auch auf die Mahngebühr | Gebührenzeile, auf die der Rabatt wirkt |
| `deposit_tax_mode` | 0.10.0 | Abschlag und Schlussrechnung mit verschiedener Steuerart | Vergleich der beiden Rechnungen |
| `credit_tax_mode` | 0.10.0 | Gutschrift mit anderer Steuerart als ihre Rechnung | Vergleich der beiden Belege |
| `payment_on_credit` | 0.11.0 | Kundenzahlung auf einer Gutschrift | alle Zahlungen auf Gutschriften, auch echte Rückzahlungen |
| `credit_notes` | 0.12.0 | Gutschriften dazugezählt statt abgezogen | ausgestellte Gutschriften |
| `dunned_despite_credit` | 0.12.0 | Mahnung über den vollen Betrag trotz Gutschrift | Mahnung, die jünger ist als die Gutschrift |
| `not_sales` | 0.12.0 | Entwürfe und Proforma-Rechnungen als Umsatz | Art und Status der Rechnung |
| `foreign_client_sums` | 0.12.0 | Kundensummen ohne Umrechnung | Rechnungen mit Wechselkurs |
| `currency_changed` | 0.12.0 | alter Wechselkurs nach einem Währungswechsel | frühere Fassungen der Rechnung im Archiv |
| `deposit_fee` | 0.12.0 | Mahngebühr des Abschlags von der Schlussrechnung abgezogen | abgezogener Betrag ist höher als der Abschlag |
| `datev_fee_account` | 0.12.0 | Mahngebühr auf dem Erlöskonto einer steuerfreien Rechnung | steuerfreie Rechnungen mit Mahngebühr |
| `bank_twice` | 0.12.0 | Kontoauszug doppelt importiert | gleiche Angaben aus zwei Importen; zwei echte Buchungen sehen genauso aus |
| `bank_payment_deleted` | 0.12.0 | Umsatz bleibt nach dem Löschen der Zahlung „zugeordnet“ | die Zahlung gibt es nicht mehr |
| `bank_wrong_invoice` | 0.12.0 | Bankabgleich nahm RE-1 statt RE-10 oder die älteste von mehreren | Rechnungsnummer und Verwendungszweck, gleiche Beträge beim selben Kunden |
| `bank_amount` | 0.12.0 | `1,234.56` als 1,23 gelesen | die gespeicherte Zeile der Datei |
| `bank_date` | 0.12.0 | unlesbares Datum durch den Tag des Imports ersetzt | das Datum kommt in der gespeicherten Zeile nicht vor |
| `csv_amounts` | 0.12.0 | dasselbe beim Import von Ausgaben, Produkten und anderen Daten | gar nicht; der Punkt erscheint nach jedem solchen Import |
| `cash_refunds` | 0.13.0 | bar ausgezahlte Gutschriften als Einnahme im Kassenbuch | Kasseneinträge zu Gutschriften |
| `receipt_month` | 0.13.0 | Zahlungen im falschen Monat in Dashboard und Gewinn & Verlust | Monat von Rechnung, Zahlung und Erfassung verschieden |
| `detached_payment` | 0.13.0 | Zahlung vom Beleg gelöst und dadurch falsch gezählt | Archiv und Protokoll des früheren Belegs |
| `payment_without_invoice` | 0.13.0 | Zahlungen ohne Rechnung fehlten | Zahlungen ohne Rechnung |
| `recurring_day` | 0.13.1 | Vorlagen zum Monatsende auf den Monatsanfang gerutscht | Starttag und nächster Termin der Vorlage |
| `timer_day` | 0.13.1 | Zeiteintrag nach Mitternacht am Vortag | Zeitpunkt des Stopps und Dauer |
| `rate_missing` | 0.14.0 | Fremdwährung ohne Kurs 1:1 gezählt | Kurs oder umgerechneter Betrag fehlt |
| `cancelled_paid` | 0.14.0 | Geld auf stornierten Rechnungen fehlte | stornierte Rechnungen mit Zahlung |
| `proforma_paid` | 0.14.0 | Umsatzsteuer aus Zahlungen auf Proforma-Rechnungen in der EÜR | Proforma-Rechnungen mit Zahlung |
| `overpaid` | 0.14.0 | Rückzahlung nach einer verringerten Rechnung fehlte | bezahlter Betrag höher als die Rechnung |
| `lost_rest` | 0.14.0 | Rest einer zu hohen Zahlung weggefallen | Protokoll nennt mehr Geld, als erfasst wurde |
| `rounding` | 0.14.0 | Umsatzsteuer erst über alle Sätze gerundet | Nachrechnen der Rechnungen mit mehreren Steuersätzen |
| `foreign_cents` | 0.14.0 | Fremdwährung je Bericht verschieden gerundet | Rechnungen mit Kurs, bei denen Cent übrig bleiben können |
| `fee_split` | 0.14.0 | Teilzahlung nach einer Mahngebühr anders aufgeteilt (EÜR) | Rechnungen mit Mahngebühr und Teilzahlung |
| `fee_cash_discount` | 0.14.0 | Skonto minderte auch die Mahngebühr | Rechnungen mit Mahngebühr und Skonto |
| `fee_lines` | 0.14.0 | Mahngebühr veränderte andere Zeilen | Fassungen der Rechnung im Archiv vor und nach der Mahnung |
| `einvoice_return` | 0.14.0 | E-Rechnung mit Rabatt und Rückgabe wich vom PDF ab | Rabatt und negative Zeilen mit eigenem Steuersatz |
| `deposit_refund` | 0.14.0 | zurückgezahlter steuerfreier Abschlag in der Voranmeldung abgezogen | bezahlte Gutschriften zu steuerfreien Abschlägen ohne Schlussrechnung |
| `builder_refunds` | 0.14.0 | eigene Auswertungen zählten Rückzahlungen dazu | ausgezahlte Gutschriften, wenn es gespeicherte Auswertungen über Zahlungen gibt |
| `fee_not_received` | 0.15.0 | Mahngebühr für eine Mahnung, die ohne Mailserver nur simuliert war | Mahnung im Status „simuliert“ mit Gebühr |
| `stock_not_returned` | 0.16.0 | Bestand nach gelöschten Entwürfen und stornierten Rechnungen nicht zurückgebucht | stornierte Belege mit Artikeln und gelöschte Entwürfe im Archiv; genannt werden die Produkte mit der Abweichung, bis du ihren Bestand änderst |
| `deposit_credited` | 0.18.0 | Anzahlung trotz Gutschrift ganz von der Schlussrechnung abgezogen | abgezogener Betrag ist höher als die Anzahlung ohne den gutgeschriebenen Teil; genannt wird die Schlussrechnung, auch als Entwurf |
| `interest_on_fee` | 0.18.0 | Verzugszinsen auch auf die Mahngebühr berechnet | Mahnung mit Zinsen nach einer früheren Mahnung mit Gebühr |
| `asset_deposit_refund` | 0.18.0 | erstattete Anzahlung für eine verkaufte Anlage in der EÜR bei den normalen Einnahmen abgezogen | bezahlte Gutschriften zu Anzahlungen, deren Schlussrechnung im Anlagenverzeichnis als Verkauf steht |
| `unit_price` | 0.19.0 | Einzelpreis mit mehr als zwei Nachkommastellen gerundet gespeichert; Gutschriften und Rechnungen aus Angeboten rechneten damit neu | Menge × Einzelpreis ergibt nicht den Betrag der Zeile, oder dieselbe Zeile hat im Folgebeleg einen anderen Betrag |
| `credit_refund` | 0.19.0 | Gutschrift auf eine bezahlte Rechnung minderte die Voranmeldung (Soll-Versteuerung) schon vor der Rückzahlung | Gutschriften, deren Rückzahlung in einen anderen Monat fällt oder noch fehlt |

Punkte zu Kassenbuch, EÜR und Voranmeldung erscheinen nur, wenn die Funktion eingeschaltet ist.

## Eingetippte Beträge vor 0.17.0

Bis Version 0.16.0 hing es von der Sprache des Browsers ab, wie Belegbaum eine eingetippte Zahl las. Die Sprache von Belegbaum selbst spielte
keine Rolle. War die Zahl falsch gelesen, kam keine Meldung.

| Eingetippt | Browser | Gespeichert |
| --- | --- | --- |
| `450,50` | auf Englisch eingestellt | 45.050,00 |
| `12,5` | auf Englisch eingestellt | 125,00 |
| `1.234,56` | auf Englisch oder Deutsch eingestellt | 1,23 |

Nachgestellt haben wir das in Chromium; andere Browser können abweichen.
Der dritte Fall trifft vor allem die Positionen von Rechnungen, Angeboten und wiederkehrenden Vorlagen. Beim Erfassen von Zahlungen, Ausgaben und
Produkten hat der Browser eine solche Zahl abgelehnt. Nicht betroffen sind Beträge aus Importen und aus der Schnittstelle.

**Belegbaum kann diese Beträge nicht erkennen.** Gespeichert ist nur die falsche Zahl, und 45.050 € kann auch ein echter Preis sein. Deshalb
erscheint dazu kein Hinweis im Programm.

So prüfst du sie:

1. Hat jemand mit einem englischen Browser gearbeitet oder Tausenderpunkte getippt? Wenn nicht, bist du fertig.
2. Sieh Rechnungen, Angebote, Ausgaben und Zahlungen nach Beträgen durch, die hundertmal (bei einer Nachkommastelle zehnmal) zu hoch sind oder nur
   wenige Euro betragen. Vergleich Ausgaben mit dem Beleg und Zahlungen mit dem Kontoauszug.
3. Prüf auch, woraus neue Belege entstehen: Produktpreise, Stundensätze, Kundenpreise, Mahngebühren und wiederkehrende Vorlagen. Dasselbe gilt für
   Mengen, Steuersätze, Rabatte und Wechselkurse.

So berichtigst du sie:

- **Entwürfe, Angebote, Preise und Vorlagen** änderst du direkt.
- **Ausgestellte Rechnungen** änderst du nicht. Storniere die Rechnung und schreib eine neue. Ist schon eine Zahlung darauf erfasst, schreib
  eine Gutschrift.
- **Zahlungen** löschst du und erfasst sie neu, **Ausgaben** änderst du. Ist der Zeitraum gesperrt oder die Voranmeldung schon abgegeben, klär die
  Berichtigung mit deiner Steuerberatung.

## Was sich nicht erkennen lässt

Bei diesen Fehlern fehlt in den Daten jede Spur, oder sie ist nicht eindeutig. Prüf sie selbst, wenn sie auf dich zutreffen können:

- **Eingetippte Beträge vor 0.17.0.** Was zu tun ist, steht [oben](#eingetippte-beträge-vor-0170).
- **Weitergegebene Dateien und Ausdrucke.** Belegbaum merkt sich nicht, welche DATEV-Datei, Voranmeldung oder EÜR du abgegeben hast. Es nennt
  Belege, deren Zahlen sich geändert haben. Den Vergleich mit dem Abgegebenen musst du machen.
- **Kontoauszüge an Kunden (PDF) vor 0.12.0.** Gutschriften waren dort dazugezählt. Welche du verschickt hast, ist nicht gespeichert.
- **Beträge aus CSV-Dateien vor 0.12.0.** Nur bei Kontoumsätzen ist die Zeile der Datei noch da. Bei Ausgaben, Produkten und anderen Importen hilft
  nur der Vergleich mit der Datei.
- **Beträge wie `1,234` ohne Nachkommastellen.** Belegbaum liest das Komma auch heute als Dezimalzeichen, weil beides gemeint sein kann. Vergleich nach
  dem Import die Summe mit der Datei.
- **Umlaute aus alten CSV-Dateien.** Vor 0.12.0 konnten sie verstümmelt ankommen. Das fällt beim Lesen auf, gerechnet wird damit nicht.
- **Eigene Auswertungen, die du nicht gespeichert hast.** Hast du vor 0.14.0 Zahlungen ausgewertet und Gutschriften ausgezahlt, war die Summe zu hoch.
- **Zahlungen ohne gewählte Rechnung, die in der falschen Währung gelandet sind.** Vor 0.14.0 konnte eine Zahlung in Euro 1:1 auf einer
  Rechnung in fremder Währung verbucht werden, oder auf einer Rechnung, die schon durch eine Gutschrift erledigt war. Später sieht sie aus wie jede
  andere.
- **Selbst berichtigter Lagerbestand.** Ob du nach einem gelöschten Entwurf oder einem Storno gezählt und den Bestand neu eingetragen hast, ist nicht
  gespeichert, ebenso wenig, seit wann ein Produkt einen Bestand hat. Der Punkt `stock_not_returned` nennt das Produkt dann trotzdem. Stornierst du
  eine Rechnung aus der Zeit, bevor das Produkt einen Bestand hatte, prüf ihn danach: Ihre Menge wird dazugebucht.
- **Gerundete Preise in Vorlagen und Produkten.** Vor 0.19.0 wurden auch Preise in Produkten, Kundenpreisen und wiederkehrenden Vorlagen auf zwei
  Nachkommastellen gerundet. Der genaue Preis ist nicht mehr da. Hattest du einen wie 0,125 über die Schnittstelle oder eine Datei angelegt, trag ihn neu ein.
- **Einträge, die inzwischen gelöscht oder geändert sind.** Geprüft wird, was heute in den Daten steht.

## Für Mitwirkende

Die Prüfungen stehen in `src/updateReview.js`, die Texte in `public/js/i18n/locales/updateReview.js`. Eine neue Korrektur, die Zahlen der Vergangenheit
ändert, braucht dort einen Eintrag, einen Fall in `test/fixtures/old-versions/scenarios.js` und eine Zeile in dieser Tabelle.

`test/integration/http-update-review.integration.test.js` spielt den Datenbestand von 0.9.0, 0.10.0, 0.11.0 und 0.12.0 ein, aktualisiert ihn und prüft
für jeden erfundenen Betrieb, dass genau die betroffenen Belege genannt werden und kein Bericht ohne Hinweis andere Zahlen zeigt. Der Datenbestand stammt aus
den echten alten Programmen (`node scripts/old-version-fixtures.js`). Version 0.9.0 wurde nie veröffentlicht, dafür dient der erste öffentliche
Commit `1d97515`.
