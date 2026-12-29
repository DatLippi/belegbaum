# Projektseite

Die Projektseite stellt Belegbaum vor und beantwortet Fragen, nach denen Leute suchen. Sie liegt in `website/` und steht unter
<https://datlippi.github.io/belegbaum/>.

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
| Anleitungen, Handbuch, Server einrichten | `docs/anleitungen/`, `docs/tutorial.md`, `docs/selbst-hosten.md`, `docs/nas-coolify.md` |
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

Die Seite geht über GitHub Pages online. `.github/workflows/site.yml` baut sie nach jeder Änderung an `website/`, `docs/` oder der
Versionsnummer auf `main` neu; von Hand geht es unter Actions → „Project page“. Einmalig einrichten:

1. Settings → Pages → Source: **GitHub Actions**
2. Settings → Secrets and variables → Actions → „New repository secret“: Name `SITE_IMPRINT`, Inhalt
   `Name; Straße Hausnummer; PLZ Ort; E-Mail-Adresse`

Die Angaben erscheinen in Impressum und Datenschutzseite. Sie stehen im Secret und nicht im Repository, weil sie sonst für immer
in der Git-Historie blieben. Ohne das Secret veröffentlicht der Ablauf nichts.

Für einen anderen Webserver baust du die Seite selbst und lädst den Inhalt von `website/dist/` hoch:

```bash
npm run site:build -- --release
```

| Variable | Inhalt |
|---|---|
| `SITE_URL` | Adresse der Seite mit `https://`, auch mit Unterordner |
| `SITE_IMPRINT` | wie oben, oder einzeln als `SITE_OWNER`, `SITE_ADDRESS` (Zeilen mit `;` getrennt) und `SITE_EMAIL` |
| `SITE_HOST` | Name und Anschrift des Hosting-Anbieters für die Datenschutzseite, Zeilen mit `;` getrennt |

Der Bau bricht ab, wenn eine Angabe fehlt. Die Datenschutzseite nennt GitHub als Anbieter: Bei einem anderen Webserver muss dieser
Text angepasst werden, ebenso wenn eine Besucherzählung oder ein fremder Dienst dazukommt. Die Seite lädt nichts von anderen
Servern und setzt keine Cookies.
