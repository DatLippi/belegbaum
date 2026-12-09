---
version: 1
slug: "public-index-html"
primary_target: "public/index.html"
related_targets: ["public/css/app.css"]
---

# Verwaltungsoberfläche (Admin-SPA)

Scope: alle angemeldeten Ansichten der Verwaltung (public/index.html, public/css/app.css, public/js). Modus: operate.
Aufgabe: Belege anlegen, Listen prüfen, Zahlungen zuordnen, Monatsabschluss. Nutzer gemischt: Gelegenheitsnutzer und Vielnutzer.
Zwei Optiken, je Benutzer umschaltbar (`users.look`): „leitsystem“ (Standard) und „klassisch“ (Branchenstandard). Entscheidung der Maintainer 2026-12-07.

## Direction contract

THESIS: Jedes Modul hat seine Farbe wie ein Bereich in einem Leitsystem; man weiß immer, wo man ist. Abgelehnt wird die graue Fläche mit blauem Akzent und Pillen-Badges.
OWN-WORLD: Dunkelgrüne Seitenleiste, Modulgruppen mit Farbmarke (Verkauf grün, Finanzen blau, Arbeit gelb, System silbergrau); Kopfband in der Modulfarbe; Grund warm-hell als Stein in niedriger Sättigung (#f1efea), kein Creme; der Detektor-Hinweis „cream“ ist bewusst angenommen, weil der Nutzer „warm“ verlangt hat; Flächen weiß; Bereichsmarke und Kopfband tragen dieselbe Farbe (Übersicht Kalkweiß, Verkauf Grün, Finanzen Blau, Arbeit Gelb, System Silbergrau), Text im Band dunkel; kantige Ecken (2 px), 1-px-Linien, keine Schatten außer Overlays; Archivo, tabellarische Ziffern; Status als Quadratmarke plus Versal-Text: gefüllt = erledigt, hohl = offen, gestrichelt = Entwurf, Orange nur für offen/überfällig; überfällig ist eine Raute (Warnzeichen außerhalb der Quadrat-Grammatik).
STORY: Der Nutzer erkennt am Kopfband sofort den Bereich, liest Beträge ruhig in festen Spalten, sieht Überfälliges ohne Alarmflut und schaltet in den Einstellungen bei Bedarf auf „Klassisch“.
FIRST VIEWPORT: Links 240 px Leiste dunkelgrün mit Wortmarke und Gruppen; oben Kopfband in Modulfarbe mit Seitentitel, Suche, Sprache, Benutzer; darunter Kennzahlen als zusammenhängende Leiste mit Trennlinien, dann Werkzeugleiste und Tabelle. Primäraktion bleibt der Knopf der Ansicht.
FORM: Heiteres Leitsystem, Platz 4 der eigenen Liste, aus Runde 1 vom Nutzer behalten; seed:4124bf588cadd9c2
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
