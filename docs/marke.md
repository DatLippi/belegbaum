# Marke

So sieht Belegbaum aus und so klingt es. Diese Seite gilt für App, README, Projektseite und Bilder. Farben und Bauteile der
Oberfläche beschreibt [`DESIGN.md`](../DESIGN.md), die Haltung dahinter [`PRODUCT.md`](../PRODUCT.md).

## Logo

![Logo für hellen Grund](media/logo/belegbaum-logo-light.svg)

Das Zeichen ist ein Beleg, der wie ein Baum auf festem Boden steht. Der Boden gehört dazu: Belegbaum läuft auf dem eigenen
Server.

| Datei | Wofür |
|---|---|
| `docs/media/logo/belegbaum-logo-light.svg` | Zeichen mit Schriftzug auf hellem Grund |
| `docs/media/logo/belegbaum-logo-dark.svg` | Zeichen mit Schriftzug auf Nachtblau und anderem dunklen Grund |
| `public/img/belegbaum-mark.svg` | Zeichen allein; die App färbt es über `--logo` in `public/css/app.css` |
| `public/img/belegbaum-icon.svg` | weißes Zeichen auf nachtblauer Kachel, für den Browser-Tab und quadratische Flächen |

- **Abstand:** Ringsum bleibt mindestens ein Viertel der Zeichenhöhe frei. Bei 32 px Höhe sind das 8 px.
- **Kleinste Größe:** Kachel 16 px, Zeichen allein 16 px, Logo mit Schriftzug 20 px hoch. In 16, 32, 48 und 64 px sitzen die
  Kanten genau auf den Pixeln.
- **Einfarbig:** Das Zeichen hat immer nur eine Farbe: Nachtblau auf hellem, Weiß auf dunklem Grund. Im Druck geht auch
  Schwarz.

## Farben

| Farbe | Wert | Wofür |
|---|---|---|
| Nachtblau | `#0f1728` | Zeichen, Schriftzug, Text, dunkle Flächen |
| Königsblau | `#24407f` | Knöpfe und Links auf hellem Grund |
| Apricot | `#ffc48a` | einzelne Hervorhebung, Knopf auf Nachtblau |
| Nebel | `#f1f4f9` | heller Grund |
| Weiß | `#ffffff` | Karten, Zeichen und Text auf Nachtblau |

Apricot steht sparsam: in der App markiert es die offene Seite, auf der Projektseite den wichtigsten Knopf und einzelne Belege am
Baum. Orange bleibt offenen und überfälligen Beträgen vorbehalten.

## Schrift

Archivo, selbst ausgeliefert aus `public/fonts/` (SIL Open Font License 1.1). Überschriften in 800 und eng gesetzt, Text in
400, Knöpfe in 600. Der Schriftzug im Logo ist in Pfade umgewandelt und wird nicht neu gesetzt.

## Slogan

- Deutsch: **Alle Belege, ein Baum.**
- Englisch: **All your paperwork on one tree.**

Der Slogan steht mit Punkt am Ende. Er sagt nicht, was Belegbaum ist, deshalb steht ein sachlicher Satz dabei, zum Beispiel
„Selbst gehostetes Rechnungsprogramm für kleine Unternehmen in Deutschland“. In die Arbeitsansichten der App gehört er
nicht.

## Tonfall

Ruhig und genau, wie jemand, der sich auskennt und nichts verkaufen muss. Die Oberfläche und die Anleitungen sagen „du“,
Belege und Mails an Kunden bleiben beim „Sie“.

| So | Nicht so |
|---|---|
| „Speichern legt einen Entwurf an. Verschickt wird dabei nichts.“ | „Keine Sorge, hier kann gar nichts schiefgehen!“ |
| „Jede Änderung an einem Beleg landet im Archiv mit Hash-Kette.“ | „100 % GoBD-konform und rechtssicher.“ |
| „Beta: noch nicht im Dauereinsatz erprobt.“ | „Die Lösung, der Unternehmen vertrauen.“ |
| „Belegbaum läuft auf deinem eigenen Server, ohne Abo.“ | „Schluss mit teuren Abo-Fallen!“ |

## Was nicht geht

- Das Zeichen verzerren, drehen, umranden, mit Schatten oder Verlauf versehen oder mehrfarbig machen.
- Das Zeichen ohne Boden oder ohne Stamm zeigen.
- Das nachtblaue Zeichen auf dunklen oder bunten Grund setzen; dort steht das weiße oder die Kachel.
- Eine Zertifizierung, Rechtssicherheit, Nutzerzahlen oder Kundenstimmen nennen, die es nicht gibt.
- Das Logo auf Rechnungen, PDFs oder im Kundenportal an die Stelle des Firmenlogos setzen. Dort steht das Logo der Firma, die
  Belegbaum benutzt.
