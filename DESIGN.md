---
name: Belegbaum
description: Selbst gehostetes Rechnungsprogramm; Verwaltung als heiteres Leitsystem mit einer Farbe je Bereich.
colors:
  bg: "#f1efea"
  panel: "#ffffff"
  panel-soft: "#f7f6f2"
  sidebar: "#1d5b3e"
  sidebar-hover: "#24694a"
  sidebar-active: "#164a32"
  sidebar-text: "#d6e6db"
  sidebar-muted: "#b4d0bd"
  sidebar-line: "#2b6e4e"
  primary: "#1d5b3e"
  primary-dark: "#164a32"
  primary-soft: "#e3efe6"
  link: "#226b3c"
  text: "#1e2a24"
  muted: "#5c6b62"
  border: "#d8d6ce"
  line: "#e7e5de"
  success: "#226b3c"
  success-soft: "#e9f4ec"
  success-fill: "#3f9b5a"
  warning: "#9a4f00"
  warning-soft: "#fdf0e0"
  warning-fill: "#f08a1c"
  danger: "#b3261e"
  danger-soft: "#fbe6e3"
  info: "#1f5f8f"
  info-soft: "#e4f0f8"
  info-fill: "#4aa3d8"
  area-overview: "#f4efe4"
  area-sales: "#5cb874"
  area-finance: "#4aa3d8"
  area-work: "#f2c230"
  area-system: "#c9ccc4"
  band-ink: "#1e2a24"
  band-ink-sales: "#10241a"
  band-ink-finance: "#0d2233"
typography:
  display:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "26px"
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "26px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.01em"
    fontFeature: "\"tnum\""
  title:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "\"tnum\""
  body-dense:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "\"tnum\""
  label:
    fontFamily: "Archivo, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.4
    letterSpacing: "0.1em"
rounded:
  radius: "2px"
  radius-sm: "2px"
  radius-pill: "2px"
spacing:
  xs: "4px"
  sm: "8px"
  field: "14px"
  md: "16px"
  card: "20px"
  lg: "24px"
  gutter: "28px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.panel}"
    typography: "{typography.body-dense}"
    rounded: "{rounded.radius-sm}"
    padding: "9px 15px"
  button-primary-hover:
    backgroundColor: "{colors.primary-dark}"
    textColor: "{colors.panel}"
  button-secondary:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.radius-sm}"
    padding: "9px 15px"
  button-secondary-hover:
    backgroundColor: "{colors.panel-soft}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.radius-sm}"
    padding: "9px 15px"
  button-ghost-hover:
    backgroundColor: "{colors.primary-soft}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.panel}"
    rounded: "{rounded.radius-sm}"
    padding: "9px 15px"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    typography: "{typography.body-dense}"
    rounded: "{rounded.radius-sm}"
    padding: "9px 11px"
  card:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.radius}"
    padding: "{spacing.card}"
  sidebar:
    backgroundColor: "{colors.sidebar}"
    textColor: "{colors.sidebar-text}"
    width: "240px"
  sidebar-item-active:
    backgroundColor: "{colors.sidebar-active}"
    textColor: "{colors.panel}"
    padding: "8px 20px"
  topbar-overview:
    backgroundColor: "{colors.area-overview}"
    textColor: "{colors.band-ink}"
    typography: "{typography.display}"
    height: "76px"
  topbar-sales:
    backgroundColor: "{colors.area-sales}"
    textColor: "{colors.band-ink-sales}"
  topbar-finance:
    backgroundColor: "{colors.area-finance}"
    textColor: "{colors.band-ink-finance}"
  topbar-work:
    backgroundColor: "{colors.area-work}"
    textColor: "{colors.band-ink}"
  topbar-system:
    backgroundColor: "{colors.area-system}"
    textColor: "{colors.band-ink}"
  tab-active:
    backgroundColor: "{colors.text}"
    textColor: "{colors.panel}"
    rounded: "{rounded.radius-pill}"
    padding: "7px 14px"
