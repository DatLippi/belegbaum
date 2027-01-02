# Third-party notices

Belegbaum itself is under the MIT License (see `LICENSE`). This document lists third-party material that ships with the
repository or comes from dependencies at runtime, with its origin and licence.

As of: 2026-11-30

## Shipped in the repository

| File(s) | Origin | Licence | Redistribution |
|---|---|---|---|
| `src/fonts/LiberationSans-Regular.ttf`, `src/fonts/LiberationSans-Bold.ttf` | Liberation Fonts 2.1.5 (Red Hat; glyphs by Google/Arimo), taken from the Debian package `fonts-liberation` 1:2.1.5-3, <https://github.com/liberationfonts> | SIL Open Font License 1.1, full text in `src/fonts/LICENSE` | allowed, also embedded in generated PDFs; the fonts must not be sold on their own, and derived fonts must not be called "Liberation". The OFL does not apply to documents created with the fonts. |
| `public/fonts/archivo-latin.woff2`, `public/fonts/archivo-latin-ext.woff2` | Archivo, © The Archivo Project Authors, <https://github.com/Omnibus-Type/Archivo> | SIL Open Font License 1.1, full text in `public/fonts/LICENSE` | allowed, also on the project page, which ships the licence text; the fonts must not be sold on their own. |
| `test/fixtures/einvoice/peppol-ubl-mustang.xml`, `test/fixtures/einvoice/zugferd-pdfbox.pdf` | generated with the Mustang validator 2.17.0 (<https://www.mustangproject.org>, Apache-2.0) from our own, fictitious sample data (see `test/fixtures/einvoice/README.md`) | part of this project (MIT); the tool does not pass a licence on to its output | allowed |

The browser library driver.js lies in `public/vendor/`, with origin and licence (MIT) in `public/vendor/README.md`. The
repository contains no other third-party files (icons, images, XSD or Schematron files).

## Obtained at runtime or for checks

| Material | Origin | Licence | Note |
|---|---|---|---|
| sRGB colour profile `sRGB_IEC61966_2_1.icc` (PDF/A output intent) | part of the npm package `pdfkit` | distributed with PDFKit (MIT); the sRGB profile of the International Color Consortium may be redistributed freely | comes with `npm ci` into `node_modules/`, is not in the repository |
| AFM metrics of the standard PDF fonts (Helvetica, Times, Courier, Symbol, ZapfDingbats) | Adobe Systems, part of `pdfkit` | Adobe Core 14 AFM licence (use, copying and redistribution allowed) | as above, only through `node_modules/` |
| Mustang CLI 2.17.0 with XSD and Schematron rules (EN 16931, XRechnung/KoSIT) and veraPDF | Maven Central, <https://www.mustangproject.org> | Apache-2.0 (Mustang); the included rule sets are under their own licences | `scripts/validate-einvoice.sh` downloads it into the user's cache with a fixed checksum; not in the repository and not in the container image |
| Container base image `node:22-bookworm-slim` and PostgreSQL client | Docker Hub / Debian / PostgreSQL | the respective licences of the Debian packages, Node.js (MIT), PostgreSQL (PostgreSQL License) | whoever passes the image on also passes these packages on |
| restic 0.20.0, container image `restic/restic` | Docker Hub, <https://restic.net> | BSD 2-Clause | `deploy/belegbaum-host offsite` loads it with a fixed checksum on servers that set up a second place for the backup; not in the repository and not in the container image |

## npm dependencies

Read from `package-lock.json` and `node_modules/*/package.json`.

**Runtime** (`dependencies`: bcryptjs, cookie-parser, dotenv, express, imapflow, jsonwebtoken, multer, nodemailer,
pdfkit, pg, qrcode – 187 packages with all their dependencies):

| Licence | Packages |
|---|---|
| MIT | 164 (including busboy and streamsearch, which state their licence in the old format, and png-js without a `license` field but with an MIT licence file) |
| ISC | 14 |
| BSD-3-Clause | 3 |
| Apache-2.0 | 2 |
| BSD-2-Clause | 1 |
| MIT-0 | 1 (nodemailer) |
| 0BSD | 1 (tslib) |
| MIT or EUPL-1.1+ (your choice) | 1 (`@zone-eu/mailsplit`, through imapflow); Belegbaum uses it under MIT |

One optional package is under MIT.

**Development** (`devDependencies`: eslint, @eslint/js, globals, jsdom, typescript, @types/node – 134 packages):
MIT, MIT-0, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, BlueOak-1.0.0 and CC0-1.0. They end up neither in the
container image nor in the runtime.

No dependency is under a copyleft licence that would bind Belegbaum, and none is under a non-free licence. After
updating dependencies, a short script over `node_modules/*/package.json` can regenerate the overview.
