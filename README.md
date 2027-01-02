# Belegbaum

<!-- languages:start -->
**English** · [Deutsch](README.de.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)
<!-- languages:end -->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo/belegbaum-logo-dark.svg">
    <img src="docs/media/logo/belegbaum-logo-light.svg" alt="Belegbaum" width="360">
  </picture>
  <br>
  <strong>All your paperwork on one tree.</strong>
  <br>
  <a href="https://datlippi.github.io/belegbaum/en/">Project page</a> · <a href="https://datlippi.github.io/belegbaum/anleitungen/">Guides (German)</a> · <a href="#quick-start-with-docker">Quick start</a>
</p>

<p align="center">
  <a href="https://github.com/DatLippi/belegbaum/releases"><img src="https://img.shields.io/github/v/release/DatLippi/belegbaum?style=flat-square&label=version" alt="Latest version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/DatLippi/belegbaum?style=flat-square&label=license" alt="License: MIT"></a>
  <a href="https://github.com/DatLippi/belegbaum/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DatLippi/belegbaum/ci.yml?branch=main&style=flat-square&label=tests" alt="Test status"></a>
</p>

Belegbaum is a self-hosted invoicing program for small businesses in Germany. It writes quotes and invoices, sends and
receives e-invoices (XRechnung, ZUGFeRD/Factur-X), matches payments and sends reminders. Every document change goes into a
write-once archive with a hash chain. It runs on your own computer or server with Docker, without a subscription, under the
MIT license.

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: write an invoice, send it as an e-invoice, match the bank payment, and every change lands in a hash chain" width="800"></a>
</p>

**Beta.** Belegbaum has not been proven in continuous production use. It is **not** a full bookkeeping system and
gives no legal or tax guarantees. The interface is in German and English, the documentation in `docs/` in German.

<p align="center">
  <img src="docs/media/dashboard.png" alt="Dashboard with revenue, open invoices and next steps" width="49%">
  <img src="docs/media/invoice.png" alt="Invoice with line items, VAT and payment status" width="49%">
</p>

## What Belegbaum can do

