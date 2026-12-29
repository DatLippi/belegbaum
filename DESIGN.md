---
name: Belegbaum
description: Selbst gehostetes Rechnungsprogramm; Verwaltung in Nachtblau und Weiß mit Apricot als Wegmarke.
colors:
  bg: "#f1f4f9"
  panel: "#ffffff"
  panel-soft: "#f6f8fb"
  sidebar: "#0f1728"
  sidebar-hover: "#1b2740"
  sidebar-active: "#26345a"
  sidebar-text: "#cdd5e5"
  sidebar-muted: "#93a0ba"
  sidebar-line: "#26334f"
  primary: "#24407f"
  primary-dark: "#1a3066"
  primary-soft: "#e2e8f6"
  link: "#24407f"
  text: "#0f1728"
  muted: "#56627a"
  border: "#d5dbe6"
  line: "#e4e8f0"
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
  area-mark: "#5b6a8a"
  accent: "#ffc48a"
  chart-a: "#24407f"
  chart-b: "#ffc48a"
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
  radius: "12px"
  radius-sm: "9px"
  radius-pill: "9px"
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
  topbar:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    typography: "{typography.display}"
    height: "76px"
  tab-active:
    backgroundColor: "{colors.text}"
    textColor: "{colors.panel}"
    rounded: "{rounded.radius-pill}"
    padding: "7px 14px"
---

# Design System: Belegbaum

## Overview

**Creative North Star: "Nachtblau und Papier"**

Die Verwaltung ist ein dunkler Rahmen um helles Papier. Links steht eine nachtblaue Leiste, daneben liegen die Belege auf weißen Flächen vor einem hellen, kühlen Grund. Nur eine Stelle leuchtet: Apricot markiert in der Leiste die offene Seite. Wer aufsieht, weiß sofort, wo er ist, und liest dann in Ruhe seine Zahlen.

Dieselben Farben trägt die Projektseite. Dort steht der gezeichnete Belegbaum; in der Verwaltung kommt er nicht vor, denn hier wird gearbeitet.

Die Oberfläche ist nüchtern und dicht: Karten mit 12 px und Knöpfe mit 9 px Rundung, 1-px-Linien statt Schatten, Archivo mit tabellarischen Ziffern, Beträge rechtsbündig in festen Spalten. Status erscheint als kleines Quadrat plus Versaltext, dessen Form den Zustand mitträgt. Orange steht nur dort, wo Geld offen oder überfällig ist.

Daneben gibt es die zweite Optik „Klassisch“ mit kräftigem Blau, Pillen-Badges und Systemschrift, die jeder Benutzer in den Einstellungen wählen kann (`users.look`, `<html data-look="klassisch">`). Neue Oberflächen entstehen in „Nachtblau“ und werden in „Klassisch“ nur mitgezogen. Gespeichert ist „Nachtblau“ unter dem früheren Namen `leitsystem`, damit bestehende Konten ihre Wahl behalten.

**Key Characteristics:**
- Nachtblaue Seitenleiste (240 px), weiße Kopfzeile, heller Grund, weiße Flächen.
- Apricot markiert die offene Seite und sonst wenig.
- Rundungen: 12 px für Karten, 9 px für Knöpfe, Felder und Tabs.
- Flach: 1-px-Linien und Tonflächen; Schatten nur für Overlays.
- Archivo, tabellarische Ziffern, Versal-Labels mit weiter Laufweite.
- Status als geformte Quadratmarke plus Versaltext.

## Colors

Nachtblau als Rahmen, Königsblau für alles, was man anklickt, ein kühler heller Grund und Apricot als einzige Wegmarke.

### Primary
- **Nachtblau** (`sidebar`, `text`, `--logo`): Seitenleiste, Text, Zeichen, aktiver Filter-Tab, Toast. In der Leiste liegt die offene Seite auf `sidebar-active`, der Hover auf `sidebar-hover`.
- **Königsblau** (`primary`, `link`): Hauptknopf, Textlinks, Fokusring, Akzentfarbe der Formularelemente (`accent-color`), Linie unter der Summe im Belegeditor. Hover auf `primary-dark`.
- **Königsblau hell** (`primary-soft`): Fokushof um Eingabefelder, Hover der Ghost-Knöpfe, Ablagefläche im Aufgaben-Board, der nächste Schritt im Tutorial.

### Secondary
- **Apricot** (`accent`): Marke der offenen Seite in der Seitenleiste und markierter Text (`::selection`).
- **Leistenmarke** (`--area-*`): graublaues Quadrat vor jedem Eintrag, in allen Bereichen gleich. Die Bereiche ergeben sich aus der Gruppe in der Navigation (`GROUP_AREA` in `public/js/app.js`, `data-area`); auseinanderhalten kann man sie an den Gruppenköpfen.

