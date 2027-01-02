# Kunde zahlt Rechnung nicht: erinnern, mahnen und Verzugszinsen berechnen

Sieh zuerst auf dem Konto nach, ob das Geld wirklich fehlt, und schick dann eine freundliche Erinnerung. Kommt nichts,
schreibst du eine Mahnung mit einem festen Datum. Drei Mahnungen brauchst du nicht: Das Gesetz verlangt höchstens eine, und die
muss nach der Fälligkeit kommen.

## Ab wann dein Kunde in Verzug ist

Erst ab dem Verzug kannst du Zinsen und Mahnkosten verlangen. Er beginnt, sobald einer dieser Fälle eintritt:

- Du mahnst nach der Fälligkeit, und der Kunde zahlt trotzdem nicht.
- Ihr habt ein Zahlungsdatum **vereinbart**, etwa im Vertrag, und es ist vorbei. Dann geht es ohne Mahnung. Ein Datum, das nur du
  auf die Rechnung schreibst, reicht dafür nicht.
- Seit Fälligkeit und Zugang der Rechnung sind 30 Tage vergangen. Bei Verbrauchern gilt das nur, wenn die Rechnung besonders
  darauf hinweist.
- Der Kunde verweigert die Zahlung ernsthaft und endgültig.

Steht kein Zahlungsziel fest, kannst du das Geld sofort verlangen.

Schreibst du Rechnungen an Privatleute, nimm diesen Satz auf:

> Zahlen Sie nicht innerhalb von 30 Tagen nach Fälligkeit und Zugang dieser Rechnung, geraten Sie auch ohne Mahnung in Verzug
> (§ 286 Abs. 3 BGB).

## Mustertexte

Ersetz Nummer, Beträge und Daten durch deine eigenen. Die Zinsen sind hier schon ausgerechnet, der Rechenweg steht im nächsten
Abschnitt.

**Zahlungserinnerung**

> Betreff: Zahlungserinnerung zu Rechnung RE-2026-0145
>
> Guten Tag Frau Beispiel,
>
> die Rechnung RE-2026-0145 über 1.000,00 € war am 15. Dezember 2026 fällig. Bisher haben wir keinen Zahlungseingang gefunden.
> Vielleicht ist sie untergegangen. Bitte überweisen Sie den Betrag bis zum 11. Januar 2027.
>
> Haben Sie schon gezahlt, ist diese Nachricht erledigt. Stimmt etwas mit der Rechnung nicht, melden Sie sich bitte kurz.
>
> Mit freundlichen Grüßen

**Mahnung**

> Betreff: Mahnung zu Rechnung RE-2026-0145
>
> Guten Tag Frau Beispiel,
>
> die Rechnung RE-2026-0145 über 1.000,00 €, fällig am 15. Dezember 2026, ist trotz unserer Erinnerung noch offen. Bitte
> überweisen Sie den Betrag bis zum 25. Januar 2027 auf das unten genannte Konto.
>
> Geht bis dahin kein Geld ein, beantragen wir einen gerichtlichen Mahnbescheid.
>
> Mit freundlichen Grüßen

**Zusatz, wenn ein Geschäftskunde schon in Verzug ist**

> Sie sind seit dem 15. Januar 2027 in Verzug. Zusätzlich zum Rechnungsbetrag berechnen wir deshalb Verzugszinsen von 9,06 €
> (11,02 % für 30 Tage) und die Pauschale von 40,00 € nach § 288 Abs. 5 BGB. Insgesamt sind 1.049,06 € offen.

Kündige nur an, was du auch tun willst. Bewahr eine Kopie auf und notier, wann du sie geschickt hast.

## Zinsen und Pauschale

Der Zinssatz besteht aus dem Basiszinssatz und einem Aufschlag. Der Basiszinssatz ändert sich zum 1. Januar
und 1. Juli, die Bundesbank gibt ihn bekannt. Seit dem 1. Januar 2027 beträgt er 2,02 %, davor waren es 1,52 %.

