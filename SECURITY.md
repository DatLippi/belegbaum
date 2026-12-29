# Security policy

Belegbaum processes invoice, customer and payment data. Security reports therefore take priority over new features.

## Supported versions

There are no release lines yet. Security fixes appear on `main`; self-hosted installations should update to the current
state promptly.

## Reporting a vulnerability

Please do not open public issues for security vulnerabilities. Report them confidentially through GitHub instead: open
the **Security** tab of the repository and choose **Report a vulnerability** (private vulnerability reporting).

It helps to include:

- the affected endpoint or file, and the commit,
- steps to reproduce, if possible with the demo data from `npm run seed`,
- the impact, such as access to another company, a way around the period lock or manipulation of the hash chain.

We usually confirm a report within a few working days. We agree on the time of publication with the person who reported
it.

## Areas of particular interest

- **Tenant separation:** access to data of another company (`req.company.id`, `assertOwned()`).
- **GoBD immutability:** `audit_chain` and `archive_documents` (WORM triggers, hash chain).
- **Authentication:** session cookies, API tokens (`blb_…`), app sessions (`blr_…`), 2FA, passkeys, sign-in to the customer portal.
- **Stored credentials:** keys of the payment providers, SMTP and IMAP passwords, TOTP secrets (AES-256-GCM,
  `src/secretBox.js`).
- **Instance-wide functions:** backup, restore and monitoring behind `requireInstanceAdmin`.
- **Outgoing connections:** webhooks, SMTP and IMAP only through the SSRF protection (`src/netGuard.js`).
- **Frontend and HTTP:** CSP without inline scripts, CSRF check (`src/securityHeaders.js`), `html` tag
  (`public/js/ui.js`).
- **E-invoice import:** uploaded XML and PDF files (`src/xml.js` without DOCTYPE and entities, `src/einvoiceImport.js`
  with limits for size and unpacking).

## Operation

- `BELEGBAUM_SECRET` must be set and strong in production; otherwise the server refuses to start.
- Do not change `BELEGBAUM_SECRET`: the key for stored credentials is derived from it. What to do after an unavoidable
  change is described in [`docs/betrieb.md`](docs/betrieb.md#belegbaum_secret) (German).
- Never commit `.env`.
- Dependabot keeps the dependencies up to date (`.github/dependabot.yml`); the CI fails on known vulnerabilities of high
  severity.

Guide to secure operation (German): [`docs/betrieb.md`](docs/betrieb.md).

## Automatic checks

CodeQL checks pull requests and `main`. In addition, two free AI models review the change of every pull request and
comment on it; for that, the public change goes to OpenRouter. Hints about code outside the change are not published
there, only counted. Neither replaces a report.
