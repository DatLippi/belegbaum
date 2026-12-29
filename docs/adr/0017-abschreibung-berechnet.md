# ADR-0017: Abschreibungen werden berechnet, nicht gespeichert

- **Status:** Angenommen
- **Datum:** 2026-12-29

## Kontext

Das Anlagenverzeichnis braucht je Anlage und Jahr Abschreibung und Buchwert. Gespeicherte Jahresbeträge können von den Angaben der
Anlage abweichen, sobald jemand Kosten oder Nutzungsdauer berichtigt. Berechnete Beträge ändern sich dagegen auch für Jahre, deren
Steuererklärung schon abgegeben ist.

## Entscheidung

- Gespeichert wird nur die Anlage. `schedule()` in `src/depreciation.js` rechnet alle Jahre daraus, ohne Datenbank und in Cent.
- Vor jedem Schreiben vergleicht `src/assets.js` die Beträge aller Jahre mit dem Stand davor. Ändert sich ein Jahr, dessen
  31. Dezember gesperrt ist, lehnt der Server mit 423 ab.
- Eine Anlage kann mit ihrer Ausgabe verbunden sein. Die EÜR-Übersicht zieht die Kosten der Anlage von der Ausgabe ab; die
  Vorsteuer und der Rest bleiben dort. Die Ausgabe selbst ändert sich nicht.
- Für Anlagen aus einem früheren Verzeichnis gibt es einen Buchwert zu Jahresbeginn. Die Jahre davor bleiben leer.
- Jede Änderung steht mit altem und neuem Wert in der Hash-Kette.

## Konsequenzen

- Wer eine Rechenregel in `src/depreciation.js` ändert, ändert auch abgeschlossene Jahre. Neue Regeln gelten deshalb nur für Käufe
  ab einem Stichtag.
- Wer Ausgaben ändert oder löscht, ruft `assertCovered()` und `assertExpenseFree()` auf.
- Wer das Verzeichnis ausschaltet, sieht in der EÜR-Übersicht wieder die vollen Kaufpreise, auch in gesperrten Jahren.
- Gebäude, Investitionsabzugsbetrag, nachträgliche Kosten und private Nutzung fehlen.