Das Zeichen `public/img/belegbaum-mark.svg` ist einfarbig, in der Seitenleiste weiß, sonst Nachtblau (`--logo`), in beiden Optiken gleich. Regeln zum Logo: `docs/marke.md`.

### Tertiary: Zustandsfarben
- **Erledigt-Grün** (`success`, Füllung `success-fill`, Fläche `success-soft`): bezahlt, angenommen, Integritätsprüfung bestanden, Fortschritt im Tutorial.
- **Offen-Orange** (`warning`, Füllung `warning-fill`, Fläche `warning-soft`): teilweise bezahlt, überfällig, offene Forderungen.
- **Gesendet-Blau** (`info`, Füllung `info-fill`, Fläche `info-soft`): gesendet, angesehen, umgewandelt.
- **Fehlerrot** (`danger`, Fläche `danger-soft`): Löschknopf, Fehlermeldung, gescheiterte Prüfung.
- Diagramme: Umsatz in Königsblau, Ausgaben in Apricot mit dunklerer Kante (`--chart-a`, `--chart-b`, `--chart-b-line`).

### Neutral
- **Nebel** (`bg`): Seitengrund, hell und kühl.
- **Weiß** (`panel`): Kopfzeile, Karten, Tabellen, Felder, Dialoge.
- **Nebel hell** (`panel-soft`): Zeilen-Hover, Summenzeilen, weiche Karten.
- **Schiefer** (`muted`): Labels, Nebentext, Platzhalter.
- **Kante** (`border`) und **Haarlinie** (`line`): Rahmen der Flächen bzw. Trennlinien zwischen Tabellenzeilen.
- Seitenleiste innen: `sidebar-text` für Einträge, `sidebar-muted` für Gruppenköpfe und Fußzeile, `sidebar-line` für Trennlinien.

### Zweite Optik „Klassisch“
Überschreibt dieselben Variablen unter `:root[data-look="klassisch"]`: Grund #f1f5f9, Seitenleiste #0f172a, Akzent #2563eb, Rundungen 12/8/999 px, weiche Kartenschatten, Systemschrift statt Archivo, Status als farbige Pillen, in der Navigation gezeichnete Symbole (`icon()`) statt der Quadrate. Werte dort nur pflegen, nicht erweitern.

### Named Rules
**The Apricot-zeigt-den-Ort Rule.** Apricot markiert die offene Seite, dazu die zweite Reihe im Diagramm und ausgewählten Text. Es färbt keine Knöpfe, Karten oder Statusmarken.

**The Orange-heißt-offen Rule.** `warning` und `warning-fill` stehen ausschließlich für Geld, das offen oder überfällig ist. Fehler sind rot, Hinweise blau; Orange wird nie als Schmuck verwendet.

**The Blau-lässt-sich-klicken Rule.** Königsblau gehört Knöpfen, Links und Auswahl. Ausnahmen sind der Umsatz als Kennzahl und im Diagramm.

## Typography

**Display Font:** Archivo (selbst ausgeliefert, `public/fonts/`, Gewichte 400–800; Rückfall Systemschrift)
**Body Font:** Archivo
**Label/Mono Font:** Archivo; Ziffern durchgehend tabellarisch (`font-variant-numeric: tabular-nums` am `body`)

**Character:** Eine leicht technische Grotesk mit kräftigem Schwarzschnitt für Titel und ruhigem Regular für Daten. Die Spannung entsteht aus fetten, eng gesetzten Seitentiteln gegen kleine, weit gesperrte Versal-Labels.

### Hierarchy
- **Display** (800, 26 px, −0.02em): Seitentitel in der Kopfzeile; mobil 20 px.
- **Headline** (700, 26 px, −0.01em, tabellarisch): Kennzahlwerte; mobil 20 px. Überfällig-Werte auf 800 und `warning`.
- **Title** (700, 16 px, −0.01em): Kartentitel, Dialogtitel, Summenzeile im Belegeditor.
- **Body** (400, 14 px, 1.5): Grundtext. **Body dicht** (13 px) für Tabellen, Knöpfe, Felder, Toasts.
- **Label** (700, 11 px, +0.1em, Versal): Tabellenköpfe, Kennzahl-Labels, Gruppenköpfe der Seitenleiste (+0.12em), Statusmarken (+0.07em), Spaltenköpfe im Editor und Board (+0.08em). Feldbeschriftungen sind 12 px/600 ohne Versal.