---

# Design System: Belegbaum

## Overview

**Creative North Star: "Das heitere Leitsystem"**

Die Verwaltung ist gebaut wie die Beschilderung eines gut geführten Gebäudes: Jeder Bereich hat seine Farbe, und dieselbe Farbe steht als kleine Quadratmarke in der Seitenleiste und als breites Kopfband über der Seite. Wer auf den Bildschirm sieht, weiß zuerst, wo er ist (Verkauf grün, Finanzen blau, Arbeit gelb, System silbergrau, Übersicht kalkweiß), und erst dann, was er tut. Die Seitenleiste ist ein ruhiges, dunkles Waldgrün; der Grund ist ein warmer, wenig gesättigter Stein, die Arbeitsflächen sind weiß.

Darunter ist die Oberfläche nüchtern und dicht: kantige Flächen mit 2 px Rundung, 1-px-Linien statt Schatten, Archivo mit tabellarischen Ziffern, Beträge rechtsbündig in festen Spalten. Status wird nicht als bunte Pille gezeigt, sondern als kleines Quadrat plus Versaltext, dessen Form den Zustand mitträgt. Sicherheit soll sich als Ruhe zeigen: Orange erscheint nur dort, wo Geld offen oder überfällig ist, und nirgends sonst.

Abgelehnt ist die graue Fläche mit blauem Akzent und Pillen-Badges, also der Branchenstandard. Er lebt als zweite Optik „Klassisch“ weiter, die jeder Benutzer in den Einstellungen wählen kann (`users.look`, `<html data-look="klassisch">`). Sie ist ein bewusst behaltener Rückfall, nicht die Identität; neue Oberflächen entstehen im Leitsystem und werden in „Klassisch“ nur mitgezogen.

**Key Characteristics:**
- Eine Farbe je Bereich, gleich in Seitenleistenmarke und Kopfband.
- Dunkelgrüne Seitenleiste (240 px), warmer Steingrund, weiße Flächen.
- Kantig: 2 px Rundung überall, auch bei Tabs und Chips.
- Flach: 1-px-Linien und Tonflächen; Schatten nur für Overlays.
- Archivo, tabellarische Ziffern, Versal-Labels mit weiter Laufweite.
- Status als geformte Quadratmarke plus Versaltext.

## Colors

Ein ruhiges Waldgrün als Rahmen, ein warmer Steingrund und fünf helle, heitere Bereichsfarben, die nur als Marke und Band auftreten.

### Primary
- **Waldgrün** (`sidebar` / `primary`): Seitenleiste, Primärknopf, Fokusring, Akzentfarbe der Formularelemente (`accent-color`), Linie unter der Summe im Belegeditor. Hover und aktiver Navigationspunkt gehen auf **Tiefes Waldgrün** (`primary-dark` / `sidebar-active`), Hover in der Leiste auf `sidebar-hover`.
- **Blattgrün hell** (`primary-soft`): Fokushof um Eingabefelder, Hover der Ghost-Knöpfe, Ablagefläche im Aufgaben-Board.
- **Linkgrün** (`link`): Textlinks; unterstrichen erst beim Hover.

### Secondary: Bereichsfarben
- **Kalkweiß** (`area-overview`): Übersicht und Dashboard.
- **Verkaufsgrün** (`area-sales`): Rechnungen, Angebote, Wiederkehrend, Kunden, Produkte. Text im Band `band-ink-sales`.
- **Finanzblau** (`area-finance`): Zahlungen, Bankabgleich, Ausgaben, Mahnwesen. Text im Band `band-ink-finance`.
- **Arbeitsgelb** (`area-work`): Projekte, Aufgaben, Zeiterfassung, Lieferanten.
- **Silbergrau** (`area-system`): Einstellungen, Archiv, Berichte und übrige Systemseiten.

