<!-- translated-from: README.md sha256:04b89950a2a0 -->
# Belegbaum

<!-- languages:start -->
[English](README.md) · **Deutsch** · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)
<!-- languages:end -->

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: Rechnung schreiben, als E-Rechnung senden, Bankzahlung zuordnen, und jede Änderung landet in einer Hash-Kette" width="800"></a>
</p>

<!-- readme-ai:badges:start -->
<img src="https://img.shields.io/badge/Express-000000.svg?style=flat-square&logo=Express&logoColor=white" alt="Express">
<img src="https://img.shields.io/badge/JSON-000000.svg?style=flat-square&logo=JSON&logoColor=white" alt="JSON">
<img src="https://img.shields.io/badge/npm-CB3837.svg?style=flat-square&logo=npm&logoColor=white" alt="npm">
<img src="https://img.shields.io/badge/.ENV-ECD53F.svg?style=flat-square&logo=dotenv&logoColor=black" alt=".ENV">
<img src="https://img.shields.io/badge/JavaScript-F7DF1E.svg?style=flat-square&logo=JavaScript&logoColor=black" alt="JavaScript">
<img src="https://img.shields.io/badge/GNU%20Bash-4EAA25.svg?style=flat-square&logo=GNU-Bash&logoColor=white" alt="GNU%20Bash">
<img src="https://img.shields.io/badge/Docker-2496ED.svg?style=flat-square&logo=Docker&logoColor=white" alt="Docker">
<!-- readme-ai:badges:end -->

**English summary:** Belegbaum is a self-hosted invoicing application for small businesses in Germany. It covers
quotes, invoices, payments, expenses, dunning, a customer portal, a REST API and multiple companies (tenants) per
instance, and it sends and receives e-invoices (XRechnung, ZUGFeRD/Factur-X). Every document change is archived in a
write-once archive with a hash chain in PostgreSQL. Belegbaum is **not** a full bookkeeping system and gives no legal or
tax guarantees. The documentation is written in German. License: MIT.

---

Belegbaum ist ein selbst gehostetes **Rechnungsprogramm** für kleine Unternehmen in Deutschland: Node.js und Express
im Backend, PostgreSQL als Datenbank, eine Weboberfläche ohne Build-Schritt.

## Was Belegbaum kann

- **Angebote und Rechnungen**: Positionen, Rabatte, Steuermodi, Gutschriften, Pro-forma, Anzahlungs- und
  Schlussrechnungen, wiederkehrende Belege, Online-Annahme von Angeboten mit Unterschrift, PDF-Ausgabe.
