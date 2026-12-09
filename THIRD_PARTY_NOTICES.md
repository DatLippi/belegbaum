# Hinweise zu Drittmaterial

Belegbaum selbst steht unter der MIT-Lizenz (siehe `LICENSE`). Dieses Dokument listet fremdes Material, das im
Repository mitgeliefert wird oder zur Laufzeit aus Abhängigkeiten stammt, mit Herkunft und Lizenz.

Stand: 2026-11-30

## Im Repository mitgeliefert

| Datei(en) | Herkunft | Lizenz | Weitergabe |
|---|---|---|---|
| `src/fonts/LiberationSans-Regular.ttf`, `src/fonts/LiberationSans-Bold.ttf` | Liberation Fonts 2.1.5 (Red Hat; Glyphen von Google/Arimo), entnommen aus dem Debian-Paket `fonts-liberation` 1:2.1.5-3, <https://github.com/liberationfonts> | SIL Open Font License 1.1, vollständiger Text in `src/fonts/LICENSE` | erlaubt, auch eingebettet in erzeugte PDFs; die Schriften dürfen nicht einzeln verkauft werden, abgeleitete Schriften nicht „Liberation“ heißen. Für mit den Schriften erzeugte Dokumente gilt die OFL nicht. |
| `test/fixtures/einvoice/peppol-ubl-mustang.xml`, `test/fixtures/einvoice/zugferd-pdfbox.pdf` | mit dem Mustang-Validator 2.17.0 (<https://www.mustangproject.org>, Apache-2.0) aus eigenen, fiktiven Beispieldaten erzeugt (siehe `test/fixtures/einvoice/README.md`) | Bestandteil dieses Projekts (MIT); das Werkzeug überträgt keine Lizenz auf seine Ausgaben | erlaubt |

Weitere fremde Dateien (Icons, Bilder, gebündelte Bibliotheken, XSD- oder Schematron-Dateien) enthält das Repository
nicht. Das Frontend (`public/`) ist eigener Code ohne eingebettete Fremdbibliotheken.

## Zur Laufzeit oder bei Prüfungen bezogen

| Material | Herkunft | Lizenz | Hinweis |
|---|---|---|---|
| sRGB-Farbprofil `sRGB_IEC61966_2_1.icc` (PDF/A-Ausgabebedingung) | Bestandteil des npm-Pakets `pdfkit` | mit PDFKit (MIT) verteilt; das sRGB-Profil des International Color Consortium ist frei weitergebbar | kommt über `npm ci` in `node_modules/`, liegt nicht im Repository |
| AFM-Metriken der PDF-Standardschriften (Helvetica, Times, Courier, Symbol, ZapfDingbats) | Adobe Systems, Bestandteil von `pdfkit` | Adobe Core-14-AFM-Lizenz (Nutzung, Kopie und Weitergabe erlaubt) | wie oben, nur über `node_modules/` |
| Mustang-CLI 2.17.0 mit XSD- und Schematron-Regeln (EN 16931, XRechnung/KoSIT) und veraPDF | Maven Central, <https://www.mustangproject.org> | Apache-2.0 (Mustang); mitgelieferte Regelwerke unter ihren eigenen Lizenzen | wird von `scripts/validate-einvoice.sh` mit fester Prüfsumme in den Nutzer-Cache geladen; nicht im Repository und nicht im Container-Image |
| Container-Basisimage `node:22-bookworm-slim` und PostgreSQL-Client | Docker Hub / Debian / PostgreSQL | jeweilige Lizenzen der Debian-Pakete, Node.js (MIT), PostgreSQL (PostgreSQL-Lizenz) | wer das Image weitergibt, gibt diese Pakete mit weiter |

## npm-Abhängigkeiten

Ausgelesen aus `package-lock.json` und `node_modules/*/package.json`.

**Laufzeit** (`dependencies`: bcryptjs, cookie-parser, dotenv, express, imapflow, jsonwebtoken, multer, nodemailer,
pdfkit, pg, qrcode – mit allen Unterabhängigkeiten 187 Pakete):

| Lizenz | Pakete |
|---|---|
| MIT | 164 (darunter busboy und streamsearch, deren Lizenzangabe im alten Format steht, sowie png-js ohne `license`-Feld, aber mit MIT-Lizenzdatei) |
| ISC | 14 |
| BSD-3-Clause | 3 |
| Apache-2.0 | 2 |
| BSD-2-Clause | 1 |
| MIT-0 | 1 (nodemailer) |
| 0BSD | 1 (tslib) |
| MIT oder EUPL-1.1+ (zur Wahl) | 1 (`@zone-eu/mailsplit`, über imapflow); Belegbaum nutzt es unter MIT |

Ein optionales Paket steht unter MIT.

**Entwicklung** (`devDependencies`: eslint, @eslint/js, globals, jsdom, typescript, @types/node – 134 Pakete):
MIT, MIT-0, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, BlueOak-1.0.0 und CC0-1.0. Sie landen nicht im
Container-Image und nicht in der Laufzeit.

Keine Abhängigkeit steht unter einer Copyleft-Lizenz, die Belegbaum binden würde, und keine unter einer
nicht freien Lizenz. Beim Aktualisieren von Abhängigkeiten lässt sich die Übersicht mit einem kurzen Skript über
`node_modules/*/package.json` erneut erzeugen.