Die Zuordnung ergibt sich aus der Gruppe in der Navigation (`GROUP_AREA` in `public/js/app.js`); `.layout[data-area]` setzt `--band` und `--band-ink`. Das Zeichen `public/img/belegbaum-mark.svg` trägt keine Bereichsfarben: Es ist einfarbig, in der Seitenleiste weiß, sonst Waldgrün (`--logo`), in beiden Optiken gleich. Regeln zum Logo: `docs/marke.md`.

### Tertiary: Zustandsfarben
- **Erledigt-Grün** (`success`, Füllung `success-fill`, Fläche `success-soft`): bezahlt, angenommen, Integritätsprüfung bestanden.
- **Offen-Orange** (`warning`, Füllung `warning-fill`, Fläche `warning-soft`): teilweise bezahlt, überfällig, offene Forderungen.
- **Gesendet-Blau** (`info`, Füllung `info-fill`, Fläche `info-soft`): gesendet, angesehen, umgewandelt.
- **Fehlerrot** (`danger`, Fläche `danger-soft`): Löschknopf, Fehlermeldung, gescheiterte Prüfung.
- Diagramme: Umsatz in `success-fill`, Ausgaben in `info-fill` (`--chart-a`, `--chart-b`).

### Neutral
- **Stein** (`bg`): Seitengrund; warm, gering gesättigt, ausdrücklich kein Creme.
- **Weiß** (`panel`): Karten, Tabellen, Felder, Dialoge.
- **Stein hell** (`panel-soft`): Zeilen-Hover, Summenzeilen, weiche Karten.
- **Tinte** (`text`): Fließtext, Tabellenkopflinie, aktiver Tab, Toast.
- **Moosgrau** (`muted`): Labels, Nebentext, Platzhalter.
- **Kante** (`border`) und **Haarlinie** (`line`): Rahmen der Flächen bzw. Trennlinien zwischen Tabellenzeilen.
- Seitenleiste innen: `sidebar-text` für Einträge, `sidebar-muted` für Gruppenköpfe und Fußzeile, `sidebar-line` für Trennlinien.

### Zweite Optik „Klassisch“
Überschreibt dieselben Variablen unter `:root[data-look="klassisch"]`: Grund #f1f5f9, Seitenleiste #0f172a, Akzent #2563eb, Rundungen 12/8/999 px, weiche Kartenschatten, Systemschrift statt Archivo, Status als farbige Pillen, Kopfband weiß statt Bereichsfarbe, in der Navigation gezeichnete Symbole (`icon()`) statt der Bereichsmarken. Werte dort nur pflegen, nicht erweitern.

### Named Rules
**The Ein-Bereich-eine-Farbe Rule.** Eine Bereichsfarbe erscheint nur als Quadratmarke in der Seitenleiste und als Kopfband ihres Bereichs. Sie färbt keine Knöpfe, Karten oder Diagramme.

**The Orange-heißt-offen Rule.** `warning` und `warning-fill` stehen ausschließlich für Geld, das offen oder überfällig ist. Fehler sind rot, Hinweise blau; Orange wird nie als Schmuck verwendet.

**The Dunkle-Tinte-im-Band Rule.** Text im Kopfband ist immer dunkel (`band-ink` bzw. die Bereichsvariante), auf jeder Bereichsfarbe; Fokusringe im Band nehmen dieselbe Tinte.

## Typography

**Display Font:** Archivo (selbst ausgeliefert, `public/fonts/`, Gewichte 400–800; Rückfall Systemschrift)
**Body Font:** Archivo
**Label/Mono Font:** Archivo; Ziffern durchgehend tabellarisch (`font-variant-numeric: tabular-nums` am `body`)

**Character:** Eine leicht technische Grotesk mit kräftigem Schwarzschnitt für Titel und ruhigem Regular für Daten. Die Spannung entsteht aus fetten, eng gesetzten Seitentiteln gegen kleine, weit gesperrte Versal-Labels.

