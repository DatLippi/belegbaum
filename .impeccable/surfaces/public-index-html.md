---
version: 1
slug: "public-index-html"
primary_target: "public/index.html"
related_targets: ["public/css/app.css"]
---

# Verwaltungsoberfläche (Admin-SPA)

Scope: alle angemeldeten Ansichten der Verwaltung (public/index.html, public/css/app.css, public/js). Modus: operate.
Aufgabe: Belege anlegen, Listen prüfen, Zahlungen zuordnen, Monatsabschluss. Nutzer gemischt: Gelegenheitsnutzer und Vielnutzer.
Zwei Optiken, je Benutzer umschaltbar (`users.look`): „leitsystem“ (Standard) und „klassisch“ (Branchenstandard). Entscheidung der Maintainer 2026-12-07; „leitsystem“ heißt seit 2026-12-29 in der Oberfläche „Nachtblau“ und sieht auch so aus.

## Direction contract

THESIS: Ein nachtblauer Rahmen um helles Papier; Apricot zeigt, wo man ist. Ausgewählt von den Maintainern am 2026-12-29 aus gezeigten Mustern, gemeinsam mit der Projektseite.
OWN-WORLD: Nachtblaue Seitenleiste mit gleichen graublauen Marken, die offene Seite in Apricot; weiße Kopfzeile; kühler heller Grund (#f1f4f9), weiße Flächen; Karten 12 px, Knöpfe und Felder 9 px Rundung, 1-px-Linien, keine Schatten außer Overlays; Archivo, tabellarische Ziffern; Status als Quadratmarke plus Versal-Text: gefüllt = erledigt, hohl = offen, gestrichelt = Entwurf, Orange nur für offen/überfällig, überfällig als Raute.
STORY: Der Nutzer sieht in der Leiste, wo er ist, liest Beträge ruhig in festen Spalten, erkennt Überfälliges ohne Alarmflut und schaltet in den Einstellungen bei Bedarf auf „Klassisch“.
FIRST VIEWPORT: Links 240 px Leiste mit Wortmarke und Gruppen; oben weiße Kopfzeile mit Seitentitel, Suche, Benutzer; darunter Kennzahlen als Karten, dann Werkzeugleiste und Tabelle. Primäraktion bleibt der Knopf der Ansicht.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
