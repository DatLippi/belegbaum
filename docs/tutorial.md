# Tutorial: Belegbaum Schritt für Schritt

Diese Anleitung führt durch alles, was ein kleiner Betrieb mit Belegbaum täglich und monatlich tut: Firma einrichten,
Rechnungen schreiben, Zahlungen zuordnen, mahnen, Ausgaben erfassen, Zeit abrechnen und den Monat abschließen. Sie folgt
denselben elf Kapiteln wie das Tutorial in der App (**Hilfe → Tutorial** oder **Tutorial** in der Seitenleiste).

Das Tutorial in der App hakt jeden Schritt selbst ab, sobald er in deinen Daten steht, und „Zeig es mir“ öffnet die
richtige Seite und hebt den passenden Knopf hervor. Solange du an einem gezeigten Schritt arbeitest, bleibt unten eine
Leiste mit dem Schritt stehen; „Zurück zum Tutorial“ bringt dich zurück, × beendet die Führung. Auf dem Weg zur ersten Rechnung
führt dieselbe Leiste mit „Weiter“ gleich zum nächsten Schritt. Beim nächsten Öffnen
zeigt das Tutorial, was seit deinem letzten Besuch erledigt wurde. Neue Benutzer starten es im Willkommensfenster mit
„Tutorial starten“. Diese Datei ist zum Nachlesen, Ausdrucken und Weitergeben.
Fragen rund um E-Rechnung, Umsatzgrenze, Mahnung, Umstieg und Kontoauszug beantworten die [Anleitungen](anleitungen/README.md).

In einer neuen Firma beginnt das Tutorial mit einer kurzen Strecke: **Deine erste Rechnung in 5 Schritten**
(Firmendaten, Kunde, Entwurf, Ausstellen, PDF). Die elf Kapitel liegen darunter unter „Alle 11 Kapitel ansehen“ und stehen offen da, sobald
die erste Rechnung fertig ist. Zum Abschluss siehst du sie noch einmal und wählst, wie es weitergeht. Eine leere
Rechnung zählt nicht: Sie braucht mindestens eine beschriebene Position und einen Betrag. Ein Kunde zählt erst mit
Anschrift, weil sie auf der Rechnung stehen muss.

![Einstieg in einer neuen Firma: fünf Schritte bis zur ersten Rechnung](media/tutorial/18-erste-rechnung.png)

Alle Bilder stammen aus der Demo-Instanz (`npm run seed`, erfundene Firma „Mustermann IT-Services“).

![Das Tutorial in der App: Gesamtfortschritt, nächster Schritt, Kapitel links](media/tutorial/02-tutorial.png)

![„Zeig es mir“: Seite geöffnet, Knopf hervorgehoben, kurze Erklärung](media/tutorial/03-zeig-es-mir.png)

Am Handy steht „Als Nächstes“ oben, alle Kapitel liegen in einer aufklappbaren Liste:

<img src="media/tutorial/17-handy-tutorial.png" alt="Tutorial am Handy mit aufklappbarer Kapitelliste" width="300">

## Inhalt