### Hierarchy
- **Display** (800, 26 px, −0.02em): Seitentitel im Kopfband; mobil 20 px.
- **Headline** (700, 26 px, −0.01em, tabellarisch): Kennzahlwerte; mobil 20 px. Überfällig-Werte auf 800 und `warning`.
- **Title** (700, 16 px, −0.01em): Kartentitel, Dialogtitel, Summenzeile im Belegeditor.
- **Body** (400, 14 px, 1.5): Grundtext. **Body dicht** (13 px) für Tabellen, Knöpfe, Felder, Toasts.
- **Label** (700, 11 px, +0.1em, Versal): Tabellenköpfe, Kennzahl-Labels, Gruppenköpfe der Seitenleiste (+0.12em), Statusmarken (+0.07em), Spaltenköpfe im Editor und Board (+0.08em). Feldbeschriftungen sind 12 px/600 ohne Versal.

### Named Rules
**The Feste-Spalten Rule.** Beträge stehen rechtsbündig (`.num`), tabellarisch, ohne Umbruch. Eine Zahl, die springt, ist ein Fehler.

**The Versal-nur-für-Daten Rule.** Gesperrte Versalien beschriften Daten: Spalten, Kennzahlen, Status, Navigationsgruppen. Über Überschriften oder Fließtext stehen keine Versalzeilen.

## Layout

App-Gerüst aus fester Seitenleiste (240 px, `position: fixed`) und Hauptspalte. Oben klebt das Kopfband (mindestens 76 px hoch, Innenabstand 0 28 px) mit Seitentitel links, dann Suche (max. 240 px), Sprachumschalter und Benutzerchip. Der Inhalt hat 24 px oben/unten und 28 px seitlich.

Raster aus 2, 3 oder 4 Spalten mit 16 px Abstand; `cols-auto` füllt Kacheln ab 240 px. Kennzahlen bilden eine zusammenhängende Leiste: Abstand 0, die 1-px-Rahmen überlappen sich zu Trennlinien. Werkzeugleisten (Suche, Filter-Tabs, Knöpfe) stehen mit 10 px Abstand über der Tabelle, 16 px darunter.

Rhythmus: 4 / 8 / 14 / 16 / 20 / 24 / 28 px. Felder stehen 14 px auseinander, Karten haben 20 px Innenabstand, Tabellenzellen 11 × 14 px.

Unter 1200 px fährt die Seitenleiste als Schublade herein (Menüknopf im Band), damit Tablets quer die volle Breite für Tabellen haben. Unter 900 px entfallen Suche und Chip im Band, das Band schrumpft auf 60 px, Raster fallen auf eine Spalte (Kennzahlen auf zwei), Formularzeilen werden einspaltig, der Inhalt hat 16 px Rand. Unter 340 px rückt die Kopfleiste enger zusammen, unter 300 px werden Sprachwahl und Seitentitel schmaler, damit Titel nur an Leerzeichen umbrechen. Logische Eigenschaften (`inset-inline-start`, `margin-inline`) halten das Gerüst für RTL bereit.

## Elevation & Depth

Das Leitsystem ist flach. Tiefe entsteht durch Ton (Stein unter Weiß, Waldgrün neben Stein, Bereichsfarbe über allem) und durch 1-px-Linien. Karten und Board-Karten tragen `--shadow: none`. Schatten gibt es nur für Dinge, die über der Seite schweben.

### Shadow Vocabulary
- **Overlay** (`box-shadow: 0 18px 40px rgba(20, 40, 30, 0.22)`, `--shadow-lg`): Dialoge, Anmeldekarte, Toasts.
- **Dialoggrund** (`background: rgba(20, 32, 26, .55)`): abgedunkelte Seite hinter Dialogen.
- **Fokushof** (`box-shadow: 0 0 0 3px var(--primary-soft)`): Eingabefelder im Fokus; ein Zustand, keine Höhe.