| Kunde | Aufschlag | Zinssatz seit 01.01.2027 | Pauschale |
|---|---|---|---|
| Geschäftskunde | 9 Prozentpunkte | 11,02 % im Jahr | 40 € |
| Verbraucher | 5 Prozentpunkte | 7,02 % im Jahr | keine |

Gerechnet wird Betrag × Zinssatz × Tage ÷ 365. Für 1.000 € und 30 Tage Verzug sind das 9,06 € beim Geschäftskunden und 5,77 €
beim Verbraucher. Reicht der Verzug über den 1. Januar oder 1. Juli, rechnest du beide Abschnitte mit ihrem eigenen Satz.

## Mahngebühren

Ersetzen muss der Kunde nur Kosten, die durch den Verzug entstanden sind. Kommt er erst durch deine Mahnung in Verzug, gehören
deren Kosten nicht dazu. Danach kannst du Druck und Porto verlangen. Deine Arbeitszeit trägst du grundsätzlich selbst, hat der
Bundesgerichtshof entschieden. Bei einer Mail bleibt da wenig übrig. Bei Geschäftskunden hast du dafür die 40 €.

## Wenn weiter nichts kommt

Beschwert sich der Kunde über deine Arbeit, klär das zuerst. Ist die Rechnung unstrittig, kannst du beim Mahngericht einen
**Mahnbescheid** beantragen, auch online unter [online-mahnantrag.de](https://www.online-mahnantrag.de/). Das kostet eine
Gerichtsgebühr. Das Gericht prüft nicht, ob dir das Geld zusteht. Der Kunde hat zwei Wochen Zeit, um zu zahlen oder zu
widersprechen. Tut er nichts, beantragst du einen Vollstreckungsbescheid. Widerspricht er, geht es nur mit einem Prozess weiter,
und spätestens dann lohnt sich anwaltlicher Rat.

Lass die Sache nicht liegen. Forderungen verjähren in der Regel nach drei Jahren, gerechnet ab dem Ende des Jahres, in dem sie
entstanden sind: eine Forderung von 2026 also mit Ablauf des Jahres 2029. Eine gewöhnliche Mahnung hält diese Frist nicht an, ein
zugestellter Mahnbescheid schon.

## So geht es mit Belegbaum

[Belegbaum](../../README.de.md) ist ein kostenloses, quelloffenes Rechnungsprogramm, das auf deinem Rechner oder Server läuft. Es
listet überfällige Rechnungen auf und verschickt Mahnungen per E-Mail. Dafür trägst du einmal deinen Mailserver unter
**Einstellungen → E-Mail / SMTP** ein.

1. Trag zuerst alle Zahlungen ein, am schnellsten mit dem [Kontoauszug](camt-053-oeffnen.md). Sonst mahnst du jemanden, der schon
   gezahlt hat.
2. Öffne **Finanzen → Mahnwesen → Mahnstufen** und klick auf **Mahnstufen bearbeiten**. Eingestellt sind 14, 30 und 45 Tage nach
   Fälligkeit mit 0, 5 und 10 € Gebühr. Setz die Gebühren auf 0, wenn du keine verlangen willst.
3. Eigene Texte legst du unter **Einstellungen → E-Mail / SMTP → Vorlagen** an. Die drei Stufen heißen dort „Zahlungserinnerung“,
   „1. Mahnung“ und „2. Mahnung“.
4. Unter **Fällige Mahnungen** siehst du, wer an der Reihe ist. **Mahnlauf starten** verschickt nach deiner Bestätigung alle auf
   einmal. Was rausging, steht in der **Historie**.

![Fällige Mahnungen: eine überfällige Rechnung mit Tagen, offenem Betrag, nächster Stufe und Gebühr](../media/anleitungen/mahnung-faellig.png)

### Worauf du achten musst

- **Eigene Vorlagen müssen die Gebühr selbst nennen.** Belegbaum schlägt sie auf die Rechnung auf, sobald die Mahnung zugestellt ist.
  Die mitgelieferten Texte sagen das dazu. In deine eigene Vorlage gehört dafür der Platzhalter `{{reminder.fee_text}}`. Er setzt den
  ganzen Satz ein und bleibt leer, wenn keine Gebühr anfällt.
- **Zinsen gibt es nur auf die Rechnung, nicht auf die Gebühr.** Zahlt der Kunde einen Teil, zählt das Geld zuerst für die Rechnung und
  zuletzt für die Gebühr. Nach [§ 367 BGB](https://www.gesetze-im-internet.de/bgb/__367.html) dürftest du es zuerst auf die Kosten
  anrechnen. Belegbaum rechnet hier zugunsten des Kunden.
- **Zinsen zählen ab der Fälligkeit, nicht ab dem Verzug.** Der Zinssatz ist ab Werk 0. Trag nur einen ein, wenn du mit deinen
  Kunden ein festes Zahlungsdatum vereinbart hast. Sonst wird der Betrag zu hoch.
- **Gebühren und Zinssatz gelten für alle Kunden.** Belegbaum unterscheidet nicht zwischen Firmen und Verbrauchern, wechselt den
  Satz nicht zum Halbjahr und kennt die Pauschale von 40 € nicht. Schreib solche Mahnungen selbst.
- **Der Mahnlauf geht an jeden auf der Liste.** Einzelne Kunden kannst du nicht abwählen.

Mehr dazu steht im [Tutorial](../tutorial.md#kapitel-6-mahnwesen). Bist du Kleinunternehmer, zählt eine unbezahlte Rechnung
übrigens noch nicht für deine [Umsatzgrenze](kleinunternehmer-umsatzgrenze.md#was-zum-umsatz-zählt).

## Quellen

Gelesen am 02.01.2027. Diese Anleitung ist keine Rechtsberatung.

- [§ 286 BGB](https://www.gesetze-im-internet.de/bgb/__286.html) (Verzug) und
  [§ 271 BGB](https://www.gesetze-im-internet.de/bgb/__271.html) (Fälligkeit)
- [Bundestags-Drucksache 14/6040](https://dserver.bundestag.de/btd/14/060/1406040.pdf), Seiten 145 und 146: Ein einseitig
  festgelegtes Zahlungsdatum genügt nicht.
- [§ 288 BGB](https://www.gesetze-im-internet.de/bgb/__288.html) (Zinsen und Pauschale),
  [§ 247 BGB](https://www.gesetze-im-internet.de/bgb/__247.html) und
  [Basiszinssatz der Bundesbank](https://www.bundesbank.de/de/bundesbank/organisation/agb-und-regelungen/basiszinssatz-607820)
- [§ 280 BGB](https://www.gesetze-im-internet.de/bgb/__280.html) und
  [Bundesgerichtshof, Urteil vom 26.06.2019, VIII ZR 95/18](https://www.rechtsprechung-im-internet.de/jportal/?quelle=jlink&docid=KORE304902019&psml=bsjrsprod.psml&max=true):
  Mahnkosten ohne eigenen Zeitaufwand
- [§ 692 ZPO](https://www.gesetze-im-internet.de/zpo/__692.html),
  [§ 699 ZPO](https://www.gesetze-im-internet.de/zpo/__699.html) und
  [Mahngerichte der Länder](https://www.mahngerichte.de/verfahrensueberblick/kostenbehandlung/): Mahnbescheid,
  Vollstreckungsbescheid und Kosten
- [§ 195](https://www.gesetze-im-internet.de/bgb/__195.html), [§ 199](https://www.gesetze-im-internet.de/bgb/__199.html) und
  [§ 204 BGB](https://www.gesetze-im-internet.de/bgb/__204.html): Verjährung und was sie anhält
