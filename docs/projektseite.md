# Projektseite

Die Projektseite stellt Belegbaum vor und beantwortet Fragen, nach denen Leute suchen. Sie liegt in `website/` und ist
**noch nicht veröffentlicht**: Impressum und Datenschutzseite brauchen vorher Namen und Anschrift des Betreibers.

## Entwurf ansehen

```bash
npm install
npm run site:build
```

Danach `website/dist/index.html` im Browser öffnen. Ein Server ist nicht nötig. Der Entwurf ist für Suchmaschinen gesperrt.

## Woher die Inhalte kommen

| Teil der Seite | Quelle |
|---|---|
| Startseite, Impressum, Datenschutz | `website/texts/de.mjs` und `en.mjs`, Aufbau in `website/layout.mjs` |
| Anleitungen, Handbuch, Server einrichten | `docs/anleitungen/`, `docs/tutorial.md`, `docs/selbst-hosten.md` |
| Aussehen | `website/site.css`: Nachtblau, Weiß und Apricot, Schrift nach [`marke.md`](marke.md) |
| Gezeichneter Baum | `website/tree.mjs`, Namen und Beträge der Belege unter `hero.tree` in den Texten |
| Bilder der Startseite | `website/images/`, aufgenommen mit `website/take-pictures.mjs` |
| Versionsnummer | `package.json` |

Wer eine Anleitung ändert, ändert damit auch die Seite. Eine neue Anleitung braucht einen Eintrag in `DOCS`
(`website/build.mjs`) sowie Titel und Beschreibung unter `docs` in `website/texts/de.mjs`. `test/website.test.js` prüft
Links, Sprungmarken, Titel und Beschreibungen und vergleicht die Installationsbefehle mit der README.

## Bilder neu aufnehmen

Nötig nach sichtbaren Änderungen an Dashboard, Rechnung, Mahnwesen, Zeiterfassung oder Archiv. Nur mit frischen Demo-Daten
(`npm run seed`) und einem laufenden Server. Playwright gehört nicht zu den Abhängigkeiten von Belegbaum:

```bash
PLAYWRIGHT=/pfad/zu/playwright/index.mjs BELEGBAUM_URL=http://127.0.0.1:3000 node website/take-pictures.mjs
```

## Veröffentlichen

Erst nach Zustimmung des Betreibers. Der Bau bricht ab, wenn eine dieser Angaben fehlt. Sie kommen als Umgebungsvariablen
und stehen nicht im Repository:

| Variable | Inhalt |
|---|---|
| `SITE_URL` | Adresse der Seite mit `https://`, auch mit Unterordner |
| `SITE_OWNER` | Name für das Impressum |
| `SITE_ADDRESS` | Anschrift, Zeilen mit `;` getrennt |
| `SITE_EMAIL` | E-Mail-Adresse für das Impressum |
| `SITE_HOST` | Name und Anschrift des Hosting-Anbieters für die Datenschutzseite, Zeilen mit `;` getrennt |

```bash
npm run site:build -- --release
```

Der Inhalt von `website/dist/` lässt sich auf jeden Webserver legen. Die Seite lädt nichts von anderen Servern und setzt
keine Cookies. Kommt eine Besucherzählung oder ein fremder Dienst dazu, muss die Datenschutzseite vorher angepasst werden.