- **Quotes and invoices**: discounts, tax modes, credit notes, down-payment and final invoices, recurring documents, online
  acceptance of quotes with a signature, order confirmations, delivery notes without prices, PDF with a **GiroCode** (QR code
  that fills in the transfer in the client's banking app).
- **E-invoices**: outgoing XRechnung 3.0 and ZUGFeRD/Factur-X (PDF/A-3b, EN 16931), incoming by upload or from an IMAP
  mailbox. The original file is archived unchanged.
- **Payments**: manual, partial, from bank statements (CAMT.053 or CSV, with matching suggestions that
  name their reason), and online via Stripe or PayPal (**experimental**).
- **Switching from another program**: invoices you have already sent come in as CSV with their original number and what has been paid.
  Open ones can be paid and reminded, and their old revenue does not count twice.
- **Dunning** with levels, fees and late-payment interest.
- **Expenses and suppliers**, also recurring. Take a photo of the receipt with your phone or collect receipts from a mailbox; a list
  shows what is still missing. **Projects, tasks and time tracking**, billable on invoices.
- **GoBD tools**: hash chain, write-once document archive, period lock, integrity check, audit export and a template for the
  procedural documentation.
- **Small businesses (§ 19 UStG)**, **cash discount (Skonto)** with its VAT correction, **figures for the advance VAT return**
  (Umsatzsteuer-Voranmeldung), **cash basis overview (EÜR)** in the lines of the official forms, an **asset register with depreciation**, a **cash book (Kassenbuch)** that takes over cash payments (not a till, no TSE), and **DATEV export** (all a preview, not reviewed by a tax adviser), CSV, report builder.
- **Your data stays yours**: one button puts everything of a company into a ZIP file, with the original documents, all records, checksums
  and an overview page that opens without Belegbaum.
- **Customer portal**, several companies per instance, roles and rights per module, optional 2FA, sign-in with passkeys.
- **REST API** with an OpenAPI specification (`/docs`), API tokens and webhooks.
- **Operation**: backup and restore from the interface, error log, Prometheus metrics, and an email to the operator when a backup fails, a job stops or the disk fills up.

## What Belegbaum is not

- **Not financial accounting.** There is no double-entry bookkeeping, no finished EÜR (cash-basis profit statement) and
  no annual financial statement, and nothing is sent to the tax office. You type the figures for the advance VAT return into ELSTER
  yourself. An accounting program or the tax adviser does the rest.
- **No PEPPOL**: e-invoices travel by file, email or mailbox.
- **No certified or audited procedure**, see [Legal notice](#legal-notice).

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

docker compose up -d
```

Open <http://127.0.0.1:3000> on the same computer. The first registered account becomes the instance admin.

- **From other devices, signing in needs HTTPS**: put a reverse proxy with TLS in front, or use the setup for a server below.
- If port 3000 is taken, write `BELEGBAUM_HOST_PORT=3001` into the `.env`.
- `docker compose up -d --build` builds the image from the folder instead of loading the published one.

## On your own server

One command sets up the program, HTTPS (Caddy) and an empty instance under your own address. You then create the first
account in the browser with the setup code shown.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

The instance makes no outgoing connections. To send invoices by email from Belegbaum, add `--online`.

Requirements, several instances and troubleshooting: [`docs/selbst-hosten.md`](docs/selbst-hosten.md).

Synology, Unraid or Coolify: there are [templates with a guide in German](docs/nas-coolify.md). They are tested with
plain Docker, not on the devices themselves.

## Without Docker

Requirements: Node.js 22.2 or newer, PostgreSQL 14 or newer.

```bash
npm install
cp .env.example .env          # fill in PGPASSWORD and BELEGBAUM_SECRET (openssl rand -hex 32)
# as PostgreSQL admin (e.g. sudo -u postgres): create the role (asks for the PGPASSWORD value) and the database
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # optional: demo data, sign-in demo@example.org / demo1234
npm start                     # http://localhost:3000
```

The demo account is only for trying things out locally.

## Configuration, backup, updates

All settings are environment variables: [`.env.example`](.env.example) is the template, the full list is in
[`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). Do not change `BELEGBAUM_SECRET` later, it encrypts stored access data.
Set `BELEGBAUM_REGISTRATION=closed` once all accounts exist.

Backups run automatically in Compose (every 24 hours) or under *Settings → Backups*. Keep an encrypted copy in another place: on your own server, `deploy/belegbaum-host offsite setup <place>` does that every night and tests the restore every week.

```bash
git pull && docker compose pull belegbaum && docker compose up -d     # Docker Compose
git pull && deploy/belegbaum-host update                              # own server
git pull && npm ci --omit=dev && npm run db:update                    # without Docker: stop the server first, start it afterwards
```

An update checks the chain, creates a backup, migrates and proves that all earlier chain links are unchanged. If the pre-check
fails, the database stays as it was. Details and the way back: [`docs/betrieb.md`](docs/betrieb.md#updates).

## Project status

- Belegbaum is developed by one person with support from AI tools. Feedback from real use is welcome:
  [open an issue](https://github.com/DatLippi/belegbaum/issues).
- Unit, database, HTTP and UI tests run in CI. E-invoices are validated there against the official rules, and the installation
  is tried on an empty system.
- **Stripe and PayPal are experimental**: tested with simulated provider responses, not accepted with real accounts. Read
  [`docs/zahlungen.md`](docs/zahlungen.md) first and keep `BELEGBAUM_SANDBOX_ONLY=1` set.
- The tax treatment of down-payment invoices has not been approved by a tax adviser.

Changes: [`CHANGELOG.md`](CHANGELOG.md). Open items: [`ROADMAP.md`](ROADMAP.md).

## Legal notice

Belegbaum is software, not tax or legal advice.

- There is **no certificate, no certification and no audit** by tax advisers, auditors or the tax authorities. Nobody
  guarantees that documents, e-invoices, DATEV exports or the archive comply with GoBD, the UStG or other regulations.
- The duties under GoBD, AO, HGB and UStG rest with whoever operates and uses Belegbaum. These include an **own procedural
  documentation**, an internal control system, retention and data access during audits.
  [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) is only a template to fill in.
- The hash chain and the write protection make manipulation harder but do not rule it out: whoever has administrator rights on
  the database can bypass them.
- Before productive use, clarify with your own tax adviser whether the procedure suits your operation.
- The software is provided without warranty (see the license).

## Documentation

| File | Content |
|---|---|
| [`docs/tutorial.md`](docs/tutorial.md) | User guide in eleven chapters with screenshots |
| [`docs/anleitungen/`](docs/anleitungen/README.md) | Guides in German: e-invoices without a subscription, opening an XRechnung, small businesses and their turnover limits, unpaid invoices, switching from another invoicing program, a comparison with Lexware Office, sevdesk, Papierkram and FastBill, opening a CAMT.053 bank statement |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md), [`docs/betrieb.md`](docs/betrieb.md) | Setting up a server; operation, settings, backup, updates, limits |
| [`docs/api.md`](docs/api.md) | REST API |
| [`docs/architektur.md`](docs/architektur.md), [`docs/adr/`](docs/adr/README.md) | Structure and architecture decisions |
| [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md) | Contributing: process, tests, rules |
| [`SECURITY.md`](SECURITY.md) | Reporting security vulnerabilities |

## License

[MIT](LICENSE), © The Belegbaum Authors. Bundled third-party components: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
