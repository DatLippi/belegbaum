# Belegbaum

<!-- languages:start -->
**English** · [Deutsch](README.de.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)
<!-- languages:end -->

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: write an invoice, send it as an e-invoice, match the bank payment, and every change lands in a hash chain" width="800"></a>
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

Belegbaum is a self-hosted invoicing application for small businesses in Germany. It covers quotes, invoices, payments,
expenses, dunning, a customer portal, a REST API and multiple companies (tenants) per instance, and it sends and receives
e-invoices (XRechnung, ZUGFeRD/Factur-X). Every document change is archived in a write-once archive with a hash chain in
PostgreSQL. Belegbaum is **not** a full bookkeeping system and gives no legal or tax guarantees. The documentation in
`docs/` is written in German. License: MIT.

---

Belegbaum is a self-hosted **invoicing program** for small businesses in Germany: Node.js and Express on the backend,
PostgreSQL as the database, and a web interface without a build step.

## What Belegbaum can do

- **Quotes and invoices**: line items, discounts, tax modes, credit notes, pro forma invoices, down-payment and final
  invoices, recurring documents, online acceptance of quotes with a signature, PDF output.
- **Payments**: manual, partial payments, bank transactions (CSV import with matching), and online via Stripe or PayPal
  (**experimental**, see [Project status](#project-status)).
- **Expenses**, including recurring expenses and suppliers.
- **Dunning** with levels, fees and calculated late-payment interest.
- **Projects, tasks and time tracking**, billable on invoices.
- **E-invoices**:
  - outgoing XRechnung 3.0 (UBL) and, on request, ZUGFeRD/Factur-X as PDF/A-3b in the EN 16931 profile,
  - incoming via upload or from an IMAP mailbox; the original file is archived unchanged.
- **Small businesses (§ 19 UStG)**: a switch per company for documents without VAT, with the exemption note on the PDF and in
  the e-invoice (preview, not reviewed by a tax adviser).
- **GoBD tools**: hash chain over all logged transactions, WORM document archive with a PDF per version, period lock,
  integrity check, audit export and a template for the procedural documentation.
- **Exports**: DATEV booking batch, CSV, evaluations with a report builder.
- **Customer portal** with its own login (optional 2FA), public document links.
- **Multiple companies per instance** with team members, roles and rights per module.
- **REST API** with an OpenAPI specification (`/api/openapi.json`, viewable at `/docs`), API tokens with restricted
  rights, and webhooks.
- **Operation**: backups with restore from the interface, error log, Prometheus metrics.
- Interface, documents and portal in **German and English**; two looks per user: **Leitsystem** (the default, each area
  with its own colour) and **Klassisch** (classic).

## What Belegbaum is not

- **Not financial accounting.** There is no double-entry bookkeeping, no chart of accounts, no EÜR (cash-basis profit
  statement), no VAT advance return and no annual financial statement. An accounting program or the tax advisor does
  that work, for example with the DATEV export.
- **No PEPPOL**: e-invoices travel by file, email or mailbox.
- **No certified or audited procedure**, see [Legal notice](#legal-notice).

## On your own server

For operation on the internet with your own address and HTTPS, one command sets up everything: the program, an HTTPS
entry point (Caddy) and an empty instance. You then create the first account in the browser with the setup code shown.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

Several separate instances on one server, backup, update and troubleshooting: [`docs/selbst-hosten.md`](docs/selbst-hosten.md).

## Quick start with Docker

Requirement: Docker with Compose.

```bash
git clone https://github.com/datlippi/belegbaum.git
cd belegbaum

# Set your own values. Without a strong secret the container does not start.
cat > .env <<EOF
BELEGBAUM_SECRET=$(openssl rand -hex 32)
PGPASSWORD=$(openssl rand -hex 24)
PGPASSWORD_APP=$(openssl rand -hex 24)
BELEGBAUM_SANDBOX_ONLY=1
EOF

docker compose up -d --build
```

Belegbaum is then reachable at <http://127.0.0.1:3000>. The first registered account becomes the instance admin.

- The database (`postgres:16-alpine`) has no port to the outside; the application listens only on `127.0.0.1`. If port
  3000 is taken, write `BELEGBAUM_HOST_PORT=3001` into the `.env`.
- Attachments and backups live in the volume `<project>_belegbaum-data`, the database in `<project>_belegbaum-pgdata`.
  `<project>` is the Compose project name, by default the folder name (here `belegbaum`).
- The application connects to the database with its own role `belegbaum_app`, which has no superuser rights. It is
  created on the first start (`PGPASSWORD_APP`); `PGPASSWORD` stays with the database administrator. An existing
  installation from before 2026-12 switches over as described in [`docs/betrieb.md`](docs/betrieb.md#datenbank).
- For operation on the internet, a reverse proxy with TLS belongs in front. Checklist: [`docs/betrieb.md`](docs/betrieb.md).

## Quick start without Docker

Requirements: Node.js 22 or newer, PostgreSQL 14 or newer.

```bash
npm install
cp .env.example .env          # fill in PGPASSWORD and BELEGBAUM_SECRET
# as PostgreSQL admin (e.g. sudo -u postgres): create the role (asks for the PGPASSWORD value) and the database
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # optional: demo data (--force resets a demo-only database)
npm start                     # http://localhost:3000
```

On start, Belegbaum creates the schema. Pending migrations of an existing database are applied at start through the
update procedure (check, backup, proof of the chain, see below). With demo data the login is `demo@example.org` /
`demo1234`; this account is only meant for trying things out locally, and `npm run seed` refuses to run with
`NODE_ENV=production`.

`BELEGBAUM_SECRET` is empty in `.env.example`; set your own value (`openssl rand -hex 32`). With
`NODE_ENV=production`, the server only starts with a random value of at least 32 characters.

## Configuration

All settings come from environment variables. [`.env.example`](.env.example) is the commented template; the complete
list with default values is in [`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). Important for operation:

| Variable | Purpose |
|---|---|
| `BELEGBAUM_SECRET` | Signs sessions and encrypts stored access data. Long random value, do not change it afterwards |
| `NODE_ENV=production` | Enforces the secret, secure cookies and HSTS (set in the Docker image) |
| `BELEGBAUM_PUBLIC_URL` | Public HTTPS address for links in emails and for payment providers |
| `BELEGBAUM_TRUST_PROXY=1` | Set only behind a reverse proxy |
| `BELEGBAUM_REGISTRATION=closed` | Close self-registration once all accounts are created |
| `BELEGBAUM_ADMIN_EMAILS` | Who may manage backups and monitoring. Include your own address, otherwise the first account loses its admin rights |
| `BELEGBAUM_SMTP_HOST` and `_PORT`, `_USER`, `_PASS`, `_FROM` | Mail server of the instance for system mails: email confirmation, team invitations the company mail could not deliver, forgot password. Also works with `BELEGBAUM_OFFLINE=1`; without it, forgot password is off |
| `BELEGBAUM_SANDBOX_ONLY=1` | Allows only test access for Stripe and PayPal |
| `BELEGBAUM_BIND`, `BELEGBAUM_HOST_PORT` | Docker Compose only: address and port on the host (default `127.0.0.1:3000`) |

## Tests

```bash
npm run check                 # TypeScript check (checkJs), ESLint and language check
npm test                      # unit tests
npm run test:integration      # with local PostgreSQL: database and HTTP tests
npm run smoke                 # API smoke test against a running server with demo data
npm run test:ui               # interface smoke test in jsdom
npm run validate:einvoice     # e-invoices against XSD, Schematron, PDF/A-3 (Java 11+)
```

More in [`AGENTS.md`](AGENTS.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Backups and updates

- **Backups** are created under *Settings → Backups* or automatically (`BELEGBAUM_BACKUP_INTERVAL_H`, every 24
  hours in Compose). A backup is a `tar.gz` made of `pg_dump`, attachments and a manifest. It contains all companies of
  the instance and should additionally be stored encrypted in another location.
- **Restoring** always replaces the whole instance and creates a safety backup beforehand.
- **Update**: one command. On your own server: `git pull && deploy/belegbaum-host update`. With Docker Compose:
  `git pull && BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose up -d --build` (the procedure runs at start;
  output with `docker compose logs belegbaum`; the build identifier records the program version in the update log).
  Otherwise: stop the server, `git pull && npm ci --omit=dev && npm run db:update`, then start it. The procedure checks
  the chain and the document archive of every company, creates a backup, migrates, proves that all chain links from
  before are unchanged, and records the update in the chain. It shows that users, companies and documents are preserved
  ("Bestand erhalten: 3 Benutzer, 1 Firma, …", the program's own output). If the pre-check fails, the database stays
  unchanged.
- **Maintenance**: `npm run db:check` or `deploy/belegbaum-host check` checks the database, the write protection and
  the proof chain without changing anything; `seal` records the last chain hash of each company for external storage.

Details: [`docs/betrieb.md`](docs/betrieb.md).

## Project status

- **Version 0.9 (Beta):** The range of features is large, but proof from practice is still missing. Feedback from real
  use is welcome.
- Belegbaum is developed by one person with support from AI tools.
- Unit, database, HTTP and UI tests run in CI; e-invoices are validated there against the official rules.
- Belegbaum has **not been proven in continuous production use**.
- The connection to **Stripe and PayPal is experimental**: it is tested with simulated provider responses, but not
  accepted with real accounts. Before testing, read [`docs/zahlungen.md`](docs/zahlungen.md) and keep
  `BELEGBAUM_SANDBOX_ONLY=1` set.
- The tax treatment of down-payment invoices has not been approved by a tax advisor.

Open items: [`ROADMAP.md`](ROADMAP.md). A companion app for mobile devices is in progress; it is not part of this
repository.

## Legal notice

Belegbaum is software, not tax or legal advice.

- There is **no certificate, no certification and no audit** by tax advisors, auditors or the tax authorities. Nobody
  guarantees that documents, e-invoices, DATEV exports or the archive comply with GoBD, the UStG or other regulations.
- The duties under GoBD, AO, HGB and UStG rest with whoever operates and uses Belegbaum. These include an **own
  procedural documentation**, an internal control system, retention and data access during audits.
  [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) is only a template to fill in.
- The hash chain and the WORM triggers make manipulation harder but do not rule it out: whoever has administrator rights
  on the database can bypass them.
- Before productive use, clarify with your own tax advisor whether the procedure suits your operation.
- The software is provided without warranty (see the license).

## Documentation

| File | Content |
|---|---|
| [`docs/tutorial.md`](docs/tutorial.md) | Step-by-step guide in eleven chapters with screenshots, the same path as the tutorial in the app |
| [`docs/architektur.md`](docs/architektur.md) | Structure, request path, mechanisms, database, troubleshooting |
| [`docs/api.md`](docs/api.md) | REST API: sign-in, tokens, rights, routes, conventions |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md) | Own server with `deploy/belegbaum-host`: setup, instances, backup, update |
| [`docs/betrieb.md`](docs/betrieb.md) | Production operation: checklist, proxy, database role, secret, backup, updates, limits |
| [`docs/zahlungen.md`](docs/zahlungen.md) | Stripe and PayPal in test mode (experimental) |
| [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) | Template for the procedural documentation |
| [`docs/adr/`](docs/adr/README.md) | Architecture decisions |
| [`ROADMAP.md`](ROADMAP.md) | Open items |
| [`CHANGELOG.md`](CHANGELOG.md) | Notable changes |
| [`AGENTS.md`](AGENTS.md) | Rules for contributors and AI agents |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contributing: process, tests, style |
| [`SECURITY.md`](SECURITY.md) | Reporting security vulnerabilities |

## Status

Status: 2026-12-09 · active (version 0.9, beta)

Run: `docker compose up -d --build` (first set `.env` as in the [quick start](#quick-start-with-docker))

Checked: 2026-12-09 – `npm run check && npm test`

Changes: [`CHANGELOG.md`](CHANGELOG.md).

Open: [`ROADMAP.md`](ROADMAP.md) and the issue tracker (maintainers' list: `offen liste --projekt belegbaum`)

## License

[MIT](LICENSE), © The Belegbaum Authors. Notes on bundled third-party components:
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Project structure

<!-- readme-ai:struktur:start -->
<details><summary>Project structure</summary>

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