### Named Rules
**The Flach-bis-es-schwebt Rule.** Was in der Seite liegt, hat keinen Schatten. Nur Dialog, Toast und Anmeldekarte heben sich ab.

## Shapes

Kantig. Alle drei Rundungsstufen (`radius`, `radius-sm`, `radius-pill`) stehen im Leitsystem auf 2 px, sodass auch Tabs, Chips und Zähler Rechtecke bleiben. Rahmen sind 1 px in `border`; Tabellenkopf und Summenfuß werden mit einer 1-px-Linie in `text` abgesetzt, die Summe im Belegeditor mit 2 px in `primary`. Die einzige wiederkehrende Form ist das Quadrat: Bereichsmarke in der Seitenleiste (10 px, aktiv 14 px), Statusmarke (9 px), Legendenpunkt. Kreise gibt es nur beim Ladekreisel.

Symbole sind gezeichnete 16-px-Strichzeichnungen mit eckigen Enden (`stroke-linecap: square`), als Maske in der Textfarbe (`icon()` in `public/js/ui.js`, Klassen `.icon-*`, Namen im Typ `IconName`).

## Components

### Buttons
Rechteckig und knapp, wie Schalter an einer Tafel.
- **Shape:** fast scharfkantig (2 px).
- **Primary:** Waldgrün mit weißem Text, 9 × 15 px, 13 px/600; Hover auf Tiefes Waldgrün.
- **Secondary (Standard):** weiß mit 1-px-Rahmen in `border`; Hover `panel-soft` und Rahmen `muted`.
- **Ghost:** ohne Fläche und Rahmen; Hover `primary-soft`. In der Seitenleiste unterstrichen statt hinterlegt.
- **Danger:** `danger` mit weißem Text.
- **Klein:** 6 × 10 px, 12 px. Deaktiviert: Deckkraft 0.55.
- **Focus:** 2-px-Ring in `primary` mit 2 px Abstand (im Kopfband in Bandtinte). Übergänge 0.15 s auf Farbe und Rahmen.
- Symbole im Knopf über `icon()`, mit Beschriftung oder `sr-only`-Text.

### Statusmarken (Signatur)
Quadrat plus Versaltext, 11 px/700, +0.07em, ohne Fläche. Die Form trägt den Zustand mit, damit er auch ohne Farbe lesbar ist:
- **gefüllt** = erledigt (bezahlt, angenommen; `success-fill`)
- **hohl** = offen (gesendet, angesehen; `info-fill`, 2-px-Rahmen)
- **gestrichelt** = Entwurf (`muted`, 1.5 px gestrichelt)
- **halb gefüllt** = teilweise bezahlt (`warning-fill`)
- **gefüllte Raute** = überfällig (`warning-fill`, um 45° gedrehtes Quadrat; Warnzeichen außerhalb der Quadrat-Grammatik)
- **durchgestrichen, Rahmen in `border`** = storniert, abgelaufen

### Chips
- **Style:** `panel-soft`, 2 px, 4 × 10 px, 12 px. Im Kopfband halbtransparentes Weiß (45 %) mit Bandtinte, 600.

### Filter-Tabs
- Aneinanderstoßende Rechtecke mit gemeinsamen 1-px-Rahmen (`margin-inline-end: -1px`), weiß, 12 px/600 in `muted`. Aktiv: Fläche in Tinte (`text`), weißer Text.

### Cards / Containers
- **Corner Style:** 2 px.
- **Background:** `panel`; weiche Variante `panel-soft`.
- **Shadow Strategy:** keine (siehe Elevation).
- **Border:** 1 px `border`.
- **Internal Padding:** 20 px; Kennzahl 16 × 20 px.