### Named Rules
**The Feste-Spalten Rule.** Beträge stehen rechtsbündig (`.num`), tabellarisch, ohne Umbruch. Eine Zahl, die springt, ist ein Fehler.

**The Versal-nur-für-Daten Rule.** Gesperrte Versalien beschriften Daten: Spalten, Kennzahlen, Status, Navigationsgruppen. Über Überschriften oder Fließtext stehen keine Versalzeilen.

## Layout

App-Gerüst aus fester Seitenleiste (240 px, `position: fixed`) und Hauptspalte. Oben klebt die weiße Kopfzeile (mindestens 76 px hoch, Innenabstand 0 28 px) mit Seitentitel links, dann Suche (max. 240 px), Sprachumschalter und Benutzerchip. Der Inhalt hat 24 px oben/unten und 28 px seitlich.

Raster aus 2, 3 oder 4 Spalten mit 16 px Abstand; `cols-auto` füllt Kacheln ab 240 px. Kennzahlen stehen als einzelne Karten im selben Raster. Werkzeugleisten (Suche, Filter-Tabs, Knöpfe) stehen mit 10 px Abstand über der Tabelle, 16 px darunter.

Rhythmus: 4 / 8 / 14 / 16 / 20 / 24 / 28 px. Felder stehen 14 px auseinander, Karten haben 20 px Innenabstand, Tabellenzellen 11 × 14 px.

Unter 1200 px fährt die Seitenleiste als Schublade herein (Menüknopf in der Kopfzeile), damit Tablets quer die volle Breite für Tabellen haben. Unter 900 px entfallen Suchfeld und Name in der Kopfzeile, sie schrumpft auf 60 px, Raster fallen auf eine Spalte (Kennzahlen auf zwei), Formularzeilen werden einspaltig, der Inhalt hat 16 px Rand. Unter 340 px rückt die Kopfleiste enger zusammen, unter 300 px werden Sprachwahl und Seitentitel schmaler, damit Titel nur an Leerzeichen umbrechen. Logische Eigenschaften (`inset-inline-start`, `margin-inline`) halten das Gerüst für RTL bereit.

## Elevation & Depth

Die Oberfläche ist flach. Tiefe entsteht durch Ton (Nebel unter Weiß, Nachtblau daneben) und durch 1-px-Linien. Karten und Board-Karten tragen `--shadow: none`. Schatten gibt es nur für Dinge, die über der Seite schweben.

### Shadow Vocabulary
- **Overlay** (`box-shadow: 0 18px 40px rgba(15, 23, 40, 0.22)`, `--shadow-lg`): Dialoge, Anmeldekarte, Toasts.
- **Dialoggrund** (`background: rgba(15, 23, 40, .55)`): abgedunkelte Seite hinter Dialogen.
- **Fokushof** (`box-shadow: 0 0 0 3px var(--primary-soft)`): Eingabefelder im Fokus; ein Zustand, keine Höhe.

### Named Rules
**The Flach-bis-es-schwebt Rule.** Was in der Seite liegt, hat keinen Schatten. Nur Dialog, Toast und Anmeldekarte heben sich ab.

## Shapes

Sanft gerundet: Karten und Dialoge mit 12 px (`radius`), Knöpfe, Felder, Tabs und Chips mit 9 px (`radius-sm`, `radius-pill`). Rahmen sind 1 px in `border`; Tabellenkopf und Summenfuß werden mit einer 1-px-Linie in `text` abgesetzt, die Summe im Belegeditor mit 2 px in `primary`. Die wiederkehrende Form ist das kantige Quadrat: Marke in der Seitenleiste (10 px, aktiv 14 px), Statusmarke (9 px), Legendenpunkt. Farbige Streifen an einer Seite gerundeter Karten gibt es nicht; ein Quadrat vor dem Text übernimmt das (`.next-mark`).

Symbole sind gezeichnete 16-px-Strichzeichnungen mit eckigen Enden (`stroke-linecap: square`), als Maske in der Textfarbe (`icon()` in `public/js/ui.js`, Klassen `.icon-*`, Namen im Typ `IconName`).

## Components

### Buttons
Knapp und deutlich.
- **Shape:** 9 px Rundung.
- **Primary:** Königsblau mit weißem Text, 9 × 15 px, 13 px/600; Hover auf `primary-dark`.
- **Secondary (Standard):** weiß mit 1-px-Rahmen in `border`; Hover `panel-soft` und Rahmen `muted`.
- **Ghost:** ohne Fläche und Rahmen; Hover `primary-soft`. In der Seitenleiste unterstrichen statt hinterlegt.
- **Danger:** `danger` mit weißem Text.
- **Klein:** 6 × 10 px, 12 px. Deaktiviert: Deckkraft 0.55.
- **Focus:** 2-px-Ring in `primary` mit 2 px Abstand (in der Kopfzeile in Nachtblau). Übergänge 0.15 s auf Farbe und Rahmen.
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
- **Style:** `panel-soft`, 9 px, 4 × 10 px, 12 px; in der Kopfzeile 600.