- **Zahlungen**: manuell, als Teilzahlung, über Bankumsätze (CSV-Import mit Zuordnung) und online über Stripe oder
  PayPal (**experimentell**, siehe [Projektstand](#projektstand)).
- **Ausgaben** einschließlich wiederkehrender Ausgaben und Lieferanten.
- **Mahnwesen** mit Stufen, Gebühren und berechneten Verzugszinsen.
- **Projekte, Aufgaben und Zeiterfassung**, abrechenbar auf Rechnungen.
- **E-Rechnung**:
  - ausgehend XRechnung 3.0 (UBL) und auf Wunsch ZUGFeRD/Factur-X als PDF/A-3b im Profil EN 16931,
  - eingehend per Upload oder aus einem IMAP-Postfach; die Originaldatei wird unverändert archiviert.
- **Kleinunternehmer (§ 19 UStG)**: ein Schalter je Firma für Belege ohne Umsatzsteuer, mit Hinweis auf PDF und in der
  E-Rechnung (Vorschau, nicht steuerlich geprüft).
- **GoBD-Werkzeuge**: Hash-Kette über alle protokollierten Vorgänge, WORM-Belegarchiv mit PDF je Version,
  Periodensperre, Integritätsprüfung, Audit-Export und eine Vorlage für die Verfahrensdokumentation.
- **Exporte**: DATEV-Buchungsstapel, CSV, Auswertungen mit einem Report-Builder.
- **Kundenportal** mit eigenem Login (optional 2FA), öffentliche Beleglinks.
- **Mehrere Firmen je Instanz** mit Team, Rollen und Rechten je Modul.
- **REST-API** mit OpenAPI-Spezifikation (`/api/openapi.json`, Ansicht unter `/docs`), API-Tokens mit
  eingeschränkten Rechten und Webhooks.
- **Betrieb**: Backups mit Wiederherstellung aus der Oberfläche, Fehlerprotokoll, Prometheus-Metriken.
- Oberfläche, Belege und Portal auf **Deutsch und Englisch**; zwei Optiken je Benutzer: **Leitsystem** (Standard,
  jeder Bereich mit eigener Farbe) und **Klassisch**.

## Was Belegbaum nicht ist

- **Keine Finanzbuchhaltung.** Es gibt keine doppelte Buchführung, keinen Kontenrahmen, keine EÜR, keine
  Umsatzsteuer-Voranmeldung und keinen Jahresabschluss. Diese Arbeit erledigt ein Buchhaltungsprogramm oder die
  Steuerberatung, zum Beispiel mit dem DATEV-Export.
- **Kein PEPPOL**: E-Rechnungen laufen per Datei, Mail oder Postfach.
- **Kein zertifiziertes oder geprüftes Verfahren**, siehe [Rechtlicher Hinweis](#rechtlicher-hinweis).

## Auf einem eigenen Server

Für den Betrieb im Internet mit eigener Adresse und HTTPS gibt es einen Befehl, der alles einrichtet: Programm, HTTPS-
Eingang (Caddy) und eine leere Instanz. Das erste Konto legst du danach im Browser mit dem angezeigten Einrichtungscode an.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

Mehrere getrennte Instanzen auf einem Server, Sicherung, Update und Fehlersuche: [`docs/selbst-hosten.md`](docs/selbst-hosten.md).

## Schnellstart mit Docker

Voraussetzung: Docker mit Compose.

```bash
git clone https://github.com/datlippi/belegbaum.git
cd belegbaum

# Eigene Werte setzen. Ohne starkes Secret startet der Container nicht.
cat > .env <<EOF
BELEGBAUM_SECRET=$(openssl rand -hex 32)
PGPASSWORD=$(openssl rand -hex 24)
PGPASSWORD_APP=$(openssl rand -hex 24)
BELEGBAUM_SANDBOX_ONLY=1
EOF

docker compose up -d --build
```

Belegbaum ist danach unter <http://127.0.0.1:3000> erreichbar. Das erste registrierte Konto wird Instanz-Admin.

- Die Datenbank (`postgres:16-alpine`) hat keinen Port nach außen, die Anwendung lauscht nur auf `127.0.0.1`. Ist
  Port 3000 belegt, `BELEGBAUM_HOST_PORT=3001` in die `.env` schreiben.
- Anhänge und Backups liegen im Volume `<projekt>_belegbaum-data`, die Datenbank in `<projekt>_belegbaum-pgdata`.
  `<projekt>` ist der Compose-Projektname, standardmäßig der Ordnername (hier `belegbaum`).
- Die Anwendung verbindet sich mit einer eigenen Datenbank-Rolle `belegbaum_app` ohne Superuser-Rechte. Sie entsteht
  beim ersten Start (`PGPASSWORD_APP`); `PGPASSWORD` bleibt beim Verwalter der Datenbank. Eine Installation von vor
  2026-12 stellt um wie in [`docs/betrieb.md`](docs/betrieb.md#datenbank) beschrieben.
- Für den Betrieb im Internet gehört ein Reverse-Proxy mit TLS davor. Checkliste: [`docs/betrieb.md`](docs/betrieb.md).

## Schnellstart ohne Docker

Voraussetzungen: Node.js 22 oder neuer, PostgreSQL 14 oder neuer.

```bash
npm install
cp .env.example .env          # PGPASSWORD und BELEGBAUM_SECRET eintragen
# Rolle (fragt nach dem Passwort aus PGPASSWORD) und Datenbank anlegen, als PostgreSQL-Admin, z. B. sudo -u postgres:
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # optional: Demo-Daten (--force setzt eine reine Demo-Datenbank zurück)
npm start                     # http://localhost:3000
```

Beim Start legt Belegbaum das Schema an. Ausstehende Migrationen einer bestehenden Datenbank spielt der Start über die
Update-Prozedur ein (Prüfung, Sicherung, Nachweis der Kette, siehe unten). Mit Demo-Daten lautet die Anmeldung
`demo@example.org` / `demo1234`; dieses Konto ist nur zum lokalen Ausprobieren gedacht,
und `npm run seed` verweigert mit `NODE_ENV=production`.

`BELEGBAUM_SECRET` ist in `.env.example` leer; einen eigenen Wert setzen (`openssl rand -hex 32`). Mit
`NODE_ENV=production` startet der Server erst mit einem Zufallswert von mindestens 32 Zeichen.

## Konfiguration

Alle Einstellungen kommen aus Umgebungsvariablen. [`.env.example`](.env.example) ist die kommentierte Vorlage, die
vollständige Liste mit Standardwerten steht in [`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). Wichtig für den
Betrieb:

| Variable | Zweck |
|---|---|
| `BELEGBAUM_SECRET` | Signiert Sitzungen und verschlüsselt gespeicherte Zugangsdaten. Langer Zufallswert, danach nicht mehr ändern |
| `NODE_ENV=production` | Erzwingt das Secret, sichere Cookies und HSTS (im Docker-Image gesetzt) |
| `BELEGBAUM_PUBLIC_URL` | Öffentliche HTTPS-Adresse für Links in Mails und für Zahlungsanbieter |
| `BELEGBAUM_TRUST_PROXY=1` | Nur hinter einem Reverse-Proxy setzen |
| `BELEGBAUM_REGISTRATION=closed` | Selbstregistrierung schließen, sobald alle Konten angelegt sind |
| `BELEGBAUM_ADMIN_EMAILS` | Wer Backups und Überwachung verwalten darf. Die eigene Adresse mit eintragen, sonst verliert das erste Konto die Admin-Rechte |
| `BELEGBAUM_SMTP_HOST` sowie `_PORT`, `_USER`, `_PASS`, `_FROM` | Mailserver der Instanz für Systemmails: Bestätigung der E-Mail-Adresse, Team-Einladungen, die der Mailversand der Firma nicht zustellen konnte, Passwort vergessen. Funktioniert auch mit `BELEGBAUM_OFFLINE=1`; ohne ihn ist „Passwort vergessen“ aus |
| `BELEGBAUM_SANDBOX_ONLY=1` | Lässt bei Stripe und PayPal nur Test-Zugänge zu |
| `BELEGBAUM_BIND`, `BELEGBAUM_HOST_PORT` | Nur Docker Compose: Adresse und Port auf dem Host (Standard `127.0.0.1:3000`) |

## Tests

```bash
npm run check                 # TypeScript-Prüfung (checkJs), ESLint und Sprachprüfung
npm test                      # Unit-Tests
npm run test:integration      # mit lokaler PostgreSQL: Datenbank- und HTTP-Tests
npm run smoke                 # API-Smoke gegen einen laufenden Server mit Demo-Daten
npm run test:ui               # Oberflächen-Smoke in jsdom
npm run validate:einvoice     # E-Rechnungen gegen XSD, Schematron, PDF/A-3 (Java 11+)
```

Mehr dazu in [`AGENTS.md`](AGENTS.md) und [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Datensicherung und Updates

- **Backups** entstehen unter *Einstellungen → Datensicherung* oder automatisch (`BELEGBAUM_BACKUP_INTERVAL_H`, in
  Compose alle 24 Stunden). Ein Backup ist ein `tar.gz` aus `pg_dump`, Anhängen und Manifest. Es enthält alle Firmen der
  Instanz und gehört zusätzlich verschlüsselt an einen anderen Ort.
- **Wiederherstellen** ersetzt immer die ganze Instanz und legt vorher ein Sicherheits-Backup an.
- **Update**: ein Befehl. Auf dem eigenen Server `git pull && deploy/belegbaum-host update`; mit Docker Compose
  `git pull && BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose up -d --build` (die Prozedur läuft beim Start, Ausgabe mit `docker compose logs belegbaum`; die Build-Kennung hält den Programmstand im Update-Protokoll fest);
  sonst Server anhalten, `git pull && npm ci --omit=dev && npm run db:update`, dann starten. Die Prozedur prüft Kette und Belegarchiv jeder
  Firma, sichert, migriert, weist nach, dass alle Kettenglieder von vorher unverändert sind, und vermerkt das Update in
  der Kette. Sie belegt, dass Benutzer, Firmen und Belege erhalten sind („Bestand erhalten: 3 Benutzer, 1 Firma, …“).
  Scheitert die Vorprüfung, bleibt die Datenbank unverändert.
- **Instandhaltung**: `npm run db:check` bzw. `deploy/belegbaum-host check` prüft Datenbank, Schreibschutz und
  Nachweiskette, ohne etwas zu ändern; `seal` hält den letzten Ketten-Hash jeder Firma zum externen Aufbewahren fest.

Einzelheiten: [`docs/betrieb.md`](docs/betrieb.md).

## Projektstand

- **Version 0.9 (Beta):** Der Funktionsumfang ist groß, der Praxisbeweis fehlt noch. Rückmeldungen aus echtem
  Einsatz sind willkommen.
- Belegbaum wird von einer Person mit Unterstützung durch KI-Werkzeuge entwickelt.
- Unit-, Datenbank-, HTTP- und Oberflächentests laufen in der CI; E-Rechnungen werden dort gegen die offiziellen
  Regeln validiert.
- Belegbaum ist **nicht im produktiven Dauereinsatz erprobt**.
- Die Anbindung an **Stripe und PayPal ist experimentell**: Sie ist mit nachgebildeten Anbieterantworten getestet, aber
  nicht mit echten Konten abgenommen. Vor Tests [`docs/zahlungen.md`](docs/zahlungen.md) lesen und
  `BELEGBAUM_SANDBOX_ONLY=1` gesetzt lassen.
- Die steuerliche Darstellung von Anzahlungsrechnungen ist nicht von einer Steuerberatung abgenommen.

Offene Punkte: [`ROADMAP.md`](ROADMAP.md). Eine Begleit-App für Mobilgeräte ist in Arbeit; sie ist nicht Teil dieses
Repositorys.

## Rechtlicher Hinweis

Belegbaum ist Software, keine Steuer- oder Rechtsberatung.

- Es gibt **kein Testat, keine Zertifizierung und keine Prüfung** durch Steuerberatung, Wirtschaftsprüfung oder
  Finanzverwaltung. Niemand sichert zu, dass Belege, E-Rechnungen, DATEV-Exporte oder das Archiv den GoBD, dem UStG oder
  anderen Vorschriften genügen.
- Die Pflichten nach GoBD, AO, HGB und UStG trägt, wer Belegbaum betreibt und nutzt. Dazu gehören eine **eigene
  Verfahrensdokumentation**, ein internes Kontrollsystem, die Aufbewahrung und der Datenzugriff bei Prüfungen.
  [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) ist nur eine Vorlage zum Ausfüllen.
- Hash-Kette und WORM-Trigger erschweren Manipulation, schließen sie aber nicht aus: Wer Administratorrechte an der
  Datenbank hat, kann sie umgehen.
- Vor dem produktiven Einsatz mit der eigenen Steuerberatung klären, ob das Verfahren für den Betrieb geeignet ist.
- Die Software wird ohne Gewährleistung bereitgestellt (siehe Lizenz).

## Dokumentation

| Datei | Inhalt |
|---|---|
| [`docs/tutorial.md`](docs/tutorial.md) | Anleitung in elf Kapiteln mit Bildern, derselbe Weg wie das Tutorial in der App |
| [`docs/architektur.md`](docs/architektur.md) | Aufbau, Anfrageweg, Mechaniken, Datenbank, Fehlersuche |
| [`docs/api.md`](docs/api.md) | REST-API: Anmeldung, Tokens, Rechte, Routen, Konventionen |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md) | Eigener Server mit `deploy/belegbaum-host`: Einrichtung, Instanzen, Sicherung, Update |
| [`docs/betrieb.md`](docs/betrieb.md) | Produktivbetrieb: Checkliste, Proxy, Datenbankrolle, Secret, Backup, Updates, Grenzen |
| [`docs/zahlungen.md`](docs/zahlungen.md) | Stripe und PayPal im Testmodus (experimentell) |
| [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) | Vorlage der Verfahrensdokumentation |
| [`docs/adr/`](docs/adr/README.md) | Architekturentscheidungen |
| [`ROADMAP.md`](ROADMAP.md) | Offene Punkte |
| [`CHANGELOG.md`](CHANGELOG.md) | Wichtige Änderungen (englisch) |
| [`AGENTS.md`](AGENTS.md) | Regeln für Mitwirkende und KI-Agenten |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Beiträge: Ablauf, Tests, Stil |
| [`SECURITY.md`](SECURITY.md) | Sicherheitslücken melden |

## Stand

Stand: 2026-12-09 · Status: **aktiv** (Version 0.9, Beta)

Start: `docker compose up -d --build` (vorher `.env` wie im [Schnellstart](#schnellstart-mit-docker))

Prüflauf: 2026-12-09 – `npm run check && npm test`

Änderungen: [`CHANGELOG.md`](CHANGELOG.md) (englisch).

Offen: [`ROADMAP.md`](ROADMAP.md) und der Issue-Tracker (Liste der Maintainer: `offen liste --projekt belegbaum`)

## Lizenz

[MIT](LICENSE), © The Belegbaum Authors. Hinweise zu mitgelieferten Fremdkomponenten:
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Verzeichnisbaum

<!-- readme-ai:struktur:start -->
<details><summary>Verzeichnisbaum</summary>

```sh
└── belegbaum/
    ├── .github
    │   ├── ISSUE_TEMPLATE
    │   ├── PULL_REQUEST_TEMPLATE.md
    │   ├── dependabot.yml
    │   └── workflows
    ├── AGENTS.md
    ├── CHANGELOG.md
    ├── CONTRIBUTING.md
    ├── DESIGN.md
    ├── Dockerfile
    ├── LICENSE
    ├── PRODUCT.md
    ├── README.de.md
    ├── README.es.md
    ├── README.md
    ├── README.pt-BR.md
    ├── ROADMAP.md
    ├── SECURITY.md
    ├── THIRD_PARTY_NOTICES.md
    ├── deploy
    │   ├── belegbaum-host
    │   ├── instance.compose.yml
    │   ├── instance.mail.compose.yml
    │   └── proxy.compose.yml
    ├── docker-compose.yml
    ├── docs
    │   ├── GoBD-Verfahrensdokumentation.md
    │   ├── adr
    │   ├── api.md
    │   ├── architektur.md
    │   ├── berichte
    │   ├── betrieb.md
    │   ├── media
    │   ├── onboarding-konzept.md
    │   ├── selbst-hosten.md
    │   ├── tutorial.md
    │   └── zahlungen.md
    ├── eslint.config.js
    ├── floorplan
    │   ├── .gitignore
    │   ├── architecture.json
    │   ├── descriptions
    │   ├── graph.json
    │   ├── index.html
    │   ├── page-safety.mjs
    │   ├── query.mjs
    │   ├── recent-work.json
    │   └── serve.mjs
    ├── package-lock.json
    ├── package.json
    ├── public
    │   ├── css
    │   ├── docs.html
    │   ├── fonts
    │   ├── img
    │   ├── index.html
    │   ├── js
    │   └── vendor
    ├── scripts
    │   ├── clean-map.mjs
    │   ├── create-account.js
    │   ├── db-app-role.sql
    │   ├── docker-db-init.sh
    │   ├── docker-start.sh
    │   ├── einvoice-samples.js
    │   ├── i18n-check.mjs
    │   ├── karte-saeubern.mjs
    │   ├── konto-anlegen.js
    │   ├── language-check
    │   ├── loadtest.mjs
    │   ├── maintenance.js
    │   ├── perf-seed.js
    │   ├── readme-bereiche
    │   ├── readme_bereiche.py
    │   ├── readme_sprachen.py
    │   ├── reset-2fa.js
    │   ├── restart.sh
    │   ├── security-review
    │   ├── smoke.sh
    │   ├── sql-profile.js
    │   ├── test-db.sh
    │   ├── ui-smoke.mjs
    │   ├── validate-einvoice.sh
    │   └── wartung.js
    ├── src
    │   ├── accountVerify.js
    │   ├── appSessions.js
    │   ├── archive.js
    │   ├── auth.js
    │   ├── backup.js
    │   ├── commonPasswords.js
    │   ├── concurrency.js
    │   ├── csv.js
    │   ├── datev.js
    │   ├── db.js
    │   ├── documents.js
    │   ├── dunning.js
    │   ├── einvoiceImport.js
    │   ├── einvoiceInbox.js
    │   ├── envAliases.js
    │   ├── errorHandler.js
    │   ├── errorMessages.js
    │   ├── expenseEinvoice.js
    │   ├── exports.js
    │   ├── feedback.js
    │   ├── fonts
    │   ├── gatewayConfig.js
    │   ├── http.js
    │   ├── i18n.js
    │   ├── importer.js
    │   ├── integrations
    │   ├── locales
    │   ├── mailer.js
    │   ├── maintenance.js
    │   ├── migrations
    │   ├── migrations.js
    │   ├── monitoring.js
    │   ├── netGuard.js
    │   ├── offline.js
    │   ├── onlinePayments.js
    │   ├── openapi.js
    │   ├── ownership.js
    │   ├── pagination.js
    │   ├── passwordReset.js
    │   ├── payments.js
    │   ├── pdf.js
    │   ├── pdfService.js
    │   ├── permissions.js
    │   ├── portalAuth.js
    │   ├── portalLogin.js
    │   ├── pricing.js
    │   ├── push.js
    │   ├── recurring.js
    │   ├── recurringExpenses.js
    │   ├── recurringQuotes.js
    │   ├── redact.js
    │   ├── reportBuilder.js
    │   ├── routes
    │   ├── scheduler.js
    │   ├── secretBox.js
    │   ├── security.js
    │   ├── securityChecks.js
    │   ├── securityHeaders.js
    │   ├── seed.js
    │   ├── sentry.js
    │   ├── server.js
    │   ├── serviceDate.js
    │   ├── sessionCookies.js
    │   ├── sessions.js
    │   ├── signature.js
    │   ├── statements.js
    │   ├── sync.js
    │   ├── taxMode.js
    │   ├── taxReport.js
    │   ├── teamInvites.js
    │   ├── throttleStore.js
    │   ├── totp.js
    │   ├── updateProcedure.js
    │   ├── utils.js
    │   ├── webhooks.js
    │   ├── xml.js
    │   └── zugferd.js
    ├── test
    │   ├── adminI18n.test.js
    │   ├── archive.test.js
    │   ├── auditFixes.test.js
    │   ├── auth.test.js
    │   ├── backup.test.js
    │   ├── csv.test.js
    │   ├── datev.test.js
    │   ├── dockerScripts.test.js
    │   ├── dunning.test.js
    │   ├── einvoiceImport.test.js
    │   ├── einvoiceInbox.test.js
    │   ├── errorHandler.test.js
    │   ├── errorMessages.test.js
    │   ├── exports.test.js
    │   ├── feedback.test.js
    │   ├── fixtures
    │   ├── floorplanPrivacy.test.js
    │   ├── helpers
    │   ├── hostScript.test.js
    │   ├── http.test.js
    │   ├── i18n.test.js
    │   ├── integration
    │   ├── integrations.test.js
    │   ├── invoiceCheck.test.js
    │   ├── languageCheck.test.js
    │   ├── linkBase.test.js
    │   ├── mailer.test.js
    │   ├── maintenance.test.js
    │   ├── migrations.test.js
    │   ├── monitoring.test.js
    │   ├── netGuard.test.js
    │   ├── offline.test.js
    │   ├── oldNames.test.js
    │   ├── onboardTooltip.test.js
    │   ├── onlinePayments.test.js
    │   ├── openapi.test.js
    │   ├── pagination.test.js
    │   ├── pdf.test.js
    │   ├── pdfService.test.js
    │   ├── permissions.test.js
    │   ├── portalAuth.test.js
    │   ├── pricing.test.js
    │   ├── push.test.js
    │   ├── rateLimitCoverage.test.js
    │   ├── recurring.test.js
    │   ├── recurringUi.test.js
    │   ├── reportBuilder.test.js
    │   ├── scheduler.test.js
    │   ├── securityReview.test.js
    │   ├── seed.test.js
    │   ├── sentry.test.js
    │   ├── server-start.test.js
    │   ├── serviceDate.test.js
    │   ├── sessionCookies.test.js
    │   ├── signature.test.js
    │   ├── statements.test.js
    │   ├── stripe.test.js
    │   ├── sync.test.js
    │   ├── systemMail.test.js
    │   ├── taxMode.test.js
    │   ├── taxReport.test.js
    │   ├── totp.test.js
    │   ├── tutorialProgress.test.js
    │   ├── ui.test.js
    │   ├── updateProcedure.test.js
    │   ├── utils.test.js
    │   ├── xml.test.js
    │   └── zugferd.test.js
    ├── tsconfig.json
    └── verify
        ├── history.tsv
        ├── ledger.tsv
        ├── mutation
        └── red
```

</details>
<!-- readme-ai:struktur:end -->