### Kennzahlenleiste
Label (Versal, `muted`) über Wert (26 px/700) über Nebenzeile (12 px, `muted`). Wertfarbe nach Bedeutung: Umsatz/Ausgaben `primary`, offene Forderungen und Überfälliges `warning`. Die Karten stoßen ohne Abstand aneinander.

### Inputs / Fields
- **Style:** weiß, 1 px `border`, 2 px, 9 × 11 px, 13 px; Platzhalter in `muted`. Beschriftung darüber 12 px/600.
- **Focus:** Rahmen `primary` plus 3-px-Hof in `primary-soft`, keine Umrisslinie.
- **Im Kopfband:** Rahmen transparent, das Band ist die Kante.

### Tables
Tabellenkopf in Label-Schrift auf Weiß, abgeschlossen mit 1-px-Linie in Tinte; Zeilen 11 × 14 px, getrennt durch `line`, Hover `panel-soft`. Summenzeile fett auf `panel-soft` mit Tintenlinie oben. Klickbare Zeilen über `data-href`.

### Navigation
- **Seitenleiste:** Waldgrün, Wortmarke 18 px/800 mit Zeichen (28 px, weiß, ohne Kachel und Ring). Gruppenköpfe 11 px/700 Versal +0.12em in `sidebar-muted`. Einträge 8 × 20 px, 500, mit 10-px-Quadrat in der Bereichsfarbe. Hover `sidebar-hover` und Weiß; aktiv `sidebar-active`, 700, Weiß, Quadrat auf 14 px vergrößert, oben und unten eine 1-px-Linie in `sidebar-line`.
- **Fußzeile:** Firma und Konto, Nebenlinks 11 px, 1-px-Trennlinie.
- **Mobil:** Schublade unter 900 px, Menüknopf mit gezeichnetem Symbol.

### Kopfband (Signatur)
Volle Breite der Hauptspalte, klebt oben, Fläche `--band` in der Bereichsfarbe, Text `--band-ink`. Trägt nur Titel, Suche, Sprache, Benutzer; die Primäraktion der Ansicht bleibt in der Werkzeugleiste darunter.

### Dialoge und Toasts
Dialog weiß, 2 px, max. 620 px (breit 980 px), Kopf und Fuß durch 1-px-Linien getrennt, Overlay-Schatten. Toast in Tinte (Erfolg `success`, Fehler `danger`), unten rechts, fährt in 0.2 s mit `cubic-bezier(.16, 1, .3, 1)` 10 px hoch; bei reduzierter Bewegung ohne Animation.

## Do's and Don'ts

### Do:
- **Do** jede neue Ansicht einer Navigationsgruppe zuordnen; Marke und Kopfband ergeben sich daraus (`data-area`).
- **Do** Farben, Rundungen und Schatten nur über die Variablen in `public/css/app.css` setzen, damit „Klassisch“ mitzieht.
- **Do** Beträge in `.num`-Spalten mit tabellarischen Ziffern setzen.
- **Do** Zustände über `.badge.<status>` zeigen, damit Form und Farbe zusammen tragen.
- **Do** Symbole über `icon()` als gezeichnete Masken einbinden.
- **Do** Text im Kopfband dunkel halten (`band-ink`), auch auf Finanzblau und Verkaufsgrün.

### Don't:
- **Don't** Bereichsfarben auf Knöpfe, Karten, Diagramme oder Statusmarken legen.
- **Don't** Orange für etwas anderes als offene oder überfällige Beträge verwenden.
- **Don't** Karten oder Tabellen mit Schatten anheben; Tiefe kommt aus Ton und 1-px-Linien.
- **Don't** Rundungen über 2 px oder Pillenformen im Leitsystem einführen.
- **Don't** Emoji oder Schriftzeichen als Symbole verwenden.
- **Don't** den Grund ins Creme oder Gelbliche ziehen; `bg` bleibt Stein.
- **Don't** die Optik „Klassisch“ als Ausgangspunkt für neue Oberflächen nehmen.
