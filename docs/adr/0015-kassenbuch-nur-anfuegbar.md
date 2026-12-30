# ADR-0015: Kassenbuch als nur anfügbare Tabelle

- **Status:** Angenommen
- **Datum:** 2026-12-29

## Kontext

Bare Zahlungen gab es nur als Zahlungsart. Ein Kassenbuch muss Einträge unveränderbar halten, darf nie unter null fallen und soll
keine doppelte Erfassung verlangen. Zahlungen und Ausgaben lassen sich in Belegbaum aber ändern und löschen, solange die Periode
offen ist.

## Entscheidung

- Eigene Tabelle `cash_entries` mit demselben Schreibschutz wie die Hash-Kette. Nummern sind je Firma lückenlos. Jede Zeile
  steht mit Tag, Art und Betrag in der Hash-Kette.
- Zahlungen und Ausgaben bleiben die Quelle. Nach jeder Änderung vergleicht `src/cashBook.js` die Quelle mit ihrem gültigen Eintrag und
  bucht den Unterschied, in derselben Transaktion. Lehnt das Kassenbuch ab, bleibt auch die Zahlung unverändert.
- Gegenbuchungen tragen den Tag des ursprünglichen Eintrags, damit der Bestand jedes Tages wieder stimmt; `recorded_on`
  nennt den Tag der Erfassung. Bei gesperrter Periode gilt für Einträge von Hand der heutige Tag.
- Von Hand gibt es nur Vorgänge ohne Einfluss auf den Gewinn, dazu den Kassensturz. Einnahmen brauchen eine Rechnung,
  Einkäufe eine Ausgabe, sonst fehlten sie in EÜR und Umsatzsteuer.
- Ein begonnenes Kassenbuch bleibt eingeschaltet.
- Zahlungen auf Gutschriften sind Auszahlungen (`refund`). Version 0.12.0 hat sie als Einnahme gebucht (`payment`). Keine Migration
  ändert das: Das Kassenbuch zeigt die Einträge an, und ein Mensch löst die Gegenbuchung aus, oder sie folgt, sobald sich Betrag, Tag
  oder Zahlungsart der Zahlung ändern oder sie gelöscht wird. Ein späterer Kassensturz hat den Fehler schon als Differenz gebucht; dieser Teil wird dann mit aufgehoben, damit der
  gezählte Bestand bleibt.
- Belegbaum bleibt ohne TSE und ist keine Registrierkasse; Oberfläche, Anleitung und API sagen das.

## Konsequenzen

- Neuer Code, der Zahlungen oder Ausgaben schreibt oder die Währung einer Rechnung ändert, muss `syncPayment()`,
  `syncInvoice()` oder `syncExpense()` aufrufen.
- Eine Ausgabe kann abgelehnt werden, weil Bargeld fehlt; die Meldung nennt Tag und Betrag.
- Fremdwährung, mehrere Kassen und das Kassenkonto im DATEV-Export fehlen.