### Filter-Tabs
- Einzelne Schalter mit 4 px Abstand und 1-px-Rahmen, weiß, 12 px/600 in `muted`. Aktiv: Fläche in Tinte (`text`), weißer Text.

### Cards / Containers
- **Corner Style:** 12 px.
- **Background:** `panel`; weiche Variante `panel-soft`.
- **Shadow Strategy:** keine (siehe Elevation).
- **Border:** 1 px `border`.
- **Internal Padding:** 20 px; Kennzahl 16 × 20 px.

### Kennzahlen
Label (Versal, `muted`) über Wert (26 px/700) über Nebenzeile (12 px, `muted`). Wertfarbe nach Bedeutung: Umsatz/Ausgaben `primary`, offene Forderungen und Überfälliges `warning`.

### Inputs / Fields
- **Style:** weiß, 1 px `border`, 9 px Rundung, 9 × 11 px, 13 px; Platzhalter in `muted`. Beschriftung darüber 12 px/600.
- **Focus:** Rahmen `primary` plus 3-px-Hof in `primary-soft`, keine Umrisslinie.

### Tables
Tabellenkopf in Label-Schrift auf Weiß, abgeschlossen mit 1-px-Linie in Tinte; Zeilen 11 × 14 px, getrennt durch `line`, Hover `panel-soft`. Summenzeile fett auf `panel-soft` mit Tintenlinie oben. Klickbare Zeilen über `data-href`.

### Navigation
- **Seitenleiste:** Nachtblau, Wortmarke 18 px/800 mit Zeichen (28 px, weiß, ohne Kachel und Ring). Gruppenköpfe 11 px/700 Versal +0.12em in `sidebar-muted`. Einträge 8 × 20 px, 500, mit graublauem 10-px-Quadrat. Hover `sidebar-hover` und Weiß; aktiv `sidebar-active`, 700, Weiß, Quadrat in Apricot und auf 14 px vergrößert, oben und unten eine 1-px-Linie in `sidebar-line`.
- **Fußzeile:** Firma und Konto, Nebenlinks 11 px, 1-px-Trennlinie.
- **Mobil:** Schublade unter 900 px, Menüknopf mit gezeichnetem Symbol.

### Kopfzeile
Volle Breite der Hauptspalte, klebt oben, weiß mit 1-px-Linie darunter (`--band`, `--band-ink`). Trägt nur Titel, Suche, Sprache, Benutzer; die Primäraktion der Ansicht bleibt in der Werkzeugleiste darunter.

### Dialoge und Toasts
Dialog weiß, 12 px Rundung, max. 620 px (breit 980 px), Kopf und Fuß durch 1-px-Linien getrennt, Overlay-Schatten. Toast in Tinte (Erfolg `success`, Fehler `danger`), unten rechts, fährt in 0.2 s mit `cubic-bezier(.16, 1, .3, 1)` 10 px hoch; bei reduzierter Bewegung ohne Animation.

## Do's and Don'ts

### Do:
- **Do** jede neue Ansicht einer Navigationsgruppe zuordnen (`GROUP_AREA`).
- **Do** Farben, Rundungen und Schatten nur über die Variablen in `public/css/app.css` setzen, damit „Klassisch“ mitzieht.
- **Do** Beträge in `.num`-Spalten mit tabellarischen Ziffern setzen.
- **Do** Zustände über `.badge.<status>` zeigen, damit Form und Farbe zusammen tragen.
- **Do** Symbole über `icon()` als gezeichnete Masken einbinden.

### Don't:
- **Don't** Apricot auf Knöpfe, Karten oder Statusmarken legen.
- **Don't** den Bereichen wieder eigene Farben geben; Auswahl der Maintainer vom 2026-12-29.
- **Don't** Orange für etwas anderes als offene oder überfällige Beträge verwenden.
- **Don't** Karten oder Tabellen mit Schatten anheben; Tiefe kommt aus Ton und 1-px-Linien.
- **Don't** Pillenformen in „Nachtblau“ einführen oder farbige Streifen an gerundete Karten setzen.
- **Don't** Emoji oder Schriftzeichen als Symbole verwenden.
- **Don't** den Grund ins Creme oder Gelbliche ziehen; `bg` bleibt kühl.
- **Don't** die Optik „Klassisch“ als Ausgangspunkt für neue Oberflächen nehmen.
