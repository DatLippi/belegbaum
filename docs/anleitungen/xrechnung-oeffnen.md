# XRechnung öffnen: Du hast eine XML-Datei bekommen

Die XML-Datei ist die Rechnung. Eine XRechnung enthält kein PDF, deshalb zeigt dir ein Doppelklick nur Code. Zum Lesen
brauchst du ein Programm, das die Datei als Rechnung darstellt.

## Nur ansehen

Die Finanzverwaltung bietet dafür einen kostenlosen Viewer an: [e-rechnung.elster.de](https://www.e-rechnung.elster.de).
Er zeigt XRechnung und ZUGFeRD an.

Überleg dir bei anderen Online-Viewern, ob du ihnen die Datei geben willst. Darin stehen Namen, Preise und
Bankverbindungen.

## Ist das PDF in der Mail auch eine E-Rechnung?

Von außen siehst du es einem PDF nicht sicher an. Bei ZUGFeRD steckt die XML-Datei im PDF. Viele PDF-Programme zeigen sie
unter „Anlagen“, oft mit dem Namen `factur-x.xml`. Weichen XML und PDF voneinander ab, gilt das XML.

## Mit Belegbaum lesen und ablegen

1. Öffne **Finanzen → Ausgaben** und klick auf **E-Rechnung importieren**.
2. Wähl die XML- oder PDF-Datei aus. Belegbaum zeigt dir Lieferant, Positionen, Beträge, Bankverbindung und Fälligkeit.
   Bis hierhin ist nichts gespeichert, du kannst also auch nur nachsehen und abbrechen.
3. Lies die Hinweise. Belegbaum meldet zum Beispiel, wenn die Rechnung an eine andere Firma gerichtet ist, die IBAN nicht
   stimmen kann oder du die Rechnung schon erfasst hast.
4. Mit **Als Ausgabe erfassen** wird daraus eine Ausgabe. Die Originaldatei kommt unverändert ins Archiv.

Enthält das PDF keine E-Rechnung, sagt Belegbaum das. Erfass es dann als normale Ausgabe mit Beleg. ZUGFeRD 1.0 kann
Belegbaum nicht lesen.

Prüf vor dem Bezahlen trotzdem selbst, ob du die Leistung bekommen hast und ob die Bankverbindung zu deinem Lieferanten
gehört.

### Aus dem Postfach holen

Unter **Einstellungen → E-Rechnungs-Postfach** kann Belegbaum ein IMAP-Postfach regelmäßig abrufen und E-Rechnungen direkt
als Ausgaben erfassen. Auf einem Server, den du mit `belegbaum-host` eingerichtet hast, sind Verbindungen nach außen
zunächst gesperrt; wie du sie erlaubst, steht unter [Belegbaum selbst hosten](../selbst-hosten.md).

## Darfst du eine XRechnung ablehnen?

Unternehmen in Deutschland müssen seit dem 1. Januar 2025 E-Rechnungen empfangen können, auch Kleinunternehmer. Ein
E-Mail-Postfach genügt dafür. Du kannst den Absender um ein lesbares PDF als Zugabe bitten, die Rechnung bleibt aber die
XML-Datei.

## Aufbewahren

Heb die Originaldatei auf, nicht nur einen Ausdruck oder ein selbst erzeugtes PDF. Der XML-Teil muss acht Jahre unverändert
erhalten bleiben. Die Frist beginnt am Ende des Jahres, in dem die Rechnung ausgestellt wurde.

## Quellen

Gelesen am 28.12.2026. Diese Anleitung ist keine Steuerberatung.

- [Fragen und Antworten des Bundesfinanzministeriums](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html),
  Stand 30.11.2026: Fragen 8 und 12 (Empfang), 12a (Anzeige) und 13 (Aufbewahrung)
- [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html)