- [Zurechtfinden](#zurechtfinden)
- [Kapitel 1: Firma einrichten](#kapitel-1-firma-einrichten)
- [Kapitel 2: Kunden und Produkte](#kapitel-2-kunden-und-produkte)
- [Kapitel 3: Die erste Rechnung](#kapitel-3-die-erste-rechnung)
- [Kapitel 4: Angebote](#kapitel-4-angebote)
- [Kapitel 5: Geld kommt rein](#kapitel-5-geld-kommt-rein)
- [Kapitel 6: Mahnwesen](#kapitel-6-mahnwesen)
- [Kapitel 7: Ausgaben und E-Rechnungen empfangen](#kapitel-7-ausgaben-und-e-rechnungen-empfangen)
- [Kapitel 8: Automatisch erledigen](#kapitel-8-automatisch-erledigen)
- [Kapitel 9: Projekte und Zeiterfassung](#kapitel-9-projekte-und-zeiterfassung)
- [Kapitel 10: Monatsabschluss und GoBD](#kapitel-10-monatsabschluss-und-gobd)
- [Kapitel 11: Team und Zugänge](#kapitel-11-team-und-zugänge)
- [Häufige Fragen](#häufige-fragen)
- [Für Mitwirkende: Tutorial pflegen](#für-mitwirkende-tutorial-pflegen)

## Zurechtfinden

![Dashboard mit Kennzahlen, Diagramm und der Karte „Als Nächstes“](media/tutorial/01-dashboard.png)

**Seitenleiste.** Das Quadrat in Apricot zeigt, wo du gerade bist. Die Bereiche stehen in vier Gruppen:

| Gruppe | Was drin ist |
|---|---|
| Verkauf | Rechnungen, Angebote, Wiederkehrend, Kunden, Produkte |
| Finanzen | Zahlungen, Bankabgleich, Ausgaben, Mahnwesen |
| Arbeit | Projekte, Aufgaben, Zeiterfassung, Lieferanten |
| System | Berichte, Archiv & GoBD, Einstellungen |

Unter „Übersicht“ stehen Dashboard und Tutorial; die Zahl am Tutorial ist dein Fortschritt in Prozent. Wer das
Tutorial nicht mehr braucht, nimmt es unten auf der Tutorial-Seite mit „Aus der Seitenleiste nehmen“ heraus; über das
Hilfe-Menü bleibt es erreichbar. Auf Tablets und Handys klappt die Seitenleiste über das Menüsymbol oben links auf.
Breite Listen erscheinen dort als Karten, eine je Eintrag.

**Kopfzeile.** Oben stehen der Titel der Seite, die Suche (auf Handy und Tablet als Lupe), das Hilfe-Menü (Fragezeichen) und dein Benutzermenü.
Die Suche findet Kunden, Rechnungen, Angebote und mehr: Begriff mit mindestens zwei Zeichen eintippen, Enter drücken.

![Benutzermenü mit Sprache, Optik, Kundenportal, API-Dokumentation und Abmelden](media/tutorial/14-benutzermenue.png)

**Benutzermenü** (Klick auf deinen Namen): Konto und Sicherheit, Sprache (Deutsch/English), Optik (Nachtblau oder
Klassisch), Kundenportal, API-Dokumentation und Abmelden. Sprache und Optik gelten für dein Konto auf jedem Gerät.

**Hilfe-Menü** (Fragezeichen): „Hilfe zu dieser Seite“ springt ins Tutorial-Kapitel, das die offene Seite erklärt.
Darunter: das Tutorial, diese Anleitung und **Feedback**. Der Dialog sagt dir, wer deine Nachricht liest, und führt für
Fehler im Programm zu den öffentlichen Meldungen des Projekts auf GitHub. Die kurze Tour durch die Oberfläche und die Willkommensseite startest du unten
auf der Tutorial-Seite.

**Dashboard.** Vier Kennzahlen (Umsatz, offene Forderungen, Überfälliges, Ausgaben), der Verlauf der letzten zwölf
Monate und rechts **Als Nächstes**: überfällige Rechnungen, Entwürfe, offene Rechnungen und der nächste Tutorial-Schritt,
jeweils mit einem Klick auf der richtigen Seite. Solange es noch keine Rechnung gibt, steht hier nur der Weg zur ersten.

## Kapitel 1: Firma einrichten

Was auf jedem Beleg steht, trägst du einmal ein.

![Einstellungen: Gruppen links, Abschnitte darunter, Firmendaten](media/tutorial/04-einstellungen.png)

Die Einstellungen sind links in Gruppen geordnet (Firma, Geld, Post & E-Rechnung, Zugang, Daten, Instanz). Der Reiter
„Firma & Nummern“ ist lang; die Abschnitte stehen links unter dem Reiter und bringen dich direkt hin
(am Handy in der aufklappbaren Liste).

1. **Firmendaten eintragen.** Einstellungen → Firma & Nummern: Firmenname, Straße, PLZ, Ort und USt-IdNr. oder
   Steuernummer, dann „Firma speichern“. Ohne diese Angaben entsteht keine gültige E-Rechnung; die Rechnungsansicht nennt
   dann, was fehlt. Bist du Kleinunternehmer, setz den Haken dafür direkt unter dem Formular. Die Bankverbindung trägst du unter
   Zahlungen & Bank ein; fehlt sie, erinnert dich Belegbaum vor dem Ausstellen.
2. **Logo hochladen.** Im selben Formular ein PNG oder JPEG wählen. Es erscheint auf PDF, Kundenportal und Beleglink.
   Darunter wählst du das PDF-Design; „Vorschau“ zeigt es mit Beispieldaten.
3. **Nummernkreise prüfen.** Präfix und nächste Nummer je Belegart, darunter die Vorlage (z. B. `{prefix}{YYYY}-{0000}`
   ergibt `RE-2026-0001`). Vor der ersten echten Rechnung festlegen: Rechnungsnummern müssen fortlaufend
   sein, und jede darf nur einmal vorkommen. `{YYYY}` ist das Jahr, in dem Belegbaum die Nummer vergibt: Eine Rechnung, die
   du am 2. Januar mit Datum 31. Dezember schreibst, trägt schon das neue Jahr. Die Zählung läuft über den Jahreswechsel weiter.
   Soll sie jedes Jahr bei 1 beginnen, trag am 1. Januar als nächste Nummer 1 ein, bevor du die erste Rechnung schreibst.
   Das geht nur, wenn das Jahr in der Vorlage steht.
4. **Mailversand einrichten.** Einstellungen → E-Mail / SMTP: Server, Port, Benutzer und Passwort deines Postfachs, dann
   „Testmail senden“; das speichert die Angaben gleich mit. Ohne SMTP geht nichts raus: Statt des Mailfensters bietet Belegbaum dir
   das PDF zum Herunterladen an, damit du es selbst verschicken kannst.
   Darunter liest „Absenderadresse prüfen“ die Einträge SPF, DKIM und DMARC deiner Domain. Fehlen sie, landen Rechnungen leicht im
   Spam. Belegbaum sagt, welcher Eintrag fehlt oder falsch ist und wer ihn ändern kann. DKIM lässt sich nur mit dem Selektor sicher
   prüfen; er steht in den DKIM-Einstellungen deines Mailanbieters.

## Kapitel 2: Kunden und Produkte

![Kundenliste mit Suche, Gruppenfilter und „Neuer Kunde“](media/tutorial/05-kunden.png)

1. **Ersten Kunden anlegen.** Verkauf → Kunden → „Neuer Kunde“ mit Name, Straße, PLZ und Ort; sie stehen auf der
   Rechnung. Mit E-Mail-Adresse kannst du sie direkt senden. Behörden brauchen für E-Rechnungen zusätzlich die
   Leitweg-ID.
2. **Produkt oder Leistung anlegen.** Verkauf → Produkte → „Neues Produkt“ mit Preis, Einheit und Steuersatz. Im Beleg
   reicht dann der Anfang des Namens.
3. **Kundengruppen (optional).** „Gruppen“ in der Kundenliste: Gruppen wie „Großkunden“ bekommen einen eigenen Rabatt oder
   eigene Preise. In der App hakst du diesen Schritt selbst ab.

## Kapitel 3: Die erste Rechnung

![Neue Rechnung: Kunde, Daten, Positionen, Summen rechts](media/tutorial/06-neue-rechnung.png)

Beträge kannst du mit Komma oder Punkt schreiben, auch mit Tausenderpunkten: `450,50`, `450.50` und `1.234,56` versteht Belegbaum in
jedem Browser gleich. Bei `1.234` fragt es nach, ob du 1234 meinst, und speichert erst, wenn das klar ist.
Einzelpreise dürfen bis zu sechs Nachkommastellen haben, etwa `0,125` für Schrauben. So steht der Preis auch auf PDF und E-Rechnung.

1. **Rechnung als Entwurf anlegen.** Verkauf → Rechnungen → „Neue Rechnung“. Kunde wählen, mit „Position“ Zeilen
   hinzufügen; Summe, Rabatt und Steuer rechnet Belegbaum mit. Gespeichert ist es zuerst ein **Entwurf**, den du frei
   ändern und auch löschen kannst. „Fällig am“ ist mit deinem Zahlungsziel vorbelegt (Einstellungen → Firma &
   Nummern). Wann du geleistet hast, muss auf der Rechnung stehen (§ 14 Abs. 4 Nr. 6 UStG). Belegbaum schlägt das
   Rechnungsdatum als **Leistungsdatum** vor. Trag den richtigen Tag ein, bei einem Zeitraum Beginn und Ende. Die Angabe
   steht auf dem PDF, in der E-Rechnung, im Kundenportal und in der Ansicht hinter dem öffentlichen Link. Entsteht der
   Entwurf aus einem Angebot, ist das Feld leer.
2. **Rechnung ausstellen.** Im Entwurf „Ausstellen“ klicken und bestätigen. Fehlen deine Anschrift, deine Steuernummer,
   die Anschrift des Kunden, das Leistungsdatum oder die Fälligkeit, nennt Belegbaum sie und führt dich dorthin. Das gilt auch
   für die USt-IdNrn. bei Kunden im EU-Ausland und für den Grund, wenn eine Position 0 % hat. Arbeitest du für Privatleute an
   Haus oder Grundstück, schreib in die Hinweise, dass sie die Rechnung zwei Jahre aufbewahren müssen (§ 14 Abs. 4 Nr. 9
   UStG); das prüft Belegbaum nicht. Ab jetzt ist die Rechnung
   gültig: Sie steht im unveränderbaren Archiv und lässt sich nicht mehr löschen. Hat der Kunde sie schon, korrigierst
   du sie mit einer Gutschrift. Technisch lässt sie sich noch bearbeiten; jede Änderung bleibt als neue Version im Archiv.
3. **PDF ansehen.** In der Rechnung „PDF“. Ist ZUGFeRD eingeschaltet, bei neuen Firmen ist das so (Einstellungen → Firma & Nummern → E-Rechnung),
   steckt die E-Rechnung maschinenlesbar im PDF.
4. **Rechnung per E-Mail senden.** „E-Mail senden“ öffnet die Mail an den Kunden mit dem PDF im Anhang; fehlt die
   Adresse, öffnet sich der Kunde zum Ergänzen und danach die Mail. Vor dem Senden siehst du Betreff und Nachricht, kannst beides ändern und
   eine andere Vorlage wählen. Vorlagen legst du unter Einstellungen → E-Mail / SMTP an; je Art wird eine davon automatisch
   verwendet, zum Beispiel beim Mahnlauf. Ohne eingerichteten Mailversand (Kapitel 1) geht nichts raus und ein Entwurf bleibt ein Entwurf; der Haken kommt erst
   mit einem echten Versand.

**GiroCode.** Neben der Bankverbindung druckt Belegbaum einen QR-Code auf die Rechnung. Dein Kunde scannt ihn mit der
Banking-App, und Empfänger, IBAN, offener Betrag und Rechnungsnummer sind ausgefüllt. So kommt auch die richtige
Rechnungsnummer auf deinem Kontoauszug an.

- **Voraussetzung:** Unter Einstellungen → Zahlungen & Bank steht eine gültige IBAN, und die Rechnung lautet auf Euro. Bei einem Konto
  außerhalb des Europäischen Wirtschaftsraums, etwa in der Schweiz, muss auch die BIC dabeistehen.
- **Kein Code** steht auf Gutschriften, Proforma-Rechnungen und Angeboten, ebenso wenig auf Rechnungen, die bezahlt, storniert oder
  gutgeschrieben sind. Nach einer Teilzahlung enthält ein neu geladenes PDF den Rest.
- **Empfänger** ist deine Firma. Läuft das Konto auf einen anderen Namen, schreib „Kontoinhaber: Erika Muster“ in die
  Bankverbindung, sonst warnt die Bank deinen Kunden womöglich vor einem falschen Namen.
- **Skonto:** Der Code enthält den vollen Betrag. Wer Skonto abzieht, ändert ihn in der App; der Hinweis steht auf der Rechnung.
- **Ausschalten:** Einstellungen → Zahlungen & Bank → „GiroCode auf Rechnungen drucken“.

**Textbausteine.** Texte, die du immer wieder brauchst, legst du unter Einstellungen → Textbausteine an, zum Beispiel
Zahlungsbedingungen für Neukunden. Danach steht in Rechnungen, Angeboten, wiederkehrenden Vorlagen und im Mailfenster neben dem
Textfeld die Liste „Textbaustein einfügen“. Der Text landet dort, wo der Cursor steht, und du kannst ihn weiter ändern.
Belege, in denen ein Baustein schon steht, bleiben unverändert, wenn du ihn später änderst oder löschst. Platzhalter wie
`{{client.name}}` wirken nur in Mailvorlagen. Anlegen kann sie, wer die Verwaltung darf; einfügen kann sie jeder, der Belege
schreibt.

![Rechnungsansicht: Hauptaktionen sichtbar, Seltenes unter „Weitere“](media/tutorial/07-rechnung-weitere.png)

In der Rechnung stehen oben höchstens drei Aktionen, passend zum Stand: im Entwurf **Ausstellen**, **PDF** und
**Bearbeiten**, bei offenem Betrag **Zahlung erfassen**, **PDF** und **E-Mail senden**. Alles andere liegt unter
**Weitere**: Link kopieren (öffentlicher Beleglink für den Kunden), XRechnung (XML), Anzahlungen anrechnen, Gutschrift
und – nur bei Entwürfen – Löschen.

## Kapitel 4: Angebote

![Angebot mit „In Rechnung umwandeln“ als Hauptaktion](media/tutorial/08-angebot.png)

1. **Angebot schreiben.** Verkauf → Angebote → „Neues Angebot“. Wie bei Rechnungen, dazu „Gültig bis“.
2. **Angebot angenommen.** Über den Beleglink kann der Kunde online annehmen (auf Wunsch mit Unterschrift); dann steht
   das Angebot auf „Angenommen“. Sagt er am Telefon zu,
   wählst du „Weitere“ → „Als angenommen markieren“.
3. **In Rechnung umwandeln.** Im Angebot „In Rechnung umwandeln“ erzeugt eine Rechnung mit denselben Positionen. Unter
   „Weitere“ legst du stattdessen eine Anzahlungsrechnung an. Verschickte Anzahlungen zieht die Schlussrechnung ab. Hast du
   einen Teil gutgeschrieben, zieht sie nur den Rest ab. Für den gutgeschriebenen Teil kannst du eine neue Anzahlung stellen, sobald
   die Gutschrift verschickt ist.
4. **Auftrag bestätigen.** Im Angebot „Weitere“ → „Auftragsbestätigung erstellen“. Ist das Angebot noch offen, fragt
   Belegbaum nach und markiert es zuerst als angenommen. Positionen und Preise kommen aus dem Angebot; Liefertermin und
   Texte ergänzt du im Entwurf. Dann „Ausstellen“ und das PDF an den Kunden schicken.
5. **Lieferschein schreiben.** In der Rechnung oder im angenommenen Angebot „Weitere“ → „Lieferschein erstellen“. Er
   zeigt keine Preise und hat unten eine Zeile für die Unterschrift. Geht die Ware an einen anderen Ort, trag die
   Lieferanschrift ein.

### Auftragsbestätigungen und Lieferscheine im Einzelnen

- **Teillieferung:** Trag im Entwurf ein, was du jetzt lieferst. Der nächste Lieferschein schlägt den Rest vor, auch wenn
  du den ersten aus dem Angebot und den zweiten aus der Rechnung erstellst. Positionen mit Menge 0 fehlen im PDF.
  Änderst du nach einer Lieferung den Text einer Position, erkennt Belegbaum sie nur wieder, wenn ein Artikel hinterlegt
  ist. Sonst schlägt der nächste Lieferschein wieder die volle Menge vor. Prüf dann die Mengen im Entwurf.
- **Lagerbestand:** Er sinkt mit der Rechnung, schon beim Entwurf. Der Lieferschein ändert ihn nicht, sonst ginge die Ware zweimal ab.
  Löschst du den Entwurf oder stornierst du die Rechnung, kommt die Menge zurück. Eine Gutschrift bucht sie ebenfalls zurück.
- **Ändern:** Nur Entwürfe lassen sich ändern oder löschen. Einen ausgestellten Beleg stornierst du und erstellst einen
  neuen. Je Angebot gibt es eine gültige Auftragsbestätigung. Liegt ein Entwurf in einem gesperrten Monat, gib ihm zuerst
  ein Datum danach.
- **Finden:** Die Liste der Auftragsbestätigungen öffnest du über Angebote, die der Lieferscheine über Rechnungen. Angebot
  und Rechnung zeigen unter „Auftrag und Lieferung“ alles, was dazugehört.
- **Rechte:** Auftragsbestätigungen gehören zum Bereich Angebote, Lieferscheine zum Bereich Rechnungen. Wer einen
  Lieferschein aus einem Angebot erstellt, braucht dafür auch das Leserecht für Angebote.
- **Nummern:** Eigene Nummernkreise, voreingestellt `AB-` und `LS-` (Einstellungen → Firma & Nummern).

## Kapitel 5: Geld kommt rein

![Vorschläge prüfen: drei Zahlungen mit passender Rechnung und Grund, zwei davon angehakt](media/tutorial/09-bankabgleich.png)

1. **Zahlung erfassen.** In der Rechnung „Zahlung erfassen“ oder unter Finanzen → Zahlungen „Zahlung erfassen“.
   Teilzahlungen sind erlaubt; der offene Betrag sinkt sofort, die Rechnung steht dann auf „Teilzahlung“.
   Zahlt ein Kunde mehr, als offen ist, erfass den ganzen Betrag unter Finanzen → Zahlungen mit „Automatisch“. Belegbaum
   nennt den Rest und fragt, ob es ihn als Zahlung ohne Rechnung erfassen soll. Sagst du nein, wird nichts gebucht. Passt der Rest
   später ganz auf eine Rechnung, ordnest du ihn in der Liste mit „Zuordnen“ zu. Das geht, solange der Monat der Zahlung nicht gesperrt ist.
2. **Kontoauszug importieren.** Finanzen → Bankabgleich → „Umsätze importieren“: die Datei aus dem Onlinebanking wählen.
   Am einfachsten geht es mit dem Format CAMT.053, mit CSV klappt es auch. Belegbaum zeigt vorab, was in der Datei steckt.
   Mehr dazu im [Abschnitt zu Kontoauszügen](#kontoauszüge-im-einzelnen).
3. **Vorschläge prüfen.** „Vorschläge prüfen“ zeigt zu jedem Zahlungseingang die passende Rechnung und den Grund dafür.
   Eindeutige sind angehakt. Gebucht wird erst, wenn du bestätigst. Den Rest ordnest du je Zeile von Hand zu.

Darf dein Kunde bei schneller Zahlung etwas abziehen? Das regelt der [Abschnitt zum Skonto](#skonto-im-einzelnen).

## Kapitel 6: Mahnwesen

![Mahnwesen: fällige Mahnungen mit Tagen über Fälligkeit und nächster Stufe](media/tutorial/10-mahnwesen.png)

1. **Fällige Mahnungen ansehen.** Finanzen → Mahnwesen zeigt jede überfällige Rechnung mit Tagen über Fälligkeit, offenem
   Betrag und nächster Stufe. Vorher prüfen, ob nicht schon gezahlt wurde (Bankabgleich).
   Eine ausgestellte Gutschrift zieht Belegbaum ab: Gemahnt wird nur der Rest, bei voller Gutschrift gar nichts.
2. **Mahnstufen festlegen.** Reiter „Mahnstufen“: nach wie vielen Tagen erinnert oder gemahnt wird, Gebühr, Text und
   Verzugszinsen. Die Gebühr kommt in voller Höhe auf die Rechnung; ein Rabatt auf die ganze Rechnung mindert sie nicht. Die
   mitgelieferten Texte nennen sie. Liegt die Rechnung in einem gesperrten Zeitraum, fällt keine Gebühr an. Zinsen berechnet
   Belegbaum nur auf die offene Rechnung, nicht auf die Gebühr. Eine Teilzahlung zählt zuerst für die Rechnung, dann für die Gebühr.
3. **Mahnlauf starten.** „Mahnlauf starten“ nennt die Anzahl, verschickt nach deinem Ja alle fälligen Mahnungen auf
   einmal und vermerkt sie in der Historie. Ist in den Einstellungen der automatische Mahnlauf an, läuft er täglich von selbst.

## Kapitel 7: Ausgaben und E-Rechnungen empfangen

![Ausgaben mit „E-Rechnung importieren“ und „Ausgabe erfassen“](media/tutorial/11-ausgaben.png)

1. **Ausgabe erfassen.** Finanzen → Ausgaben → „Ausgabe erfassen“: Betrag, Steuer, Kategorie, Datum und der Beleg als
   PDF oder Bild, am Handy mit „Foto aufnehmen“. Mehr dazu unter [Belege im Einzelnen](#belege-im-einzelnen).
   „Bezahlt am“ ist mit dem Belegdatum vorbelegt; leer heißt, die Ausgabe ist noch offen.
   Bar bezahlt? Dann hilft das [Kassenbuch](#kassenbuch-im-einzelnen).
   Weiterberechenbare Ausgaben kannst du später einem Kunden in Rechnung stellen.
   Hast du in einer anderen Währung bezahlt, wähl sie aus und trag den [abgebuchten Betrag](#fremdwährung-im-einzelnen) dazu ein.
2. **E-Rechnung empfangen.** „E-Rechnung importieren“ liest XRechnung oder ZUGFeRD, füllt Lieferant, Beträge und Steuer
   aus und legt die Originaldatei unverändert ins Archiv. Seit 2025 müssen Unternehmen in Deutschland E-Rechnungen
   empfangen können. Ein eigenes Postfach für eingehende E-Rechnungen richtest du unter Einstellungen →
   E-Rechnungs-Postfach ein.
3. **Lieferanten anlegen.** Arbeit → Lieferanten → „Lieferant“; dort schreibst du auch Bestellungen. Beim Import erkennt
   Belegbaum Lieferanten an USt-IdNr. oder Namen, nie an der IBAN.

### Belege im Einzelnen

- **Anhängen:** Im Formular der Ausgabe wählst du eine oder mehrere Dateien (PDF, JPEG, PNG oder WebP, je höchstens 15 MB) oder
  ziehst sie dorthin. Am Handy öffnet „Foto aufnehmen“ die Kamera. Belegbaum verkleinert solche Fotos und entfernt dabei den
  Aufnahmeort. Dateien, die du auswählst, bleiben unverändert.
- **Im Archiv:** Mit dem Speichern kommt der Beleg in das unveränderbare Archiv. Entfernst du ihn von der Ausgabe, bleibt er
  dort erhalten. Sieh dir die Datei deshalb vorher an.
- **Fehlende Belege:** „Ohne Beleg“ über der Liste zeigt, wo noch etwas fehlt. Eine E-Rechnung ist selbst der Beleg. Für
  Ausgaben wie die Miete laut Vertrag setzt du im Formular den Haken „Kein eigener Beleg“. Ausgaben in einem gesperrten Zeitraum
  stehen nicht in dieser Übersicht: Dort lässt sich kein Beleg mehr ergänzen. Schau also vor der Monatssperre hinein.
- **Aus dem Postfach:** Mit „PDF und Bilder als Entwurf übernehmen“ (Einstellungen → E-Rechnungs-Postfach) sammelt Belegbaum
  auch Rechnungen, die keine E-Rechnung sind. Sie warten über der Liste der Ausgaben. „Übernehmen“ öffnet das Formular mit Absender,
  Betreff und Datum der Mail, den Betrag trägst du ein. Dateien, die kein Beleg sind (etwa AGB), entfernst du vorher.
  „Verwerfen“ löscht den Entwurf, die Mail bleibt im Postfach. Es zählen nur Mails, die nach dem Einschalten ankommen. Sind 200 Entwürfe offen, warten
  weitere Mails im Postfach, bis du welche übernimmst oder verwirfst.
- **Papier:** Ob du den Papierbeleg nach dem Foto wegwerfen darfst, hängt von deinem Ablauf und seiner Beschreibung in der
  Verfahrensdokumentation ab. Klär das mit deiner Steuerberatung und heb das Papier bis dahin auf.

### Fremdwährung im Einzelnen

Alle Berichte rechnen in der Währung deiner Firma. Bei Belegen in einer anderen Währung brauchen sie eine Umrechnung:

- **Ausgabe:** Wähl im Formular die Währung und trag bei „Betrag in EUR“ ein, was die Bank abgebucht hat. Die Steuer rechnet Belegbaum im
  selben Verhältnis um. Beispiel: Auf der Rechnung stehen 119,00 USD, davon 19,00 USD Steuer. Die Bank bucht 110,67 € ab. Dann zählen
  110,67 €, davon 17,67 € Steuer. Änderst du später Betrag oder Währung, trag den abgebuchten Betrag neu ein.
- **Ausländische Steuer:** Als Vorsteuer abziehen kannst du nur deutsche Umsatzsteuer. Steht auf dem Beleg zum Beispiel Schweizer Mehrwertsteuer, trag
  bei „davon Steuer“ 0 ein. Die Umsatzsteuer-Voranmeldung nennt dir Belege, bei denen du das prüfen solltest.
- **Rechnung:** Trag im Formular den Wechselkurs ein. Steht unter Einstellungen → Wechselkurse einer für diese Währung, schlägt Belegbaum ihn vor.
  Auf der Rechnung erscheint der Kurs nicht. Deshalb kannst du ihn auch nach dem Ausstellen noch eintragen oder ändern: in der Rechnung über
  „Kurs eintragen“ oder den Stift neben „Wechselkurs“. Eine Gutschrift bekommt denselben Kurs wie ihre Rechnung, damit sich beide aufheben.
- **Wenn etwas fehlt:** Der Beleg zählt dann in keinem Bericht und nicht im Dashboard. Beide nennen ihn und führen mit einem Klick dorthin. Unter
  Finanzen → Ausgaben zeigt „Ohne Umrechnung“ alle Ausgaben, denen der Betrag fehlt.
- **Gesperrter Zeitraum:** Liegt der Beleg oder eine seiner Zahlungen in einem gesperrten Zeitraum, lässt sich nichts mehr nachtragen. Sieh
  deshalb vor dem Sperren nach, ob ein Bericht noch etwas nennt.
- **Umsatzsteuer:** Das Finanzamt will in der Regel den amtlichen Monatskurs
  ([§ 16 Abs. 6 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html)). Belegbaum rechnet mit dem Kurs, den du einträgst, und bei Ausgaben mit dem Betrag der Bank.
  Sprich das mit deiner Steuerberatung ab, wenn du viele solche Belege hast.

## Kapitel 8: Automatisch erledigen

1. **Wiederkehrende Rechnung.** Verkauf → Wiederkehrend → „Neue Vorlage“: Kunde, Positionen, Rhythmus (z. B. monatlich).
   Belegbaum erzeugt die Rechnungen zum Termin; „Fällige jetzt erzeugen“ stößt es von Hand an. Dasselbe gibt es für
   Angebote und Ausgaben. Beginnt eine monatliche Vorlage am 31., kommt sie in kürzeren Monaten am letzten Tag, danach
   wieder am 31. „Leistungszeitraum auf der Rechnung“ legt fest, was jede Rechnung nennt: Bei monatlicher
   Rechnung zum 1. März ergibt „Im Voraus“ den 01.03. bis 31.03., „Im Nachhinein“ den 01.02. bis 28.02. Ältere Vorlagen
   tragen den Hinweis „Leistungszeitraum fehlt“, bis du ihn dort auswählst; Rechnungen für
   innergemeinschaftliche Lieferungen bleiben so lange Entwürfe.
2. **Erinnerung vor Fälligkeit.** Einstellungen → Firma & Nummern → Zahlungserinnerungen: eine freundliche Mail einige
   Tage vor Fälligkeit. Das spart oft die erste Mahnung.

## Kapitel 9: Projekte und Zeiterfassung

![Zeiterfassung mit Timer, Einträgen und „Auswahl abrechnen“](media/tutorial/12-zeiterfassung.png)

1. **Projekt anlegen.** Arbeit → Projekte → „Neues Projekt“ mit Kunde, Stundensatz und Budget. Aufgaben verwaltest du
   als Liste oder Tafel unter Arbeit → Aufgaben.
2. **Zeit erfassen.** Arbeit → Zeiterfassung: Projekt und Beschreibung wählen, „Timer starten“; oder nachträglich mit
   „Zeit erfassen“.
3. **Zeiten abrechnen.** Offene Einträge anhaken, „Auswahl abrechnen“: Daraus entsteht ein Rechnungsentwurf mit einer
   Position je Eintrag. Der Leistungszeitraum reicht vom ersten bis zum letzten abgerechneten Tag.

## Kapitel 10: Monatsabschluss und GoBD

![Archiv & GoBD: Integrität bestätigt, Hash-Kette, archivierte Belege](media/tutorial/13-archiv.png)

1. **Berichte lesen.** System → Berichte: Gewinn und Verlust, offene Posten nach Alter, Umsatzsteuer je Zeitraum und
   eine eigene Auswertung. Das Jahr wählst du oben im Bericht, im Januar also auch noch das alte. Jede Tabelle lässt sich als CSV laden. Die Umsatzsteuer nennt je Steuersatz dieselben Beträge
   wie deine Rechnungen, Rabatte sind abgezogen. Sie ordnet nach dem Rechnungsdatum zu: Eine Rechnung vom Januar für eine Leistung
   im Dezember steht im Januar, gehört fürs Finanzamt aber meist in den Dezember. Unter der Tabelle steht, welche Rechnungen
   das betrifft. Die Kennzahlen für das Finanzamt mit der Zuordnung nach Leistung nennt die [Umsatzsteuer-Voranmeldung](#umsatzsteuer-voranmeldung-im-einzelnen), sobald du sie einschaltest.
   Gutschriften mindern Umsatz und offene Posten. In den offenen Posten steht eine Gutschrift mit negativem Betrag bei ihrer Rechnung.
   Hatte der Kunde schon bezahlt, schuldest du ihm das Geld, bis du die Rückzahlung als Zahlung auf der Gutschrift erfasst.
   Unter den schon bezahlten Betrag lässt sich eine ausgestellte Rechnung nicht verringern: Schreib über die Differenz eine Gutschrift und
   erfass die Rückzahlung darauf. Aus früheren Versionen kann es solche Rechnungen geben; was du dem Kunden dafür schuldest, steht bei den offenen Posten.
   Entwürfe und Proforma-Rechnungen zählen nicht mit.
   „Gewinn & Verlust“ und das Diagramm im Dashboard zählen jede Zahlung in dem Monat, in dem das Geld einging. Es gilt das
   Zahlungsdatum, das du einträgst, auch wenn du die Zahlung erst später erfasst. Teilzahlungen zählen einzeln, auch solche auf
   Proforma-Rechnungen. Eine Rechnung mit Zahlungen lässt sich nicht stornieren, denn das Geld ist da: Schreib eine Gutschrift. War die Zahlung ein
   Versehen, lösch sie zuerst. Bei einer Schlussrechnung gibt eine Gutschrift die Anzahlungen nicht frei: Lösch dafür die Zahlungen,
   storniere die Rechnung und erfass das Geld mit demselben Datum neu. Aus früheren Versionen kann es stornierte Rechnungen mit Zahlungen geben; ihr Geld zählt mit. Eine Zahlung ohne Rechnung
   zählt als Einnahme in deiner Währung. Rückzahlungen und Zahlungen in Fremdwährung lassen sich deshalb nicht von ihrem
   Beleg lösen. Ausgaben stehen im Monat des Belegdatums, alle Beträge sind brutto.
   Einnahmen und Ausgaben nach Zahlungsdatum zeigt die [EÜR-Übersicht](#eür-übersicht-im-einzelnen), sobald du sie einschaltest.
2. **Für die Steuerberatung exportieren.** Einstellungen → Export & DATEV: Berater- und Mandantennummer eintragen, dann
   den DATEV-Buchungsstapel laden. Rechnungen, Ausgaben und Zahlungen gibt es zusätzlich als CSV. Was der Stapel enthält
   und was nicht, steht im [Abschnitt zum DATEV-Export](#datev-export-im-einzelnen).
3. **Archiv prüfen.** System → Archiv & GoBD → „Neu prüfen“: Jede Belegversion ist per Hash mit der vorherigen verknüpft.
   Grün heißt, dass nichts nachträglich verändert wurde. „Verfahrensdokumentation“ erzeugt die Vorlage mit deinen
   Firmendaten.
4. **Monat sperren.** Vorher unter Finanzen → Ausgaben → „Ohne Beleg“ und „Ohne Umrechnung“ nachsehen, ob noch etwas fehlt. Dann Einstellungen → Firma & Nummern → Periodensperre: Sperrdatum wählen, Grund eintragen, „Sperre
   speichern“. Belege bis zu diesem Datum lassen sich nicht mehr ändern oder löschen; wer es versucht, bekommt den
   Hinweis „Diese Periode ist gesperrt (GoBD)“. Ein Versehen kann der Eigentümer innerhalb von 24 Stunden mit Begründung zurücknehmen;
   danach rückt die Sperre nur noch vor.

**Nach einem Update.** Seit Version 0.9.0 sind einige Rechenfehler behoben worden. Sind Belege von dir betroffen, steht im Dashboard ein
Hinweis mit dem Link „Betroffene Belege ansehen“. Dort steht zu jedem Fehler, was falsch war, welche Belege es betrifft und was du tun kannst.
Hast du Zahlen daraus schon ans Finanzamt oder an die Steuerberatung gegeben, vergleich sie. Belegbaum ändert davon nichts von
selbst. Ohne Hinweis bist du nicht betroffen. Die ganze Liste, auch mit dem, was Belegbaum nicht erkennen kann:
[Nach dem Update](nach-dem-update.md).

![Berichte: Gewinn- und Verlustrechnung nach Monaten](media/tutorial/15-berichte.png)

### DATEV-Export im Einzelnen

**Vorschau, nicht steuerlich geprüft.** Sprich Konten und den ersten Import mit deiner Steuerberatung ab.

- **Enthalten** sind ausgestellte Rechnungen, Gutschriften, Ausgaben und gewährtes Skonto des Zeitraums. Entwürfe,
  Proforma-Rechnungen und stornierte Rechnungen fehlen, Zahlungen ebenso. Fremdwährungsrechnungen rechnet Belegbaum mit dem
  Kurs der Rechnung um, bei Ausgaben nimmt es den abgebuchten Betrag.
- **Bruttobeträge:** Jede Rechnung ergibt eine Buchung je Steuersatz, Forderungen an Erlöse. DATEV rechnet die
  Umsatzsteuer über das Automatikkonto selbst heraus. Bei Ausgaben steht dafür der Steuerschlüssel 9 (19 %) oder
  8 (7 %) in der Buchung.
- **Ausgaben mit mehreren Steuersätzen:** Eine Ausgabe speichert nur Brutto und Steuer. Passt die Steuer weder zu 19 %
  noch zu 7 %, teilt Belegbaum den Betrag in einen Teil mit 19 % und einen ohne Steuer auf. Vorsteuer und Gesamtbetrag
  stimmen dann, die Aufteilung auf die Sätze nicht. Belegbaum nennt diese Ausgaben zum Prüfen: Ausländische Steuer unter
  19 % sieht genauso aus, ist aber keine deutsche Vorsteuer.
- **Leistung in einem anderen Monat:** Die Datei enthält nur das Rechnungsdatum. Liegt die Leistung in einem anderen Monat, nennt
  Belegbaum die Rechnung nach dem Laden. Gib das weiter, damit die Umsatzsteuer im richtigen Monat landet. DATEV hat dafür das
  Feld „Leistungsdatum“, will es aber nur nach Absprache mit der Steuerberatung
  ([Formatbeschreibung](https://developer.datev.de/de/file-formats/details/datev-format/format-description/booking-batch), Felder 115
  und 116, gelesen am 29.12.2026). Belegbaum lässt es deshalb leer.
- **Gutschrift auf eine bezahlte Rechnung:** In der Datei steht sie mit ihrem eigenen Datum. Die Umsatzsteuer sinkt bei Soll-Versteuerung aber erst mit der
  Rückzahlung. Liegt die in einem anderen Monat oder fehlt sie noch, nennt Belegbaum die Gutschrift nach dem Laden.
- **Reverse Charge:** Das Konto richtet sich nach USt-IdNr. und Land des Kunden (Inland, EU, Drittland). Ohne beides gilt der
  Kunde als deutsch.
- **Umsatzsteuer-Fall der Ausgabe:** Ausgaben, bei denen du die Steuer selbst schuldest (§ 13b, Waren aus der EU), bucht Belegbaum
  ohne Steuerschlüssel und nennt sie zum Prüfen. Einfuhrumsatzsteuer fehlt im Stapel und wird ebenfalls genannt.
- **Kleinunternehmer:** Rechnungen nach § 19 UStG laufen auf 8192 (SKR 03) oder 4184 (SKR 04), Ausgaben ohne Steuerschlüssel.
- **Konten:** Unter „DATEV-Konten“ wählst du SKR 03 oder SKR 04. Leere Felder nutzen das graue Standardkonto. Alle Ausgaben
  laufen auf ein Konto; Lieferant und Kategorie stehen im Buchungstext, damit die Kanzlei umbuchen kann.
- **Skonto** bucht Belegbaum am Tag der Zahlung auf die Konten für gewährte Skonti: 8736 (19 %), 8731 (7 %) und 8730 (ohne
  Steuer) im SKR 03, 4736, 4731 und 4730 im SKR 04; Reverse Charge und EU-Umsätze haben eigene. Diese Konten sind fest. Die Zahlung selbst fehlt im
  Stapel. Sag deiner Steuerberatung, dass das Skonto schon gebucht ist, sonst zieht sie es beim Buchen des Kontoauszugs ein zweites Mal ab.
- **Zeitraum:** höchstens ein Kalenderjahr je Datei, weil die Buchungszeilen nur Tag und Monat enthalten. Ein abweichendes
  Wirtschaftsjahr wird nicht unterstützt.
- **Nicht buchbare Belege** nennt Belegbaum nach dem Laden mit Grund: andere Steuersätze als 19 %, 7 % und 0 %, Belege in
  Fremdwährung [ohne Kurs oder umgerechneten Betrag](#fremdwährung-im-einzelnen) und steuerfreie Rechnungen an EU-Kunden ohne gültige USt-IdNr., außerdem Umsatzsteuer ans Finanzamt. Gib sie gesondert an die Steuerberatung.
- **Mahngebühren** laufen immer auf das Konto „Erlöse 0 %“ (8200 im SKR 03, 4200 im SKR 04), auch bei steuerfreien
  Auslandsrechnungen und bei Kleinunternehmern. Gebühren, die vor Version 0.10 entstanden sind, erkennt Belegbaum nicht;
  sie laufen weiter auf das Konto der Rechnung.
  Die Gebühr zu einer Anzahlungsrechnung zieht die Schlussrechnung nicht ab, sie bleibt dort geschuldet.
- **Prüfen lassen:** Anzahlungsrechnungen werden wie normale Rechnungen gebucht. Kläre auch, ob deine Steuerberatung für
  Mahngebühren ein eigenes Konto führt.

Grundlage sind die [Formatbeschreibung von DATEV](https://developer.datev.de/de/file-formats/details/datev-format/format-description/booking-batch)
(Buchungsstapel, Version 13), die DATEV-Kontenrahmen SKR 03 und SKR 04 (Stand 2026) und die Steuerschlüssel-Tabelle von
DATEV. In einem DATEV-Programm wurde der Import noch nicht erprobt.

### Kleinunternehmer im Einzelnen

**Vorschau, nicht steuerlich geprüft.** Klär mit deiner Steuerberatung, ob und ab wann die Regelung für dich gilt.

- **Einschalten:** Einstellungen → Firma & Nummern → Kleinunternehmer. Ab Werk ist der Schalter aus. „Gilt ab“ und „Gilt
  bis“ brauchst du nur, wenn du wechselst. Wechselst du erst jetzt, trag unter „Gilt ab“ den ersten Tag ein. Bleibt das Feld
  leer, gilt die Regelung auch für die Vergangenheit: Umsatzsteuer-Bericht und DATEV-Export lassen dann die Vorsteuer aller
  früheren Jahre weg, auch in gesperrten Monaten. Belegbaum fragt deshalb vor dem Speichern nach. Warst du schon immer
  Kleinunternehmer, bestätige die Frage.
- **Auf dem Beleg:** PDF und öffentlicher Link zeigen den Betrag in einer Summe, ohne Steuersatz, mit dem Hinweis auf § 19
  UStG. In XRechnung und ZUGFeRD steht die Rechnung als steuerbefreit (Kategorie E) mit diesem Grund.
- **Pflichtangaben:** Name und Anschrift von dir und dem Kunden, deine Steuernummer oder USt-IdNr., Datum, Leistung und Betrag
  mit Hinweis (§ 34a UStDV). Das Leistungsdatum ist für dich keine Pflicht, Belegbaum mahnt es deshalb nicht an.
- **Wechsel:** Es zählt, wann du geleistet hast (Ende des Leistungszeitraums). Ohne Leistungsdatum zählt das Belegdatum. Bist
  du bis 31.12. Kleinunternehmer und schreibst im Januar die Rechnung für Dezember, bleibt sie ohne Umsatzsteuer.
- **Vorhandene Belege** ändert der Schalter nicht, auch keine Entwürfe und Angebote. Passt ein Entwurf nicht zur Regelung,
  warnt Belegbaum vor dem Ausstellen; die Sammelaktion stellt ihn nicht aus. Im Entwurf änderst du die „Steuerart“. Die Gutschrift zu einer alten Rechnung behält deren Umsatzsteuer.
- **Regelung endet:** Lass den Schalter an und trag unter „Gilt bis“ den letzten Tag ein. Schaltest du ganz aus, rechnen
  Umsatzsteuer-Bericht und DATEV-Export auch für die frühere Zeit wieder mit Vorsteuer.
- **Anzahlungen** und Schlussrechnung behalten die Steuerart des Angebots. Soll sie wechseln, lösch den Entwurf der Anzahlung,
  ändere das Angebot (nach der Annahme: schreib ein neues) und erstell die Anzahlung noch einmal. Eine Anzahlung mit Umsatzsteuer lässt sich nicht
  in einer Rechnung ohne Umsatzsteuer anrechnen. Fällt der Wechsel dazwischen, frag deine Steuerberatung.
- **Wiederkehrende Rechnungen** richten sich bei jedem Lauf neu nach der Regelung. Die Steuersätze in Vorlagen und Produkten
  bleiben gespeichert und gelten wieder, wenn sie endet.
- **Kunden im Ausland:** Steht beim Kunden „Reverse-Charge“ und sitzt er im Ausland, bleibt es dabei, denn § 19 UStG gilt nur
  für Umsätze im Inland. Innergemeinschaftliche Lieferungen und Ausfuhren laufen als Kleinunternehmer-Rechnung. Verkaufst
  du neue Fahrzeuge in die EU, gilt § 19 UStG nicht: Wähl die Steuerart selbst.
- **Ausgaben:** Vorsteuer kannst du nicht abziehen. Umsatzsteuer-Bericht und DATEV-Export lassen sie für die Zeit der Regelung weg.
- **CSV-Import:** Ein leerer Steuersatz heißt dann „ohne Umsatzsteuer“. Steht in der Datei ein Satz, behält der Beleg ihn, und
  der Import weist darauf hin.
- **Umsatzgrenzen:** Belegbaum rechnet mit und warnt auf dem Dashboard, sobald du 80 % einer Grenze erreicht hast und wenn du
  darüber bist. Umstellen musst du selbst. Abschalten kannst du die Warnung in den Einstellungen bei „Kleinunternehmer“.
  - *25.000 € im Vorjahr:* Liegst du darüber, berechnest du ab dem 1. Januar Umsatzsteuer.
  - *100.000 € im laufenden Jahr:* Schon die Zahlung, mit der du darüber kommst, ist voll steuerpflichtig, ebenso ältere Rechnungen,
    die erst danach bezahlt werden. Diese Rechnungen ändert Belegbaum nicht. Geh sie mit deiner Steuerberatung durch.
  - *Im ersten Jahr* gelten die 25.000 € sofort. Trag dafür den Beginn unter „Selbstständig seit“ ein.
- **Was für die Grenzen zählt:** Zahlungen am Tag des Eingangs, ohne Umsatzsteuer, auch Anzahlungen. Geld ohne ausgestellte
  Rechnung zählt voll. Außen vor bleiben Mahngebühren, Verkäufe aus dem Anlagenverzeichnis (wenn es eingeschaltet ist) und
  Reverse-Charge-Leistungen an Kunden im Ausland. Stehen auf der Verkaufsrechnung noch andere Posten, zählt sie ganz mit.
- **Was Belegbaum nicht wissen kann:** Umsätze, die hier nicht eingetragen sind, zum Beispiel aus einem anderen Programm, aus einem
  zweiten Gewerbe oder aus der Zeit vor dem Umstieg. Rechne sie dazu. Manche steuerfreien Umsätze (§ 19 Abs. 2 UStG) zählen nicht,
  Belegbaum zählt sie aber mit und warnt dann zu früh. Führst du die Firma nicht in Euro, warnt es gar nicht.

Durchgerechnet: 5 Illustrationen zu 80 € und ein Nutzungsrecht zu 100 € sind 500 €. Bei 10 % Rabatt zahlt der Kunde 450 €.
Mit 30 % Anzahlung auf ein Angebot über 1.000 € sind es erst 300 €, dann 700 €.

Quellen: [§ 19 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html),
[§ 34a UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__34a.html) und das
[BMF-Schreiben vom 18.03.2025](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-03-18-sonderregelung-kleinunternehmer.html)
(Abschnitte 14.7a, 19.1, 19.2 und 19.7 UStAE), gelesen am 28.12.2026, zu den Umsatzgrenzen am 02.01.2027.

### EÜR-Übersicht im Einzelnen

**Vorschau, nicht steuerlich geprüft.** Sprich die Zahlen mit deiner Steuerberatung ab, bevor du sie überträgst.

Die Übersicht hilft beim Ausfüllen der Anlage EÜR. Sie ist für alle gedacht, die ihren Gewinn mit der
Einnahmenüberschussrechnung ermitteln und keine Bilanz aufstellen. An das Finanzamt schickt Belegbaum nichts.

- **Einschalten:** Einstellungen → Firma & Nummern → EÜR-Übersicht. Danach gibt es unter Berichte den Reiter „EÜR“.
- **Formular des Jahres:** Die Zeilennummern sind für 2025 und 2026 hinterlegt. Das Formular für 2027 war am 30.12.2026 noch
  nicht veröffentlicht. Die Beträge für 2027 rechnet Belegbaum trotzdem aus und sagt im Bericht, dass die Zeilen fehlen.
- **Es zählt der Tag der Zahlung.** Eine Rechnung vom November, die der Kunde im Januar bezahlt, gehört ins neue Jahr. Bei
  Teilzahlungen zählt jeder Teil in seinem Jahr. „Gewinn & Verlust“ rechnet anders: brutto, und
  Ausgaben zählen dort am Belegdatum.
- **Zahlungsdatum der Ausgaben:** Bei Ausgaben ohne Angabe nimmt die Übersicht das Belegdatum und nennt ihre Anzahl. Prüf
  vor allem Belege rund um den Jahreswechsel, und zwar bevor du das Jahr sperrst: Danach bleibt es beim Belegdatum. Offene
  Ausgaben zählen nicht mit. Du kannst sie auch nach der Sperre als bezahlt eintragen, mit einem Datum nach dem Sperrdatum.
- **Mit Umsatzsteuer:** Einnahmen und Ausgaben stehen netto. Vereinnahmte Umsatzsteuer und gezahlte Vorsteuer haben eigene Zeilen.
- **Geld ohne ausgestellte Rechnung:** Zahlungen ohne Rechnung, auf eine Proforma-Rechnung oder auf eine stornierte Rechnung stehen
  brutto in einer eigenen Zeile. Wie viel Umsatzsteuer darin steckt, sagt erst eine Rechnung. Die Voranmeldung nennt dieselben Zahlungen als Hinweis.
- **Zahlungen ans Finanzamt:** Trag deine Umsatzsteuer-Vorauszahlungen als Ausgabe mit der Kategorie „Umsatzsteuer ans
  Finanzamt“ ein, Erstattungen mit Minus. Was zwischen dem 1. und 10. Januar fließt, rechnet Belegbaum zum alten Jahr. Richtig
  ist das nur, wenn der Betrag auch in diesen Tagen fällig war. Eine verspätete Zahlung ordnest du selbst dem neuen Jahr zu.
- **Kleinunternehmer:** Einnahmen und Ausgaben stehen brutto, die Einnahmen in Zeile 12. Leistungen, die im Ausland steuerbar
  sind, stehen zusätzlich in Zeile 13. Umsätze aus der Zeit vor dem Wechsel behalten ihre Umsatzsteuer.
- **Bewirtung:** 70 % der Kosten sind abziehbar, die übrigen 30 % nennt die Übersicht daneben. Die Vorsteuer zählt ganz.

| Kategorie | Zeile 2025 | Zeile 2026 |
|---|---|---|
| Material | 27 | 29 |
| Fremdleistungen | 29 | 30 |
| Miete | 39 | 40 |
| Telefon/Internet | 43 | 44 |
| Reisekosten (Übernachtung, Nebenkosten) | 44 | 45 |
| Weiterbildung | 45 | 46 |
| Steuer- und Rechtsberatung | 46 | 47 |
| Versicherungen/Beiträge | 49 | 50 |
| Software/Abos | 50 | 51 |
| Bürobedarf | 51 | 52 |
| Werbung | 54 | 55 |
| Vorsteuer aus allen Ausgaben | 57 | 58 |
| Umsatzsteuer ans Finanzamt | 58 | 59 |
| Sonstiges, ohne Kategorie | 60 | 61 |
| Bewirtung | 63 | 64 |
| Fahrzeugkosten, Bahn, Flug, Taxi | 70 | 71 |

**Nicht enthalten:** Privatanteile, Entnahmen und Einlagen, Kilometer-, Verpflegungs- und
Homeoffice-Pauschalen, abweichende Wirtschaftsjahre. Ausgaben über 800 € netto zählen voll, solange du sie nicht als Anlage
erfasst. Wie das geht, steht unter [Anlagenverzeichnis](#anlagenverzeichnis-im-einzelnen). Zahlungen in Fremdwährung rechnet sie mit dem Kurs der Rechnung um,
bei Ausgaben zählt der abgebuchte Betrag. [Fehlt die Umrechnung](#fremdwährung-im-einzelnen), zählt der Beleg nicht mit und wird genannt.

Durchgerechnet: Ein Kunde zahlt 1.190 €, davon sind 1.000 € Einnahme und 190 € Umsatzsteuer. Du bezahlst Büromaterial für
119 € und ein Geschäftsessen für 119 €. Abziehbar sind 100 € Büromaterial, 70 € Bewirtung und 38 € Vorsteuer. Einnahmen
minus Ausgaben ergibt 1.190 € − 208 € = 982 €.

Quellen: [§ 4](https://www.gesetze-im-internet.de/estg/__4.html), [§ 6](https://www.gesetze-im-internet.de/estg/__6.html),
[§ 9b](https://www.gesetze-im-internet.de/estg/__9b.html) und [§ 11 EStG](https://www.gesetze-im-internet.de/estg/__11.html),
Vordruck und Anleitung zur Anlage EÜR
[2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2026-09-01-anlage-EUER-2026.pdf?__blob=publicationFile&v=4)
(BMF-Schreiben vom 01.09.2026) und
[2025](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2025-08-29-anlage-EUER-2025.pdf?__blob=publicationFile&v=3)
(BMF-Schreiben vom 29.08.2025), gelesen am 28.12.2026.

### Umsatzsteuer-Voranmeldung im Einzelnen

**Vorschau, nicht steuerlich geprüft.** Sprich die Zahlen mit deiner Steuerberatung ab, bevor du sie abgibst.

Der Bericht nennt für einen Monat oder ein Quartal die Kennzahlen des amtlichen Vordrucks. Du tippst sie bei ELSTER ab, Belegbaum
übermittelt nichts. Es gibt ihn für 2026 und 2027 und nur für Firmen, deren Währung der Euro ist.

- **Einschalten:** Einstellungen → Firma & Nummern → Umsatzsteuer-Voranmeldung. Danach gibt es unter Berichte den Reiter
  „Voranmeldung“ und bei Ausgaben das Feld „Umsatzsteuer-Fall“. „Einzelne Belege (CSV)“ zeigt, woraus sich jede Zahl zusammensetzt.
- **Soll-Versteuerung (Normalfall):** Es zählt der letzte Tag der Leistung, ohne Angabe das Rechnungsdatum. Eine Leistung vom
  28.11. gehört in den November, auch wenn du die Rechnung erst im Dezember schreibst. Zahlt der Kunde vor der Leistung,
  zählt das Geld an dem Tag, an dem es ankommt.
- **Ist-Versteuerung:** Hat dein Finanzamt sie genehmigt, setz den Haken „Ich versteuere nach Zahlungseingang“. Dann zählt der Tag, an dem
  dein Kunde bezahlt, bei Teilzahlungen jeder Teil für sich. Hast du gewechselt, trag das Datum ein: Leistungen davor
  zählen weiter nach der alten Regel. Den Wechsel hält Belegbaum im Protokoll fest.
- **Anzahlung und Schlussrechnung:** Die Anzahlung zählt, wenn das Geld da ist. Die Schlussrechnung zählt mit ihrem Leistungsdatum
  und nur mit dem Rest.
- **Teilleistungen:** Sind Teile einzeln vereinbart und wiederkehrend, etwa eine monatliche Wartung, zählt jeder Teil in seinem Monat.
  Schreib dafür je Teil eine Rechnung mit eigenem Leistungsdatum. Eine Rechnung über mehrere Monate zählt als Ganzes am letzten Tag.
- **Rechnung kommt später als die Leistung:** Schreibst du im Januar eine Rechnung für Dezember, ändert sich die Voranmeldung für
  Dezember. Der Bericht nennt die Rechnung in beiden Monaten und sagt dazu, ob der frühere Monat gesperrt ist. Hast du die
  Voranmeldung schon abgegeben, musst du sie berichtigen (§ 153 AO). Die Periodensperre richtet sich weiter nach dem Rechnungsdatum.
- **EU-Kunden:** Lieferungen (41) zählen mit dem Rechnungsdatum, spätestens im Monat nach der Lieferung, Leistungen (21) mit dem
  Leistungsdatum. Das gilt auch bei Ist-Versteuerung.
- **Skonto** mindert die Umsatzsteuer an dem Tag, an dem der Kunde mit Abzug bezahlt. Der frühere Zeitraum bleibt, wie er war.
- **Gutschrift, Rechnung noch offen:** Bei Soll-Versteuerung mindert sie die Umsatzsteuer mit ihrem eigenen Datum, auch wenn die Rechnung aus einem
  früheren Zeitraum ist.
- **Gutschrift, Rechnung schon bezahlt:** Die Umsatzsteuer sinkt erst an dem Tag, an dem du das Geld zurückzahlst
  ([Umsatzsteuer-Anwendungserlass](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=61),
  Abschnitt 17.1 Abs. 2 Satz 3, gelesen am 02.01.2027). Erfass die Rückzahlung als Zahlung zur Gutschrift, sonst zählt sie nicht. War die Rechnung nur
  zum Teil bezahlt, zählt der offene Teil mit der Gutschrift und der Rest mit der Rückzahlung. Bei Altbelegen gilt das auch für Geld, das vor der
  Übernahme kam.
- **Gutschrift mit einer anderen Rechnung verrechnet:** Das gilt als Zahlung an dem Tag, an dem ihr verrechnet. Erfass den Betrag an diesem Tag zweimal: als
  Zahlung zur Gutschrift und als Zahlung zur anderen Rechnung.
- **Gutschrift bei Ist-Versteuerung und bei Anzahlungen:** Sie zählt erst, wenn du das Geld zurückgezahlt und die Zahlung erfasst hast, bei Anzahlungen mit
  Soll-Versteuerung spätestens mit der Schlussrechnung.
- **Vorsteuer:** Es zählt das Datum der Ausgabe, auch wenn du noch nicht bezahlt hast.
- **Umsatzsteuer-Fall der Ausgabe:** Bei Leistungen aus dem Ausland, etwa Hosting oder Software, steht oft keine Umsatzsteuer auf der
  Rechnung. Du schuldest sie dann selbst und ziehst sie meist im selben Zug als Vorsteuer ab. Wähl den passenden Fall, dann trägt
  Belegbaum beides ein. Empfangene E-Rechnungen setzen den Fall nicht von selbst; der Bericht nennt, wie viele fehlen.
- **Kleinunternehmer:** Vorsteuer zählt nicht. Steuer, die du als Leistungsempfänger schuldest, steht trotzdem im Bericht.

| Kennzahl | Woher die Zahl kommt |
|---|---|
| 81, 86, 35/36 | Rechnungen mit 19 %, 7 % und anderen Sätzen |
| 41 | innergemeinschaftliche Lieferungen |
| 21 | Reverse Charge an Unternehmen in der EU |
| 60 | Reverse Charge an Kunden in Deutschland |
| 45 | Reverse Charge an Kunden außerhalb der EU |
| 43, 48 | Ausfuhren; steuerfreie Umsätze als Kleinunternehmer |
| 46/47, 84/85 | Ausgaben mit § 13b: aus der EU, alle anderen |
| 89, 93 | Waren aus der EU zu 19 % und 7 % |
| 66 | Vorsteuer aus gewöhnlichen Ausgaben |
| 61, 62, 67 | Vorsteuer aus EU-Waren, Einfuhr und § 13b |
| 83 | was du zahlst; mit Minus bekommst du es zurück |

**Bitte prüfen:** Über der Tabelle nennt der Bericht, was er nicht zuordnen kann. Bei Positionen mit 0 % auf einer gewöhnlichen
Rechnung kennt er den Grund nicht (etwa Photovoltaik, Kennzahl 87) und lässt sie weg. Ebenso nennt er Zahlungen ohne ausgestellte Rechnung und
Belege, denen der [Wechselkurs oder der umgerechnete Betrag](#fremdwährung-im-einzelnen) fehlt.

**Nicht enthalten:** Sondervorauszahlung (39), falsch ausgewiesene Steuer (69), private Nutzung, Forderungsausfälle und
Berichtigungen nach § 15a UStG. Mahngebühren zählen nicht als Umsatz. Ob eine Vorsteuer abziehbar ist, prüft Belegbaum nicht.

Durchgerechnet für November, Soll-Versteuerung: Du stellst 1.000 € netto mit 19 % in Rechnung (81: 1.000 €, Steuer 190,00 €). Ein
Hoster aus Irland berechnet dir 60 € ohne Umsatzsteuer (46: 60 €, 47: 11,40 €, 67: 11,40 €). Papier kostet 119 €, davon 19 €
Vorsteuer (66: 19,00 €). In Kennzahl 83 stehen 190,00 € + 11,40 € − 11,40 € − 19,00 € = 171,00 €. Bei Ist-Versteuerung
stünden die 190 € erst in dem Monat, in dem dein Kunde bezahlt.

Durchgerechnet zum Jahreswechsel, Soll-Versteuerung: Du arbeitest im Dezember 2026 für 1.000 € netto und schreibst die Rechnung am
5. Januar 2027. Die 190 € gehören in die Voranmeldung für Dezember. Hat der Kunde schon im November 595 € angezahlt, stehen im November
500 € (95 € Steuer) und im Dezember die restlichen 500 € (95 €). Fehlt das Leistungsdatum, zählt der 5. Januar, und die Steuer
landet im falschen Monat. Trag es deshalb immer ein.

Der Vordruck will die Bemessungsgrundlage in vollen Euro und rechnet die Steuer für 19 % und 7 % daraus. Ein paar Cent Abstand
zum Umsatzsteuer-Bericht sind deshalb richtig.

Quellen: [§ 13](https://www.gesetze-im-internet.de/ustg_1980/__13.html), [§ 13b](https://www.gesetze-im-internet.de/ustg_1980/__13b.html),
[§ 15](https://www.gesetze-im-internet.de/ustg_1980/__15.html), [§ 17](https://www.gesetze-im-internet.de/ustg_1980/__17.html),
[§ 18b](https://www.gesetze-im-internet.de/ustg_1980/__18b.html) und [§ 20 UStG](https://www.gesetze-im-internet.de/ustg_1980/__20.html),
[§ 153 AO](https://www.gesetze-im-internet.de/ao_1977/__153.html),
[Umsatzsteuer-Anwendungserlass 13.1, 13.4 und 13.5](https://usth.bundesfinanzministerium.de/usth/2024/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-13/inhalt.html)
(Umsatzsteuer-Handausgabe 2024),
Vordruck USt 1 A mit Anleitung USt 1 E für
[2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf?__blob=publicationFile&v=7)
(BMF-Schreiben vom 29.12.2025) und
[2027](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2026-12-22-vordruckmuster-USt-voranmeldung-2027.pdf?__blob=publicationFile&v=5)
(BMF-Schreiben vom 18.12.2026), gelesen am 29.12.2026.

### Skonto im Einzelnen

**Vorschau, nicht steuerlich geprüft.** Sprich die Zahlen mit deiner Steuerberatung ab.

Skonto ist ein Abzug für schnelle Zahlung, zum Beispiel 2 % innerhalb von 10 Tagen.

- **Einschalten:** Einstellungen → Firma & Nummern → Skonto. Ab Werk ist der Schalter aus. Trägst du dort Satz und Frist ein,
  übernehmen neue Rechnungen beides, auch wiederkehrende und aus Angeboten erzeugte. Vorhandene Rechnungen bleiben, wie sie sind.
- **Auf der Rechnung:** Satz (bis 50 %) und Frist in Tagen ab Rechnungsdatum änderst du je Rechnung; ein leerer Satz heißt kein Skonto. PDF,
  Kundenportal und öffentlicher Link nennen den letzten Tag und den ermäßigten Betrag. XRechnung und ZUGFeRD enthalten das Skonto
  in der amtlichen Schreibweise, die Rechnungsprogramme auslesen können. Steht in deinen Zahlungsbedingungen „ohne Abzug“, warnt der
  Editor. Rechnungen, die von selbst entstehen (wiederkehrende, aus Angeboten), bekommen mit diesem Text kein Skonto. Ändere ihn
  also auch in den Vorlagen.
- **Zahlung erfassen:** „Betrag“ ist das Geld, das ankam. Den Abzug trägst du bei „Abgezogenes Skonto“ ein; „Beträge mit Skonto
  eintragen“ füllt beides aus. Zusammen begleichen sie die Rechnung. Zieht ein Kunde zu spät oder zu viel ab, entscheidest du, ob
  du das annimmst. Ohne Eintrag bleibt der Rest offen und kommt ins Mahnwesen.
- **Bankabgleich:** „Vorschläge prüfen“ erkennt den ermäßigten Betrag, wenn er innerhalb der Frist eingeht und vorher
  nichts gezahlt wurde. Bei allen anderen Umsätzen kannst du den Rest beim Zuordnen von Hand als Skonto buchen.
- **Umsatzsteuer:** Mit dem Skonto sinkt auch die Umsatzsteuer, und zwar im Zeitraum der Zahlung, nicht in dem der Rechnung. Der
  Umsatzsteuer-Bericht zieht beides dort ab und nennt den Betrag. Bei mehreren Steuersätzen verteilt sich das Skonto im
  Verhältnis der Rechnung. Eine berichtigte Rechnung brauchst du nicht. Die EÜR-Übersicht zählt nur das Geld, das ankam.
- **Gutschrift:** Schreibst du eine Rechnung gut, bei der Skonto abgezogen wurde, zieht Belegbaum es in der Gutschrift ab. So
  bekommt der Kunde nur zurück, was er gezahlt hat; durch das Runden der Steuer kann es einen Cent abweichen. Gibt es schon eine
  Gutschrift über den ganzen Betrag, nimmt Belegbaum für die Rechnung kein Skonto mehr an.
- **CSV-Import von Zahlungen:** Die Spalte „Skonto“ ist freiwillig.

**Grenzen:** Es gibt eine Stufe je Rechnung, also nicht „3 % in 7 Tagen, 2 % in 14 Tagen“. Skonto gilt immer für den ganzen
Rechnungsbetrag, nur Mahngebühren bleiben außen vor. Auf Anzahlungsrechnungen, Gutschriften und Proforma-Rechnungen gibt es keins. Online-Zahlungen über Stripe und
PayPal ziehen den vollen Betrag ein. Skonto, das du selbst bei Lieferanten abziehst, erfasst Belegbaum nicht.

Durchgerechnet: Eine Rechnung vom 20.03. über 100 € netto lautet auf 119 €. Bei 2 % Skonto zahlt der Kunde am 02.04. nur
116,62 €. Die 2,38 € Abzug sind 2,00 € netto und 0,38 € Umsatzsteuer. Im März stehen 19,00 € Umsatzsteuer im Bericht, im April
werden 0,38 € abgezogen.

Quellen: [§ 14 Abs. 4 Nr. 7](https://www.gesetze-im-internet.de/ustg_1980/__14.html) und
[§ 17 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html), der
[Umsatzsteuer-Anwendungserlass](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf)
(Stand 13.11.2026, Abschnitte 10.3, 14.5 und 17.1), die
[XRechnung 3.0.2](https://xeinkauf.de/app/uploads/2024/07/302-XRechnung-2024-06-20.pdf) (Feld BT-20, Regel BR-DE-18) und die
DATEV-Kontenrahmen SKR 03 und SKR 04 (Stand 2026), gelesen am 28.12.2026.

### Anlagenverzeichnis im Einzelnen

**Vorschau, nicht steuerlich geprüft.** Sprich Methode und Nutzungsdauer mit deiner Steuerberatung ab.

Was du länger als ein Jahr im Betrieb nutzt, ziehst du meist nicht auf einmal ab, sondern über mehrere Jahre. Das Verzeichnis
rechnet die Beträge aus und nennt die Zeilen der Anlage AVEÜR, die zur Anlage EÜR gehört. Es ist für alle gedacht, die ihren
Gewinn mit der Einnahmenüberschussrechnung ermitteln.

- **Einschalten:** Einstellungen → Firma & Nummern → Anlagenverzeichnis. Danach steht „Anlagen“ unter Finanzen.
- **Erfassen:** Öffne die Ausgabe zum Kauf und klick auf „Als Anlage erfassen“, oder nimm unter Anlagen „Anlage erfassen“. Unten im
  Fenster siehst du die Beträge für jedes Jahr, bevor du speicherst.
- **Mit der Ausgabe verbinden:** Dann zählt in der EÜR-Übersicht die Abschreibung statt des Kaufpreises. Die Vorsteuer bleibt im
  Jahr der Zahlung. Ist die Anlage billiger als die Ausgabe, bleibt der Rest in deren Kategorie. Ohne Verbindung zählt beides.
- **Kosten:** netto, mit Versand und Montage. Kleinunternehmer tragen den Bruttobetrag ein und daneben die enthaltene Umsatzsteuer,
  denn die Grenzen gelten für alle netto.
- **Frühere Anlagen:** Trag den ursprünglichen Kauf ein und dazu den Buchwert am 1. Januar des Jahres, ab dem Belegbaum rechnen soll. Bei Sammelposten
  und Elektrofahrzeugen genügt das Jahr.
- **Verkauft, kaputt oder privat übernommen:** Trag den Tag des Abgangs ein. Der restliche Buchwert zählt dann als Ausgabe. Beim
  Verkauf wählst du die Rechnung aus, damit der Erlös in der richtigen Zeile steht. Bei der Entnahme gibst du den Wert an; um die Umsatzsteuer
  darauf kümmerst du dich selbst.
- **Gesperrte Jahre:** Ist ein Jahr bis zum 31. Dezember gesperrt, lehnt Belegbaum Eingaben ab, die seine Beträge ändern würden.
- **Löschen** ist für Irrtümer gedacht. Jede Änderung steht im Protokoll.

| Methode | Wofür | Regel |
|---|---|---|
| Linear | alles mit Nutzungsdauer | gleiche Beträge, im ersten Jahr nach Monaten (§ 7 Abs. 1 EStG) |
| Sofort | bis 800 € netto, allein nutzbar | voll im Kaufjahr (§ 6 Abs. 2 EStG) |
| Computer und Software | Rechner, Zubehör, Programme | voll im Kaufjahr (BMF-Schreiben vom 22.02.2022) |
| Sammelposten | über 250 € bis 1.000 € netto | je ein Fünftel in fünf Jahren, einheitlich für das ganze Jahr (§ 6 Abs. 2a EStG) |
| Degressiv | Kauf von Juli 2025 bis Ende 2027 | Dreifaches der linearen Rate, höchstens 30 % vom Buchwert (§ 7 Abs. 2 EStG) |
| Elektrofahrzeug | Kauf von Juli 2025 bis Ende 2027 | 75, 10, 5, 5, 3 und 2 % (§ 7 Abs. 2a EStG) |

Bei linear und degressiv kommt auf Wunsch die Sonderabschreibung nach § 7g EStG dazu: bis zu 40 % der Kosten, verteilt auf die ersten
fünf Jahre. Ob dein Gewinn im Vorjahr unter der Grenze von 200.000 € lag, prüft Belegbaum nicht.

Durchgerechnet: Du kaufst im März 2026 eine Kamera für 1.900 € netto und nutzt sie sieben Jahre. Ein volles Jahr ergibt
1.900 € ÷ 7 = 271,43 €. Für 2026 zählen zehn Monate, also 226,19 €. Am Jahresende steht die Kamera mit 1.673,81 € im Verzeichnis.

**Nicht enthalten:** Gebäude und Grundstücke, Investitionsabzugsbetrag, nachträgliche Kosten, private Nutzung, außergewöhnliche Abnutzung
und degressive Abschreibung für Käufe vor Juli 2025. Der DATEV-Export enthält das Verzeichnis nicht.

Quellen: [§ 4](https://www.gesetze-im-internet.de/estg/__4.html), [§ 6](https://www.gesetze-im-internet.de/estg/__6.html),
[§ 7](https://www.gesetze-im-internet.de/estg/__7.html), [§ 7a](https://www.gesetze-im-internet.de/estg/__7a.html) und
[§ 7g EStG](https://www.gesetze-im-internet.de/estg/__7g.html) sowie die
[AfA-Tabelle des BMF](https://www.bundesfinanzministerium.de/Content/DE/Standardartikel/Themen/Steuern/Weitere_Steuerthemen/Betriebspruefung/AfA-Tabellen/Ergaenzende-AfA-Tabellen/AfA-Tabelle_AV.html),
gelesen am 29.12.2026.

### Kassenbuch im Einzelnen

**Vorschau, nicht steuerlich geprüft.** Klär mit deiner Steuerberatung, ob dieses Kassenbuch für deine Barzahlungen reicht.

**Belegbaum ist keine Registrierkasse** und hat keine technische Sicherheitseinrichtung (TSE). Für den Verkauf an der Theke
ist es nicht geeignet. Elektronische Systeme, die Verkäufe abrechnen und bare Zahlungen erfassen, brauchen nach § 146a AO in der
Regel eine TSE. Ob das auch für einzelne Barzahlungen auf Rechnungen gilt, sagt der Erlass nicht ausdrücklich. Frag danach,
bevor du das Kassenbuch einsetzt.

- **Einschalten:** Einstellungen → Firma & Nummern → Kassenbuch. Danach steht es unter Finanzen. Wer in deinem Team Zahlungen
  und Ausgaben lesen darf, sieht es.
- **Beginnen:** Zähl das Geld in der Kasse und trag Betrag und ersten Tag ein. Bare Zahlungen, die du ab diesem Tag schon
  erfasst hast, übernimmt Belegbaum. Danach lässt sich das Kassenbuch nicht mehr ausschalten, denn es muss lückenlos sein.
- **Was von selbst hineinkommt:** Zahlungen auf Rechnungen mit der Zahlungsart „Bar“, auch aus der Sammelaktion „als bezahlt
  markieren“ und dem CSV-Import, und Ausgaben, bei denen du unter „Bezahlt mit“ „Bar“ wählst. Es zählt der Tag der Zahlung.
  Zahlst du eine Gutschrift bar aus, steht sie als „Rückzahlung“ unter den Ausgaben.
- **Was du einträgst:** Unter „Einlage oder Entnahme“ eigenes Geld, das du hineinlegst oder herausnimmst, und Geld, das du
  von der Bank holst oder dorthin bringst.
- **Korrigieren:** Einträge lassen sich weder ändern noch löschen. Der Stift hebt einen eigenen Eintrag mit einer
  Gegenbuchung auf und trägt den richtigen Betrag neu ein, mit Grund. Änderst oder löschst du eine Zahlung oder Ausgabe,
  bucht Belegbaum die Korrektur selbst. Gegenbuchungen tragen den Tag des ursprünglichen Eintrags. Ist er gesperrt, gilt bei
  eigenen Einträgen der heutige Tag.
- **Rückzahlungen aus Version 0.12.0:** Diese Version hat bar ausgezahlte Gutschriften als Einnahme gebucht. Gibt es solche
  Einträge, nennt das Kassenbuch sie über der Tabelle. „Alle korrigieren“ hebt sie auf und trägt sie als Ausgabe neu ein, am
  ursprünglichen Tag oder, wenn er gesperrt ist, heute. Hast du danach schon einen Kassensturz gebucht, war der Fehler in dessen Differenz
  enthalten. Dann bucht Belegbaum alles heute, und der Bestand bleibt gleich.
- **Nie unter null:** Eine Ausgabe oder Rückzahlung, für die an dem Tag zu wenig Geld in der Kasse war, lehnt Belegbaum ab. Meist fehlt dann
  eine Einlage, oder du hast nicht bar bezahlt.
- **Kassensturz:** Trag ein, was du gezählt hast. Eine Differenz bucht Belegbaum mit dem heutigen Datum. In die EÜR-Übersicht
  kommt sie nicht von selbst; besprich sie mit deiner Steuerberatung.
- **Täglich eintragen:** Das Gesetz verlangt, Einnahmen und Ausgaben der Kasse täglich festzuhalten. Trägst du etwas später ein, zeigt
  das Kassenbuch den Tag der Erfassung.
- **Exportieren:** „CSV“ lädt den gewählten Monat oder das Jahr. Der Prüfer-Export unter Archiv & GoBD enthält das ganze Kassenbuch.

**Grenzen:** Es gibt eine Kasse je Firma, geführt in der Währung der Firma. Der DATEV-Export enthält das Kassenbuch nicht.
Einnahmen ohne Rechnung kannst du nicht eintragen; stell dafür eine Rechnung.

Durchgerechnet: Du beginnst mit 100,00 €. Ein Kunde zahlt eine Rechnung über 59,50 € bar, du kaufst für 12,90 € Porto und
bringst 100,00 € zur Bank. In der Kasse liegen 100,00 + 59,50 − 12,90 − 100,00 = 46,60 €. Zählst du 46,00 €, bucht der
Kassensturz −0,60 €.

Quellen: [§ 146 Abs. 1 und 4 AO](https://www.gesetze-im-internet.de/ao_1977/__146.html),
[§ 146a AO](https://www.gesetze-im-internet.de/ao_1977/__146a.html),
[§ 1 KassenSichV](https://www.gesetze-im-internet.de/kassensichv/__1.html) und der Anwendungserlass zur Abgabenordnung
[zu § 146](https://ao.bundesfinanzministerium.de/ao/2026/Abgabenordnung/Vierter-Teil/Zweiter-Abschnitt/Erster-Unterabschnitt/Paragraf-146/inhalt.html)
und [zu § 146a](https://ao.bundesfinanzministerium.de/ao/2026/Abgabenordnung/Vierter-Teil/Zweiter-Abschnitt/Erster-Unterabschnitt/Paragraf-146a/inhalt.html)
(Nr. 1.2), gelesen am 29.12.2026.

### Kontoauszüge im Einzelnen

Belegbaum liest Kontoauszüge unter Finanzen → Bankabgleich → „Umsätze importieren“. Wie du die Datei von deiner Bank bekommst,
steht in der Anleitung [CAMT.053 öffnen](anleitungen/camt-053-oeffnen.md).

- **CAMT.053 (XML):** Dieses Format hat feste Felder. Du ordnest keine Spalten zu und siehst nach der Dateiauswahl sofort Anzahl und
  Summen. In vielen Onlinebankings heißt es „CAMT“ oder „XML-Kontoauszug“. CAMT.052 (Umsätze des Tages) geht auch. Lädt deine Bank ein
  ZIP-Archiv herunter, entpacke es zuerst.
- **CSV:** Die Spalten ordnest du zu, siehe [CSV-Import](#csv-import-im-einzelnen).
- **Sammelgutschriften:** Nennt die CAMT-Datei die einzelnen Zahlungen, legt Belegbaum jede einzeln an. Sonst bleibt es ein Umsatz.
- **Was ausgelassen wird:** Vorgemerkte Umsätze, die noch nicht gebucht sind, und Buchungen in einer anderen Währung als der deiner
  Firma. Belegbaum nennt sie im Ergebnis.
- **Derselbe Zeitraum noch einmal:** Umsätze, die schon da sind, lässt Belegbaum aus und listet sie auf. Es vergleicht Datum, Betrag,
  Name und Verwendungszweck. Zwei gleiche Buchungen in einer Datei, etwa zweimal dieselbe Gebühr, bleiben beide. Fehlt dir ein
  Umsatz, der nur so aussieht wie ein vorhandener, hak ihn in dieser Liste an und importiere noch einmal.

So entstehen die Vorschläge:

- **Angehakt** ist ein Vorschlag nur, wenn der Betrag die Rechnung genau begleicht, dazu Rechnungsnummer oder Kunde passt und keine
  andere Rechnung infrage kommt.
- **Nicht angehakt** sind Teilzahlungen, mehrere passende Rechnungen und Treffer, bei denen nur der Betrag oder ein Teil des Namens
  stimmt. Such die Rechnung aus und hak sie an.
- **Zahler merken:** Zahlt jemand unter anderem Namen, etwa die Inhaberin statt der Firma, ordnest du die erste Zahlung von Hand
  zu. Danach erkennt Belegbaum den Namen. Bei Zahlungsdiensten wie PayPal gilt das nicht, sie zahlen für viele.
- **Falsch zugeordnet?** Lösch die Zahlung unter Finanzen → Zahlungen. Der Umsatz ist dann wieder offen.

**Grenzen:** Eine Datei darf 5000 Umsätze und etwa 8 MB haben. Eine Zahlung gehört zu einer Rechnung; zahlt ein Kunde mehrere
auf einmal, trag die Zahlungen von Hand ein und setz den Umsatz auf „Ignorieren“. Liest du denselben Zeitraum einmal als CSV und einmal als CAMT ein, erkennt Belegbaum die Umsätze meist
wieder, aufgeteilte Sammelgutschriften aber nicht. Bleib am besten bei einem Format.

### CSV-Import im Einzelnen

Kunden, Produkte, Projekte, Aufgaben, Zeiten, Lieferanten, Ausgaben, Angebote, Rechnungen, Altbelege und Zahlungen liest du unter
Einstellungen → Import ein, Kontoauszüge unter Finanzen → Bankabgleich. Beides läuft gleich ab:

1. **Datei wählen** oder den Inhalt einfügen. Trennzeichen (Semikolon, Komma, Tabulator) und Umlaute aus älteren Programmen
   erkennt Belegbaum.
2. **Spalten zuordnen.** Zu jedem Feld siehst du die vorgeschlagene Spalte und Beispielwerte aus deiner Datei. Pflichtfelder
   sind gekennzeichnet. Unten steht, welche Spalten nicht übernommen werden.
3. **Prüfen (Trockenlauf).** Zeigt Fehler je Zeile, ohne etwas zu speichern. Beim Kontoauszug stehen auch die Summen der
   Ein- und Ausgänge da; vergleiche sie mit deinem Auszug.
4. **Importieren.** Beim nächsten Mal schlägt Belegbaum für Dateien mit denselben Spaltennamen deine Zuordnung wieder vor. Sie
   wird nur in diesem Browser gemerkt.

- **Zeilen über den Spaltennamen:** Viele Banken schreiben erst Kontonummer und Kontostand in die Datei. Belegbaum sucht die
  Zeile mit den Spaltennamen selbst. Liegt es daneben, wählst du sie unter „Spaltennamen stehen in“.
- **Ein- und Ausgänge in getrennten Spalten:** Ordne sie „Eingang (Haben)“ und „Ausgang (Soll)“ zu und lass „Betrag“ frei.
- **Unlesbares Datum oder unlesbarer Betrag:** Belegbaum meldet die Zeile und lässt sie aus, die übrigen werden eingelesen.
- **Derselbe Kontoauszug zweimal:** Umsätze, die schon da sind, lässt Belegbaum aus, siehe
  [Kontoauszüge](#kontoauszüge-im-einzelnen).

### Alle Daten mitnehmen

Unter Einstellungen → Export & DATEV → „Alle Daten mitnehmen“ lädst du alles, was zu einer Firma gehört, als eine ZIP-Datei. Das hilft, wenn du
das Programm wechselst, Belege für die Aufbewahrung ablegst oder der Steuerberatung alles auf einmal geben willst. Den Knopf sehen nur Eigentümer
und Administratoren, und jeder Abruf steht im Protokoll. Bei mehreren Firmen lädst du jede für sich.

Entpack die Datei ganz und öffne `index.html`. Die Seite listet jede Rechnung, jede Ausgabe und jedes Angebot mit Links zu den Dateien. Sie
braucht weder Belegbaum noch Internet.

| Ordner oder Datei | Inhalt |
|---|---|
| `rechnungen/`, `angebote/`, `auftragsbestaetigungen/`, `lieferscheine/` | jede archivierte Fassung als PDF, unverändert, nach Jahren |
| `belege/` | Belege und empfangene E-Rechnungen im Original, auch die noch nicht gebuchten |
| `anhaenge/` | übrige hochgeladene Dateien |
| `listen/` | Rechnungen, Ausgaben, Zahlungen, Kunden, Produkte und Kassenbuch als CSV |
| `daten/` | alle Datensätze als JSON |
| `protokoll/` | Protokoll mit Hash-Kette und Inhalt des Archivs |
| `pruefsummen.sha256` | SHA-256 jeder Datei |

Die E-Rechnung steckt im PDF, wenn ZUGFeRD beim Ausstellen eingeschaltet war. Für alle anderen ausgestellten Rechnungen erzeugt Belegbaum
beim Export eine XRechnung (`…_xrechnung.xml`) aus den aktuellen Daten, sofern keine Pflichtangaben fehlen. Maßgeblich bleibt das PDF aus dem Archiv.
Zu Altbelegen gibt es keine Datei, ihr Original liegt beim alten Programm.

Die ZIP-Datei ist nicht verschlüsselt. Bewahr sie so auf wie deine Buchhaltung. Passwörter und Zugangsdaten sind nicht enthalten: Mailserver, Postfach,
Zahlungsanbieter, Webhooks, API-Tokens, Anmeldung am Kundenportal. Im Protokoll können Namen von Mailservern stehen, weil es unverändert bleibt. Belegbaum kann die Datei
nicht wieder einlesen; zum Wiederherstellen ist das Backup der ganzen Installation da. Ob der Auszug für eine Betriebsprüfung reicht, klär mit deiner Steuerberatung.

### Umstieg aus einem anderen Programm

Rechnungen, die du schon verschickt hast, liest du als **Altbelege** ein. Sie behalten Nummer, Datum und Zahlungsstand. Offene
kannst du wie jede Rechnung als bezahlt buchen, mit dem Kontoauszug abgleichen und mahnen. Der gewöhnliche Import „Rechnungen“ ist
dafür falsch: Er legt Entwürfe mit neuer Nummer an, und du würdest dieselbe Leistung zweimal berechnen.

Was du vor der Kündigung sichern solltest und ein Beispiel mit Bildern stehen in der Anleitung
[Rechnungsprogramm wechseln](anleitungen/rechnungsprogramm-wechseln.md).

1. **Im alten Programm exportieren.** Du brauchst eine CSV-Datei der Rechnungen und eine der Kunden.
2. **Kunden einlesen:** Einstellungen → Import → „Kunden“. Die Namen müssen so geschrieben sein wie in der Rechnungsdatei.
3. **Altbelege prüfen:** Einstellungen → Import → „Altbelege“, Datei wählen, Spalten zuordnen, dann „Prüfen (Trockenlauf)“.
   Pflicht sind Rechnungsnummer, Kunde, Datum, netto oder brutto und eine Angabe zum Zahlungsstand: „Bezahlt“, „Offen“ oder
   „Status“. Ist die Angabe in einer Zeile leer, meldet Belegbaum einen Fehler, statt zu raten. Bei mehreren Steuersätzen braucht die Rechnung eine Zeile je Satz.
4. **Summen vergleichen.** Der Trockenlauf nennt Rechnungssumme, bezahlt und offen. Stimmt der offene Betrag mit dem alten Programm
   überein, importierst du.

**Was zählt wo?** Was vor der Übernahme geschah, steht im alten Programm, und was danach geschieht, zählt hier.

| | Altbeleg selbst und was vorher bezahlt war | Zahlung nach der Übernahme |
|---|---|---|
| Offene Posten, Kundensaldo, Mahnungen | zählt | zählt |
| Umsatz je Kunde | zählt nicht | zählt nicht |
| Einnahmen in Übersicht, Gewinnbericht und EÜR | zählt nicht | zählt |
| Voranmeldung nach Rechnungen (Soll) | zählt nicht | zählt nicht, nur Skonto |
| Voranmeldung nach Zahlungen (Ist) | zählt nicht | zählt |
| DATEV-Export | nicht enthalten | nicht enthalten, nur Skonto |

Im Monat des Umstiegs musst du deshalb die Zahlen beider Programme zusammenzählen. Die Auswertungen nennen die Altbelege, die in ihrem
Zeitraum fehlen. **Vorschau, nicht steuerlich geprüft:** Besprich den Umstieg mit deiner Steuerberatung, vor allem, wenn du dabei auch
zwischen Soll und Ist wechselst.

- **Das Original bleibt im alten Programm.** Belegbaum kennt nur die Beträge, deshalb gibt es kein PDF, keine E-Rechnung und keinen
  Versand. Bewahr die alten Rechnungen weiter auf, die Aufbewahrungspflicht gilt auch nach dem Umstieg.
- **Deine Nummern laufen weiter.** Altbelege verbrauchen keine Nummer. Hat ein Altbeleg schon die nächste, überspringt Belegbaum sie.
  Damit die Reihe anschließt, stellst du die nächste Nummer unter Einstellungen → Firma & Nummern ein.
- **Falsch eingelesen?** Rechnung öffnen → Weitere → „Übernahme zurücknehmen“, danach neu importieren. Das geht, solange hier weder
  Zahlung noch Mahngebühr oder Gutschrift dazu gebucht ist. Dieselbe Datei zweimal einzulesen schadet nicht, vorhandene Nummern werden ausgelassen.
- **Mahnungen beginnen von vorn.** Die Fristen der Mahnstufen zählen frühestens ab dem Tag der Übernahme, weil Belegbaum nicht weiß,
  was du schon gemahnt hast. Verzugszinsen rechnen ab der Fälligkeit.
- **Nicht übernommen** werden Gutschriften, Positionen, Entwürfe, stornierte Rechnungen und der Tag früherer Zahlungen.
- **Zeitraum gesperrt?** Dann lehnt Belegbaum Altbelege aus dieser Zeit ab. Lies sie ein, bevor du die erste Periode sperrst.

## Kapitel 11: Team und Zugänge

1. **Teammitglied einladen.** Einstellungen → Team & Mandanten → „Mitglied“: E-Mail-Adresse und Rolle (Admin,
   Mitarbeiter, Buchhaltung, Nur Lesen) oder Rechte je Bereich. Die Person bekommt einen Link und legt ihr Passwort
   selbst fest.
2. **Zwei-Faktor-Anmeldung einschalten.** Einstellungen → Konto & 2FA: QR-Code mit einer Authenticator-App scannen, Code
   bestätigen. Danach braucht jede Anmeldung zusätzlich den sechsstelligen Code.
   - **Schneller anmelden mit Passkey:** Im selben Fenster fügst du unter „Passkeys“ dein Gerät hinzu und bestätigst mit deinem Passwort.
     Danach genügt auf der Anmeldeseite „Mit Passkey anmelden“ und Fingerabdruck, Gesicht oder Geräte-PIN. Das Passwort gilt weiter.
   - **Gerät verloren:** Melde dich mit deinem Passwort an und entferne den Passkey in der Liste. Andere Geräte werden dabei
     abgemeldet.
3. **API und Webhooks (optional).** Einstellungen → API & Webhooks → „Token“: Tokens mit begrenzten Rechten für andere
   Programme. Alle Endpunkte beschreibt die API-Dokumentation (Benutzermenü) bzw. [`api.md`](api.md).

## Häufige Fragen

**Warum kann ich eine Rechnung nicht löschen?** Ausgestellte Rechnungen (Status nicht mehr „Entwurf“) sind
GoBD-relevant und bleiben. Hat der Kunde die Rechnung schon, korrigierst du sie mit einer Gutschrift (Rechnung →
Weitere → Gutschrift). Bearbeitest du sie stattdessen, bewahrt das Archiv jede Version auf.

**Eine Mail ist nicht angekommen.** Konnte Belegbaum eine Rechnung oder Mahnung nicht zustellen, steht das ganz oben im Dashboard, mit dem
Grund und „Erneut senden“. Der Hinweis verschwindet, sobald die Mail rausgegangen ist oder du „Erledigt“ klickst. Bis dahin bleibt ein
Entwurf ein Entwurf, und eine Mahnung kostet keine Gebühr. Der automatische Mahnlauf versucht es etwa einmal am Tag erneut, nach „Erledigt“
bei dieser Stufe nicht mehr. Hat der Kunde mehrere Adressen und nur eine davon klappt, gilt die Rechnung als gesendet, und der Hinweis nennt die andere.

Steht kein Hinweis da, hat der Mailserver die Mail angenommen. Sieht der Kunde sie trotzdem nicht, liegt sie vielleicht im Spam: Prüf die
Absenderadresse unter Einstellungen → E-Mail / SMTP. Kommt eine Mail erst später als unzustellbar zurück, landet die Meldung im Postfach deiner
Absenderadresse, Belegbaum sieht sie nicht. Das Mailprotokoll in denselben Einstellungen zeigt jeden Versuch.

**„Diese Periode ist gesperrt (GoBD)“ beim Speichern.** Das Datum des Belegs liegt vor dem Sperrdatum (Kapitel 10). Den Beleg mit einem
Datum nach dem Sperrdatum anlegen oder als Eigentümer die Sperre innerhalb von 24 Stunden zurücknehmen.

**Die E-Rechnung fehlt im PDF.** Die Rechnungsansicht nennt fehlende Pflichtangaben (meist Anschrift oder Steuernummer
von Firma oder Kunde). Sind sie ergänzt, enthält das nächste PDF die E-Rechnung.

**Auf der Rechnung fehlt der GiroCode.** Meist steht in der Bankverbindung keine gültige IBAN, oder die Rechnung lautet nicht auf
Euro. Alle Bedingungen stehen in [Kapitel 3](#kapitel-3-die-erste-rechnung) unter „GiroCode“.

**Können Kunden online bezahlen?** Ja, über Stripe und PayPal (Einstellungen → Zahlungen & Bank), beides ist aber
experimentell: mit nachgebildeten Anbieterantworten getestet, nicht mit echten Konten abgenommen. Vorerst nur mit
Testzugängen ausprobieren, siehe [`zahlungen.md`](zahlungen.md).

**Ich bin Kleinunternehmer (§ 19 UStG).** Schalte es unter Einstellungen → Firma & Nummern → Kleinunternehmer ein. Ab dann
haben neue Belege keine Umsatzsteuer, und der Hinweis auf die Steuerbefreiung steht von selbst darauf. Was dabei zu
beachten ist, steht im [Abschnitt für Kleinunternehmer](#kleinunternehmer-im-einzelnen).

**Mein Kunde hat Skonto abgezogen, jetzt ist ein Rest offen.** Schalte Skonto unter Einstellungen → Firma & Nummern ein. Lösch
dann die Zahlung unter Finanzen → Zahlungen und erfass sie neu, diesmal mit dem Abzug bei „Abgezogenes Skonto“. Mehr dazu
steht im [Abschnitt zum Skonto](#skonto-im-einzelnen).

**Ich komme von einem anderen Rechnungsprogramm.** Kunden und bereits verschickte Rechnungen liest du als CSV ein, die Nummern bleiben.
Wie das geht, steht unter [Umstieg aus einem anderen Programm](#umstieg-aus-einem-anderen-programm).

**Wie komme ich wieder an meine Daten?** Einstellungen → Export & DATEV → „Alle Daten mitnehmen“ packt alles in eine ZIP-Datei, die du ohne
Belegbaum lesen kannst. Was darin liegt, steht unter [Alle Daten mitnehmen](#alle-daten-mitnehmen).

**Ist Belegbaum an PEPPOL angeschlossen?** Nein. E-Rechnungen verschickst und empfängst du als Datei: XRechnung (XML) oder
ZUGFeRD (PDF), per E-Mail oder als Download. Verlangt ein Kunde die Zustellung über PEPPOL, brauchst du dafür einen
eigenen Zugangsanbieter.

**Warum enthält mein PDF keine E-Rechnung?** Bei Firmen, die vor Januar 2027 angelegt wurden, ist ZUGFeRD aus, bis du es unter
Einstellungen → Firma & Nummern → E-Rechnung einschaltest. Ist es an, fehlt eine Pflichtangabe; die Rechnungsansicht nennt sie.

**Ein Schritt im Tutorial ist gesperrt.** Deine Rolle darf diese Aufgabe nicht ausführen. Der Eigentümer der Firma kann die
Rechte unter Einstellungen → Team & Mandanten ändern.

**Beispieldaten geladen, aber kein Haken?** Haken gibt es nur für das, was du selbst anlegst; Beispieldaten zählen nicht.

**Ich habe einen Schritt von Hand abgehakt und will ihn zurück.** Im Schritt „Wieder öffnen“ oder unten auf der
Tutorial-Seite „Eigene Haken zurücksetzen“. Haken aus deinen Daten bleiben, weil sie aus den Daten kommen.

**Die Oberfläche in einer anderen Optik.** Benutzermenü → Optik: „Nachtblau“ oder „Klassisch“ mit kräftigerem Blau und Symbolen im Menü.

![Tutorial in der Optik „Klassisch“](media/tutorial/16-klassisch-tutorial.png)

## Für Mitwirkende: Tutorial pflegen

- Kapitel und Schritte stehen in `public/js/tutorial/chapters.js`: je Schritt `id`, optional `fact` (+ `min`) als
  Datenregel, `module` und `level` für das nötige Recht, `route` und `target` (Selektoren, Komma = Alternativen) für „Zeig es mir“,
  `then` für den Knopf im geöffneten Eintrag und `fallback` für das Ziel, wenn der passende Beleg fehlt. `field` hebt das
  erste leere Eingabefeld hervor, `needs` führt bei fehlender Voraussetzung (z. B. keine ausgestellte Rechnung) dorthin,
  wo sie entsteht. `onUse` hakt einen Schritt ohne Datenregel ab, sobald die Seite
  `stepDone(id)` meldet (z. B. PDF geladen). `MISSION` nennt die Schritte der Strecke „Deine erste Rechnung“.
- Die Regel „erledigt“ ist eine reine Funktion in `public/js/tutorial/progress.js`; geprüft in
  `test/tutorialProgress.test.js` (erschöpfend über Faktwerte, Haken und Rechte, dazu: jeder Fakt kommt vom Endpunkt,
  jeder Text existiert in DE und EN).
- Die Fakten liefert `GET /api/onboard/progress` (`src/routes/onboard.js`, Liste `PROGRESS_COUNTS`): Zahlen je Datenart
  der Firma, `null` ohne Leserecht. Eine neue Datenregel braucht dort einen Eintrag und eine Zeile in `src/openapi.js`.
- Ändert sich ein Knopf oder Feld in einer Ansicht, „Zeig es mir“ der betroffenen Schritte im Browser prüfen; eine
  automatische Prüfung der Ziele gibt es nicht.
- Texte: `public/js/i18n/locales/tutorial.js` (`tutorial.ch.<id>.title|intro`, `tutorial.step.<id>.title|text|show`,
  dazu `then` und `missing`). `show` sagt, was als Nächstes einzutragen oder zu klicken ist und woran man merkt, dass es
  geklappt hat; den Namen des Knopfs nur zu wiederholen hilft niemandem.
- Diese Anleitung und ihre Bilder (`docs/media/tutorial/`) entstehen aus der Demo-Instanz; nach Änderungen an der
  Oberfläche die Bilder neu aufnehmen, nur mit Demo-Daten aus einer frisch gefüllten Datenbank: `npm run test:ui`
  hinterlässt XSS-Proben als Kundennamen.
