# ADR-0018: Altbelege zählen für Saldo, Zahlung und Mahnung, nicht für den alten Umsatz

- **Status:** Angenommen
- **Datum:** 2026-12-29

## Kontext

Wer von einem anderen Rechnungsprogramm umsteigt, hat Rechnungen, die dort schon geschrieben, gebucht und zum Teil versteuert sind.
Der bisherige Import legt daraus Entwürfe mit neuer Nummer an. Wer sie ausstellt, hat dieselbe Leistung zweimal berechnet und
versteuert. Ohne Import fehlen aber die offenen Posten.

Steuerlich entscheidet, wann etwas passiert ist (gelesen am 29.12.2026, nicht steuerlich geprüft):

- Bei Berechnung nach vereinbarten Entgelten (Soll) entsteht die Umsatzsteuer mit der Leistung, bei vereinnahmten Entgelten (Ist) mit
  dem Geldeingang: [§ 13 Abs. 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html). Umsätze dürfen beim
  Wechsel der Methode weder doppelt erfasst werden noch unversteuert bleiben:
  [§ 20 UStG](https://www.gesetze-im-internet.de/ustg_1980/__20.html).
- Skonto und Gutschriften mindern die Steuer in dem Zeitraum, in dem sie eintreten:
  [§ 17 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html).
- Einnahmen gehören in der EÜR in das Jahr des Zuflusses: [§ 11 Abs. 1 EStG](https://www.gesetze-im-internet.de/estg/__11.html).
- Eine Rechnungsnummer wird nur einmal vergeben:
  [§ 14 Abs. 4 Nr. 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html).

## Entscheidung

Ein Altbeleg ist eine Rechnung mit `invoices.is_legacy`. `legacy_paid` ist der Betrag, der vor der Übernahme bezahlt war,
`legacy_since` der Tag der Übernahme. `amount_paid` enthält `legacy_paid`, damit offener Betrag, Zahlungen, Bankabgleich und Mahnungen
ohne Sonderfall rechnen. Eine Zahlung (`payments`) entsteht für `legacy_paid` nicht.

Grundsatz: Was vor der Übernahme geschah, steht im alten Programm. Was danach geschieht, zählt hier.

| Bereich | Altbeleg selbst und vorher Bezahltes | Danach: Zahlung, Skonto, Mahngebühr, Gutschrift |
|---|---|---|
| Offene Posten, Kundensaldo, Kontoauszug, Portal, Mahnwesen | zählt | zählt |
| Umsatzsteuer-Auswertung | zählt nicht | Skonto und Gutschrift zählen |
| Voranmeldung, Soll | zählt nicht | Skonto und Gutschrift zählen, Zahlung nicht. War der Altbeleg bezahlt, zählt die Gutschrift erst mit der Rückzahlung |
| Voranmeldung, Ist | zählt nicht | Zahlung zählt anteilig je Steuersatz |
| EÜR | zählt nicht | Zahlung zählt im Jahr des Eingangs |
| DATEV-Stapel | zählt nicht | Skonto, Mahngebühr und Gutschrift werden gebucht |
| Umsatz je Kunde, beste Kunden | zählt nicht | Gutschrift zählt |
| Einnahmen in Übersicht und Gewinnbericht | zählt nicht | Zahlung zählt |
| Berichtsbaukasten | nur, wenn der Bericht das Feld „Altbeleg“ verwendet | Zahlungen zählen in der Quelle „Zahlungen“ |
| Nummernkreis | verbraucht keine Nummer; eine schon vergebene Nummer wird übersprungen | unverändert |
| PDF, E-Rechnung, Versand | gesperrt, das Original kommt aus dem alten Programm | Mahnungen gehen hinaus |
| Archiv und Hash-Kette | eigene Version und eigener Eintrag je Altbeleg | wie bei jeder Rechnung |

- Voranmeldung, EÜR, Umsatzsteuer-Auswertung und DATEV-Prüfung nennen Altbelege, die in den gewählten Zeitraum fallen und dort fehlen.
  Im Monat des Umstiegs muss man die Zahlen beider Programme zusammenzählen.
- Altbelege lassen sich nicht bearbeiten oder löschen. Ein Fehler beim Import wird durch Storno zurückgenommen; danach ist die Nummer für
  einen neuen Import frei. Storno geht nur, solange hier weder Zahlung noch Mahngebühr oder Gutschrift dazu
  gebucht ist und keine Online-Zahlung läuft, und lässt sich nicht umkehren.
- Mahnfristen zählen frühestens ab der Übernahme. Welche Mahnungen das alte Programm verschickt hat, ist unbekannt; sonst bekäme jeder
  alte offene Kunde nach dem Import sofort die höchste Stufe. Verzugszinsen rechnen weiter ab der Fälligkeit.
- Fehlt jede Angabe zum Zahlungsstand oder widersprechen sich Status und Beträge, wird die Zeile abgelehnt statt geraten.
- Die Periodensperre gilt auch für Altbelege. Wer schon gesperrt hat, kann keine Rechnungen aus dieser Zeit übernehmen.

Verworfen: ein eigener Wert in `invoice_type`. Viele Abfragen behandeln alles außer Proforma und Gutschrift als Rechnung; der neue Wert
hätte Zahlung und Mahnung ausgeschaltet und wäre in den Auswertungen trotzdem mitgezählt worden.

## Konsequenzen

- Jede neue Auswertung über Rechnungen muss entscheiden, ob Altbelege zählen: `NOT_LEGACY` in `src/invoiceAmounts.js`. Einnahmen
  kommen aus den Zahlungen (`receiptsByMonth()`), nie aus `amount_paid`.
- Belegbaum kennt den Tag der alten Zahlungen nicht. Einnahmen vor der Übernahme fehlen in der EÜR und werden dort als Hinweis genannt.
- Gutschriften, Anzahlungen mit späterer Schlussrechnung und Positionen werden nicht übernommen.
