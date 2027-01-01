# Drehbuch: von der leeren Installation zur ersten E-Rechnung

Dieses Drehbuch beschreibt den Weg, den jemand beim ersten Ausprobieren geht: Konto anlegen, Firma und Kunde eintragen,
Rechnung ausstellen, E-Rechnung per Mail verschicken. Das Ziel sind höchstens zehn Minuten, ohne in die Anleitung zu schauen.
Es ist für alle gedacht, die einem fremden Menschen dabei zusehen wollen.

## Gemessen am 1. Januar 2027

| Abschnitt | Klicks und Felder | Getippte Zeichen |
|---|---|---|
| Konto anlegen | 5 | 58 |
| Firmendaten | 7 | 41 |
| Kunde | 7 | 42 |
| Entwurf | 5 | 20 |
| Bankverbindung ergänzen und ausstellen | 7 | 32 |
| Mailadresse des Kunden ergänzen | 3 | 19 |
| Mailversand einrichten | 4 | 14 |
| Senden | 2 | 0 |
| **Zusammen** | **40** | **226** |

Ein Skript ist den Weg im Browser gegangen, auf Deutsch am Rechner (31 Sekunden) und auf Englisch in Handybreite (27 Sekunden).
Es weiß vorher, wohin es klicken muss, und liest nichts. Die Sekunden zeigen also nur, dass Belegbaum selbst kaum
warten lässt.

Für einen Menschen lässt sich daraus eine Schätzung rechnen: 3 Sekunden je Klick oder Feld, 0,3 Sekunden je Zeichen und
zwei Minuten zum Lesen ergeben gut fünf Minuten. Ein echtes Postfach kommt dazu, denn dessen Zugangsdaten muss man erst
heraussuchen. **Diese Zahlen ersetzen keinen fremden Menschen.** Wer Belegbaum gebaut hat, sieht nicht mehr, welches Wort unklar
ist. Ob zehn Minuten reichen, zeigt erst die Beobachtung.

## Vorbereiten

1. Eine frische Installation mit leerer Datenbank, zum Beispiel nach dem Schnellstart in der [README](../README.de.md).
2. Zugangsdaten eines Postfachs, das nur für den Versuch da ist: Server, Port, Benutzer, Passwort.
3. Eine zweite Mailadresse, die du selbst lesen kannst. Dorthin geht die Rechnung.
4. Ein Zettel für die Versuchsperson mit der Aufgabe: „Du hast für die Muster GmbH ein Regal für 450,50 Euro netto gebaut. Schick ihr
   die Rechnung.“ Dazu erfundene Firmendaten, Anschriften, eine Steuernummer und eine Test-IBAN. Keine echten Daten.

Starte die Uhr, wenn die Anmeldeseite offen ist. Hilf nicht und erkläre nichts. Bitte die Person, laut zu denken, und notiere, wo
sie stockt, zurückgeht oder nachfragt.

## Der Weg

| Schritt | Was die Person tut | Woran du erkennst, dass es geklappt hat |
|---|---|---|
| 1. Konto | Name, Firmenname, E-Mail und Passwort eintragen, „Konto erstellen“ | Das Fenster „Willkommen bei Belegbaum“ erscheint |
| 2. Start | „Tutorial starten“, dann „Zeig es mir“ | Die Firmendaten sind offen, das erste leere Feld ist hervorgehoben |
| 3. Firma | Straße, PLZ, Ort und Steuernummer, „Firma speichern“ | Die Leiste unten wird grün: „Weiter: Ersten Kunden anlegen“ |
| 4. Kunde | „Weiter“, „Neuer Kunde“, Name und Anschrift, „Anlegen“ | „Weiter: Rechnung als Entwurf anlegen“ |
| 5. Entwurf | „Weiter“, „Neue Rechnung“, Beschreibung und Preis, „Speichern“ | Die Rechnung steht auf „Entwurf“ |
| 6. Ausstellen | „Ausstellen“, fehlende Bankverbindung ergänzen, noch einmal „Ausstellen“ | Die Rechnung steht auf „Offen“ |
| 7. Senden | „E-Mail senden“, Mailadresse des Kunden ergänzen | Ein Fenster sagt, dass noch kein Mailserver eingerichtet ist |
| 8a. Ohne Mailserver | „PDF herunterladen“ und selbst verschicken | Das PDF ist die E-Rechnung (ZUGFeRD). Hier darf der Versuch enden |
| 8b. Mit Mailserver | „Mailversand einrichten“, Zugangsdaten eintragen, „Testmail senden“ | „Testmail gesendet“ |
| 9. Ankommen | Zurück zur Rechnung, „E-Mail senden“, Text ansehen, abschicken | Die Mail liegt mit dem PDF im zweiten Postfach |

Wer das Willkommensfenster wegklickt, kommt über „Direkt zur Rechnung“ ans selbe Ziel. Belegbaum fragt fehlende Angaben dann
beim Ausstellen ab.

## Notieren

- Uhrzeit bei jedem Schritt und am Ende
- jede Stelle, an der die Person länger als zehn Sekunden sucht
- jedes Wort, nach dem sie fragt, im Wortlaut
- ob sie selbst merkt, dass sie fertig ist

## Was der eigene Durchlauf gefunden hat

Behoben:

- Eine leere Installation zeigte „Anmelden“, obwohl es noch kein Konto gab.
- Die E-Rechnung war bei neuen Firmen ausgeschaltet. Verschickt wurde ein gewöhnliches PDF.
- Ohne Mailserver endete das Senden mit einer roten Meldung, und niemand sagte, wie es weitergeht.
- „Testmail senden“ prüfte die gespeicherten Zugangsdaten und übersah, was gerade im Formular stand.
- Eine Rechnung ließ sich ohne Hinweis ohne Bankverbindung ausstellen.
- Nach jedem Schritt ging es nur zurück zum Tutorial. Jetzt führt die Leiste direkt weiter.
- Dass Kleinunternehmer vorher einen Haken setzen müssen, stand nicht am Weg.
- Am Handy lag „Speichern“ mehrere Bildschirme über dem letzten Feld der Rechnung.
- Eine Seite, die langsam lud, konnte die danach geöffnete überschreiben.

Offen: Ist der Browser auf Englisch eingestellt, kann er beim Tippen von „450,50“ das Komma verschlucken. Tausenderpunkte
wie in „1.234,56“ versteht das Feld in keiner Sprache richtig. Nimm deshalb einen deutsch eingestellten Browser und achte auf den Betrag neben der Position.

Den ganzen Weg geht auch ein automatischer Test: `test/integration/http-first-invoice.integration.test.js`.
