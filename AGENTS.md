# AGENTS.md

Contributor guide: rules for changing Belegbaum's code, for people and for coding assistants that read `AGENTS.md`.
It applies only to work on this repository; it is not product documentation. Each rule states its reason. Workflow
for contributions: [`CONTRIBUTING.md`](CONTRIBUTING.md).

**Belegbaum** is a self-hosted invoicing program for small businesses in Germany: Node.js 22+ and Express 5 (CommonJS,
`src/`), PostgreSQL via `pg` (`src/db.js`), a single-page app without a build step (`public/js/`), tests with
`node:test` (`test/`). GoBD-relevant: hash chain and WORM document archive in PostgreSQL.

## Documents

| File | Content |
|---|---|
| `AGENTS.md` | binding rules with their reasons (this file) |
| `README.md` | entry point: features, quick start, configuration, legal notice |
| `PRODUCT.md`, `DESIGN.md` | product picture and design rules of the interface (looks "Nachtblau", stored as `leitsystem`, and "Klassisch") |
| `docs/marke.md` | brand: logo files and spacing, colours, typeface, slogan, tone of voice |
| `CONTRIBUTING.md` | workflow for contributions, tests, style |
| `docs/tutorial.md` | user guide in eleven chapters, same steps as the tutorial in the app; last section: how to maintain both |
| `docs/anleitungen/` | guides for questions people search for (e-invoices, small-business turnover limits, unpaid invoices, switching and comparing programs, bank statements), each with its sources and the date they were read |
| `docs/erste-rechnung-drehbuch.md` | script for watching a newcomer from the empty installation to the first e-invoice; `test/integration/http-first-invoice.integration.test.js` clicks the same way |
| `docs/musterbetrieb.md` | invented business with a full year calculated by hand; `test/integration/http-sample-year.integration.test.js` reads its tables. Never copy a figure from Belegbaum into it |
| `docs/nach-dem-update.md` | errors of earlier versions that change figures of the past: how `src/updateReview.js` recognises the documents, and what leaves no trace |
| `docs/architektur.md` | structure, request path, mechanisms, modules, database, typical changes, troubleshooting |
| `docs/api.md` | REST API: sign-in, rights, resources, conventions |
| `docs/selbst-hosten.md` | server operation with `deploy/belegbaum-host` (Caddy, one instance per company, internal networks) |
| `docs/nas-coolify.md` | installation with the templates for Synology, Unraid and Coolify (`deploy/synology`, `deploy/unraid`, `deploy/coolify`) |
| `docs/betrieb.md` | operation: proxy, database role, secret, environment variables, backup, updates, limits |
| `docs/zahlungen.md` | Stripe and PayPal in test mode (experimental) |
| `docs/GoBD-Verfahrensdokumentation.md` | template; filled with company data by `GET /api/audit/verfahrensdokumentation` |
| `docs/projektseite.md` | project page (`website/`): build, pictures, publishing; built from `docs/`, published by `.github/workflows/site.yml` |
| `docs/adr/` | architecture decisions |
| `ROADMAP.md` | open items |

## Rules

### Language and form

1. **English** for everything a developer or operator reads: comments, identifiers, file names, commands, options,
   output, log lines, error messages in the code, tests, commit messages, issues and pull requests. Texts for users come
   from translation files in DE **and** EN: customer-facing ones (PDF, email, public links, customer portal) from
   `src/i18n.js` resp. `public/js/i18n.js`, server messages in German from `src/locales/errors.de.js`; the administration
   is switchable per user (ADR-0008, `users.locale`). `docs/` stays German.
   *Reason:* the maintainers' decision of 2026-12-28; the project is public, and a German/English mix in the code shuts
   out contributors. `npm run check:language` (part of `npm run check`) reports German in comments, names, output and
   tests. What may stay German is in `scripts/language-check/exceptions.mjs`, each entry with its reason: stored values,
   texts for the hash chain, former command names, official terms. Extend the list only for such a reason, not to avoid
   translating.
1a. German texts of the administration address the user with **du**; texts for the customers of a company (PDF, email,
   public links, customer portal) use **Sie**. A message that both can see
   avoids the address. `test/formOfAddress.test.js` checks the administration.
   *Reason:* the maintainers' decision of 2026-12-28; a mix of both reads as a mistake.
2. The backend stays **CommonJS** (`'use strict';`, 2 spaces), the frontend **ES modules without build tools**; no new
   runtime dependencies without a good reason.
   *Reason:* `package.json` and `public/js/package.json` are set up that way; forgoing a bundler is a deliberate
   architecture decision (ADR-0007).
3. Frontend HTML only with the template tag **`html`** from `public/js/ui.js`; values are escaped automatically (**no**
   additional `esc()`), lists as arrays instead of `.join('')`, no `+` with markup.
   *Reason:* central XSS protection; `scripts/ui-smoke.mjs` fails both when escaping is forgotten **and** when it is
   doubled.
3a. Colours, corner radii and shadows only via the variables in `public/css/app.css`, no fixed colour values in views;
   symbols via `icon()` from `public/js/ui.js` (pure icon buttons with a label). After changes, view both looks
   (`leitsystem`, `klassisch`) in the browser.
   *Reason:* each look only sets variables; fixed values and emoji break the second look.

### GoBD — not negotiable

4. `audit_chain`, `archive_documents` and `cash_entries` are **WORM**: never `UPDATE`/`DELETE`/`TRUNCATE`, not even in migrations, seeds
   or clean-up code. *Reason:* PostgreSQL triggers (`belegbaum_worm_*`) block it; bypassing them would be manipulation
   of the GoBD evidence. The only reset: `node src/seed.js --force`, and it refuses unless the database holds
   nothing but the demo and `NODE_ENV` is not `production` (`forceResetRefusal`, test `test/seed.test.js`). With
   `NODE_ENV=production` the seed does not run at all (`productionRefusal`): the demo password is public.
5. Before write access to invoices, quotes, payments or expenses, call `assertPeriodOpen(company, date)`; change the lock
   itself only via `planLockChange()`.
   *Reason:* `companies.lock_date` is the period lock (HTTP 423); since `0018_lock_date_guard` it only moves forward;
   moving it earlier or lifting it is only possible for the owner within 24 h, with `lock_reason`.
5a. Whoever writes payments or expenses calls `cashBook.syncPayment()` resp. `syncExpense()` in the same transaction;
   `insertPayment()` and `createExpense()` already do. *Reason:* cash payments must appear in the cash book, and its entries
   are only corrected by counter-entries (`src/cashBook.js`, ADR-0015).
5b. Whoever changes the amount, tax, currency or category of an expense calls `assets.assertCovered()` in the same transaction,
   `assets.assertExpenseFree()` before deleting one, and `assets.assertAllCovered()` after changing currency or small-business time. *Reason:* the cash basis report takes the cost of an asset out of its
   expense (`src/assets.js`, ADR-0017).
5c. A new query over invoices decides whether legacy invoices count (`NOT_LEGACY` in `src/invoiceAmounts.js`), and money received is always
   summed from `payments`, never from `invoices.amount_paid`. *Reason:* invoices taken over from another program were taxed and
   posted there; `amount_paid` contains what was paid before the take-over (ADR-0018).
5d. Every sum over invoices, payments or expenses is in the company currency and goes through `src/companyCurrency.js` (`converted()`, or
   `EXPENSE_AMOUNT` and `INVOICE_NO_RATE` in SQL; `invMoney()` and `receiptsByMonth()` already do). Documents without a rate or
   converted amount count nowhere and are named in `skipped` (`withoutRate()`). *Reason:* 100 USD taken as 100 EUR give a wrong profit.
5e. Convert a document once, in whole cents: `atRate()` in JavaScript, `invMoney()` and `RECEIPT` in SQL, `convertedGroups()` per tax rate. After
   changes to a report run `npm run test:sequences`; where two reports may differ, the rule belongs into its `compare()`. *Reason:* amounts
   rounded in different places differ by cents, and nobody trusts two pages that disagree.
6. Document change → `archive.archiveDocument()`, deletion → `archiveDeletion()`, received e-invoice → `archiveOriginal()`,
   action → `utils.log()` (log and chain link atomically). After changes to `archive.js` or `utils.log()`,
   `GET /api/audit/verify?deep=1` must return `ok: true`.
   *Reason:* the chain is the evidence — a break only shows up in verification.
7. Schema changes **only** as a new file `src/migrations/00NN_<name>.js` (`{ id, up(exec) }`); do not change the baseline in
   `src/db.js`. No schema prefixes (`public.`) in SQL.
   *Reason:* migrations run exactly once and are recorded in `schema_migrations`; Belegbaum should run in any schema that
   its role's `search_path` specifies (ADR-0009).
7a. Existing databases are migrated only through the update procedure (`src/updateProcedure.js`: `npm run db:update`,
   `belegbaum-host update`, server start). Check changes to it with `test/integration/updateProcedure.integration.test.js`; every
   abort before the migrations leaves database, backups and chain unchanged.
   *Reason:* only this way is every update backed up beforehand and afterwards shown to leave the chain unchanged
   (ADR-0013).

7b. A correction that changes figures of the past needs a check in `src/updateReview.js` with texts in DE and EN, a case in
   `test/fixtures/old-versions/scenarios.js` and a line in `docs/nach-dem-update.md`.
   *Reason:* whoever has already handed figures to the tax office otherwise never learns that they were wrong.

7c. A new table goes into `TABLES` or, with the reason, into `LEFT_OUT` of `src/companyExport.js`; a column with a credential goes into `omit`.
   *Reason:* whoever takes their data along must get all of it, and never a password or key (`http-company-export.integration.test.js`).

### Tenants and data

8. Every foreign ID from body or params (`client_id`, `invoice_id`, item `product_id`, `project_id`, `task_id`,
   `vendor_id`) is checked with `assertOwned(req.company.id, { … })` before writing; linked reads always with
   `AND company_id=?`. *Reason:* a `WHERE` protects only the main record — without the check, a foreign tenant is
   reachable; the HTTP tests found exactly this error.
8a. `test/integration/http-tenant-isolation.integration.test.js` calls every endpoint with the IDs of another company. Describe a new one there: the
   kind of each ID in its address (`IDS`), a valid request if it writes (`CASES`), and every new field that points to another record
   (`REFERENCES`). `EXEMPT` is only for endpoints without a company, with the reason.
   *Reason:* one forgotten check opens the data of all companies, and nobody notices it in daily use.
9. Never deliver company secrets (`src/redact.js`, maintain `SECRET_FIELDS`); store credentials and TOTP secrets only
   encrypted (`sealText()`/`openText()`), and enter new columns in `SEALED_COLUMNS`. Never commit `.env`, `data/` or logs.
   *Reason:* `GET` responses and logs are the typical leak path; `data/` contains the attachments and backups of **all**
   tenants.
10. Output customer objects via `withoutSecrets`/`clientWithoutSecrets()`; store portal tokens only as hashes; redeem
    one-time links only via POST. Invite team members only via `createInvite()`.
    *Reason:* mail scanners open GET links; plain-text tokens would be usable at once after a database leak, and an
    account must not end up in a company without consent.
11. "Today" always via `businessToday()` (`src/utils.js`) resp. `todayIso()` (frontend); no
    `new Date().toISOString().slice(0,10)` and no `CURRENT_DATE` in SQL.
    *Reason:* the database mostly runs in UTC — in Germany, until 1–2 am it would still be yesterday; ESLint enforces it.

### Outbound connections

12. Targets that companies enter themselves (webhooks, SMTP, IMAP) are reached only via `src/netGuard.js` — `checkUrl()`
    on save, a checked lookup resp. `resolvePublic()` on connect; never `fetch()` on user URLs, never read file paths
    from input. Internal targets only via `BELEGBAUM_OUTBOUND_ALLOW`.
    *Reason:* SSRF protection; a pure `lookup()` hook does not apply to IP hosts (it actually happened with the IMAP
    mailbox).
12a. New outbound calls go via `netGuard` or the global `fetch`, so that `BELEGBAUM_OFFLINE=1` (`src/offline.js`) blocks
    them; a separate HTTP client beside them bypasses the block.
    *Reason:* instances from `deploy/belegbaum-host` run offline; the interface should then show a message instead of
    running into a timeout.
12b. Blocked functions stay visible. An endpoint that sends outward (mail, payment, retrieval) calls `offline.assertOnline()`
    at the start; the error carries `offline: true`, and `public/js/api.js` then opens the pop-up
    (`public/js/instance.js`, text from `BELEGBAUM_BLOCKED_TEXT`). Do not hide buttons.
    *Reason:* beta instances should look like the later product (maintainers' decision, 2026-11-30).

### API and HTTP

13. New router: create `src/routes/<name>.js`, mount it in `src/server.js` with `requireModule('<modul>')` (one-line
    format) **and** document it in `src/openapi.js`.
    *Reason:* `test/openapi.test.js` enforces the documentation — otherwise `npm test` fails.
13a. A GET handler never writes to the database; where it has to (status "viewed", tracking pixel), it asks `demoMode.enabled()` first. Every other
    method is refused in the public demo (`src/demoMode.js`); a POST that only reads goes into `READING_POSTS` and into `ALLOWED` of
    `test/integration/http-demo-mode.integration.test.js`, with its reason.
    *Reason:* in the demo, strangers use the API without an account; the test calls every endpoint and compares the database before and after.
14. Check rights only via `req.can()`, never via `req.companyRole` alone; endpoints that act beyond their own module are
    secured with `assertCan(req, modul, aktion)`. API tokens act with the minimum of the creator's and the token's rights
    (`api_tokens.scopes`). Instance functions (backups, monitoring) only behind `requireInstanceAdmin`, never via an API
    token. *Reason:* otherwise a restricted token bypasses its limits or gains instance rights.
15. No inline scripts (CSP): no `onclick="…"`, no `<script>` content; clickable rows via `data-href` (delegated listener in
    `public/js/app.js`), non-navigating items inside them via `data-stop`. Cookies only via
    `setCookie/readCookie/clearCookie` (`src/sessionCookies.js`, `__Host-` in production); download names via
    `contentDisposition()` (`src/http.js`).
    *Reason:* the browser blocks inline scripts; jsdom does not detect CSP violations → check in a real browser.
16. Throw user-facing messages with `err.status`; do not build unexpected errors yourself as 500 + `console.error` (the
    handler records them in `error_events`), and never pass `e.message` through raw; in bulk actions, `itemError()` per
    entry. Messages are English in the code; every new one needs a German entry in `src/locales/errors.de.js`
    (placeholders `{0}` …; `{0t}` if the value is itself a term from `TERMS` or a message). Texts for the log and the hash
    chain stay German and never contain a raw error message (`translateError(text, 'de')`).
    *Reason:* 5xx responses are masked; `test/errorMessages.test.js` enforces the translation.
17. Database access only via the helpers from `src/db.js`: `?` placeholders (no `$1`); `db.all/get/run` with varargs, but
    `t.query(sql, paramsArray)` in `db.tx`; a single array passed to `db.all` is the complete parameter list → for
    `= ANY(?)` wrap it: `db.all(sql, [ids])`.
    *Reason:* here silent wrong results arise instead of error messages.
18. Paginate lists via `parsePagination`/`fetchPage`; response `{ data, total, limit, offset }`, `data` stays an array.
    Exception: `/api/expenses` uses `total` for the **sum** and `count` for the row count.
    *Reason:* backward compatibility; the exception has already caused confusion.
19. Report builder: SQL only from the whitelists (`ENTITIES`, operators, functions, periods), values only as `?`
    parameters, new fields with an EN label. CSV only via `toCsv()`/`csvEscape()`, DATEV text fields via `datevText()`.
    *Reason:* user input must never act in SQL or as a table formula (`=`, `+`, `-`, `@`).
20. Prices and quote acceptance only via `src/pricing.js` (`enforceLockedPrices`) resp. `acceptQuote()` from
    `src/documents.js`. *Reason:* the price lock, down payments and the exactly-once acceptance are secured there.
21. After changes to XRechnung/ZUGFeRD (`src/exports.js`, `src/zugferd.js`, `src/pdf.js`, `src/pdfService.js`), run
    `npm run validate:einvoice` and add new cases to `scripts/einvoice-samples.js`; parse received XML only with
    `src/xml.js`, and never assign suppliers by IBAN.
    *Reason:* the CI validates against XSD, Schematron and veraPDF; DOCTYPE or entities would be an XXE entry point.
22. Administration translations: texts never as literals in views, but `at('<view>.…')` from `public/js/i18n/admin.js`
    plus a dictionary in `public/js/i18n/locales/<view>.js` (DE and EN); then `node scripts/i18n-check.mjs` and
    `BELEGBAUM_UI_LOCALE=en npm run test:ui`. *Reason:* parity of keys and placeholders would otherwise only show up in
    operation.
23. Browser libraries lie unchanged in `public/vendor/` (origin, version and checksum in `public/vendor/README.md`);
    after an update, click through Tutorial → "Belegbaum Tour" (bottom of the page) in the browser. Onboarding changes (welcome screen, tour, tooltips,
    empty states) are checked in a real browser in both looks, not only with `npm run test:ui`.
    *Reason:* jsdom did not notice that the old `driver.min.js` never started the tour, nor the missing spacing
    variables (browser check of 2026-12-09).

## Tests

| Command | Covers | Requirement |
|---|---|---|
| `npm run check` | TypeScript (`checkJs`, `noEmit`), ESLint and the language check (rule 1), warning-free | none; before every commit, the CI enforces it |
| `npm test` | unit tests; integration tests are skipped without a test database | none |
| `npm run test:integration` | creates `belegbaum_test` and 4 copies and runs all tests in parallel, including database and HTTP tests | PostgreSQL and a `psql` with admin rights (`BELEGBAUM_ADMIN_PSQL`, default `sudo -u postgres psql`) |
| `npm run test:sequences` | random sequences of transactions, after each of them all reports have to agree (`BELEGBAUM_SEQUENCES`, default 1000, and `BELEGBAUM_SEED`); `test:integration` runs 25 of them | as above; about 2 seconds per sequence |
| `npm run smoke` | API smoke test with security checks against a running server | `npm run db:migrate`, `npm run seed`, `npm start` |
| `npm run test:ui` | interface routes in jsdom, XSS probe, double escaping | a running server with demo data |
| `npm run test:browsers` | the ten most important journeys in Firefox and WebKit, on desktop and phone width, with the browser set to German and to English (`test/browser/journeys.test.js`) | as `test:integration`, plus once `npx playwright install --with-deps firefox webkit`; about 45 seconds per combination |
| `npm run validate:einvoice` | XRechnung and ZUGFeRD against XSD, Schematron, PDF/A-3 | Java 11+, network (loads the Mustang validator) |

- Test files without `startApp()` close the pool with `test.after(() => db.pool.end())`, otherwise the process hangs.
- Whoever tests in several working copies in parallel gives each one its own `BELEGBAUM_TEST_DB_NAME`.
- The CI (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main`: `npm audit --omit=dev
  --audit-level=high`, `check`, migrations, unit and integration tests, seed, smoke and UI smoke. It validates
  e-invoices when relevant files have changed. `main` accepts changes only through a pull request whose jobs `test` and
  `einvoice` are green on the current state of `main`; a workflow with a path filter must not become a required check,
  because a skipped workflow stays pending forever.
- The CI job `browsers` runs `test:browsers` in four parts (browser × width). Wait for it before merging, even though it is not a required check.
  If it fails, the run keeps a picture of the page. A part runs alone with `BELEGBAUM_BROWSER=webkit BELEGBAUM_BROWSER_DEVICE=phone npm run test:browsers`.
  Whoever changes one of the ten journeys (account, sign-in, client, invoice, PDF, payment, expense with receipt, quote to invoice, tax report,
  portal) adapts the test. WebKit on Linux is the engine of Safari, not Safari on an iPhone: [`docs/betrieb.md`](docs/betrieb.md#kompatibilität).
- `.github/workflows/install.yml` installs on an empty system with the commands from the README ("Quick start with
  Docker", first code block), with `deploy/belegbaum-host` and with the templates for Synology, Unraid and Coolify, and plays the loss of a
  server through to the restore from the second place (`deploy/offsite.sh`). It runs when
  files of the installation change and weekly.
  Wait for it before merging such a change; it is not a required check because of its path filter.
- Two free models that do not come from Anthropic review every pull request for security defects
  (`.github/workflows/security-review.yml`, `scripts/security-review/`, ADR-0014) and write one comment. Read it before
  merging: fix every **high** finding or answer in the pull request why it does not apply. Files
  without an answer are asked about again for up to 25 minutes, so wait until the check `second-model` has finished; what
  is still "Not reviewed" then does not hold anything up. The review never blocks and must not become a required check. The workflow runs with the key on
  `pull_request_target`: it must never check out or execute the change. It takes the rules from the sections "GoBD",
  "Tenants and data", "Outbound connections" and "API and HTTP" of this file, so keep their headings. When code changes
  that a case in `cases.mjs` uses, adapt the case.
- CodeQL (GitHub default setup, no file in the repository) checks pull requests and `main` for known patterns; its results
  are under Security → Code scanning. Never publish findings about code that is already on `main` (`SECURITY.md`).

## Releases

1. In a pull request: raise `version` (`npm version <x.y.z> --no-git-tag-version`), move the entries under "Unreleased" in
   `CHANGELOG.md` to a heading with version and date, adjust the version in `deploy/synology/example.env`. The READMEs name
   no version; the badge shows the latest release.
2. After the merge: `gh release create v<x.y.z> --target main --notes-file <file>`. The tag starts
   `.github/workflows/image.yml`, which tries the image on an empty system and publishes it.
3. Wait for `.github/workflows/published-image.yml`: it loads the published image without signing in and uses it on amd64
   and arm64.

## Known gaps

- Stripe and PayPal are experimental and not accepted with real accounts; the tax treatment of down-payment invoices is
  not approved.
- No PEPPOL; ZUGFeRD only EN 16931; e-invoice receipt only with plausibility checks; mailbox without OAuth2.
- Interface, documents and portal only in German and English.
- Rate limits, maintenance mode and metrics are held in memory; the scheduler runs per process.
- Backup and restore apply to the whole instance. A single company can be taken along as a ZIP file (`src/companyExport.js`), but not read in again.
- `paid_at` and `created_at` are in the database time zone (mostly UTC), and `paid_at` is the moment of recording, not the payment
  date. Never assign amounts to a month with them; money received per month comes from `receiptsByMonth()` (`src/invoiceAmounts.js`).

Complete list: [`docs/betrieb.md`](docs/betrieb.md#grenzen).

## Do not

- Commit `.env`, `data/` or logs; edit `package-lock.json` by hand.
- "Repair" or rewrite the GoBD chain: fix the cause and rebook.
- Change existing API paths or status codes without need; the interface, tests and integrations depend on them.
- Name endpoints, test commands or dependencies that are not in the code.
- Use real customer data, credentials or keys in code, tests, issues or screenshots; for examples use invented data and
  the official example IBANs (`DE02120300000000202051`, `DE89370400440532013000`).

## Environment

- PostgreSQL 14+ (CI: 16) with role and database `belegbaum`.
- Create `.env` from `.env.example` and never commit it.
- Demo sign-in after `npm run seed`: `demo@example.org` / `demo1234`.
- For test servers, set `BELEGBAUM_SCHEDULER=0` so that no background jobs run.

## Commands

```bash
npm run check                 # tsc (checkJs, noEmit) + eslint + language check
npm test                      # unit tests; the integration tests are skipped
node --test test/utils.test.js                    # one test file
node --test --test-name-pattern="calculateTotals" # filter by test name
npm run test:integration      # test database + 4 copies via scripts/test-db.sh, then all tests in parallel
npm run smoke / npm run test:ui   # need a running server with demo data
npm run test:browsers         # ten journeys in Firefox and WebKit, see "Tests"
npm run perf:seed && npm run loadtest   # bulk data (database name ends in _perf) and load test, see docs/betrieb.md
npm run validate:einvoice     # e-invoice samples against XSD, Schematron, PDF/A-3 (Java)
npm run review:security       # security review of the branch by a second model (OPENROUTER_API_KEY; --all: confidential hints)
npm run review:security:eval  # measure how well free models find planted defects
npm run db:check              # check database, write protection and chain (read-only); exit 0 only without a finding
npm run db:update             # update procedure: pre-check → backup → migrations → post-check → record
node scripts/maintenance.js seal [--json] [--compare < seal.json]   # print or compare chain seals
node scripts/maintenance.js rollback <backup> --yes [--accept-losses]   # way back without a server: restore a backup, no migration; names the losses first
npm run db:update -- --known-chain-fault "<reason>"   # update despite a confirmed chain fault that stays unchanged
```

- Integration tests run only with `BELEGBAUM_TEST_DB=1`. `test/helpers/testDb.js` sets `PGDATABASE` before `src/db.js`
  is loaded, so it must be loaded first: a test that requires a module from `src/` at the top (to wrap e.g.
  `mailer.sendMail`) requires `../helpers/testDb` before it, otherwise it writes into the main database and the CI
  smoke test finds the demo invoice missing. HTTP tests use `test/helpers/httpApp.js` (`startApp()` before each `require`
  from `src/`, `seedUser`, a client with cookie storage).

## Core invariants (summary)

- Multi-tenant: every query in protected routes must be scoped by `req.company.id`
  (set by `requireAuth`). `attachRole` resolves per-module rights (`src/permissions.js`, `req.can()`); mount new
  routers with `requireModule('<module>')`. API tokens act with their creator's role, capped by their `scopes`
  (`permissions.restrict()`), so authorize via `req.can()`, never via `req.companyRole` alone. Endpoints that read or write another module's data
  (quote → invoice, time → invoice, bulk mark-paid, client detail documents, report builder entities) also check that module
  with `assertCan(req, mod, action)`; never key permissions on `req.path` (Express matches case-insensitively).
- IDs from the request body that reference other rows (`client_id`, `invoice_id`, item `product_id`,
  `project_id`, `task_id`, `vendor_id`) must be checked with `assertOwned()` from `src/ownership.js`
  before writing (a cross-tenant bug the HTTP tests once found). Joined reads need `AND company_id=?`.
- Never insert an account into `company_users` directly and never create an account for someone else: invite every
  address via `createInvite()` (`src/teamInvites.js`). An existing account becomes a member only through
  `POST /api/auth/invite/accept` (link token + matching email, `requireSession`); a new address creates its own
  account with its own password through `POST /api/auth/invite/register`. With mail verification active, the inviter
  never sees the link for a new address (`link_withheld`), because the link proves the mailbox.
- With mail verification active, a changed profile email applies only after the link sent to the new address
  (`sendEmailChange()`/`consumeEmailChange()` in `src/accountVerify.js`, `POST /api/auth/email/confirm`).
- System mails of the instance (`sendSystemMail()`, `BELEGBAUM_SMTP_*`) bypass `netGuard` on purpose and keep working
  with `BELEGBAUM_OFFLINE=1` (`test/systemMail.test.js`): confirmation, invitations the company mail did not deliver,
  forgot password (`src/passwordReset.js`, only with `BELEGBAUM_SMTP_HOST`), feedback, failure alerts (`src/failureAlerts.js`: never names of
  companies or clients, error texts or credentials in them). Forgot password answers the same
  for known and unknown addresses and stores reset tokens only as hashes (`user_tokens`, purpose `reset`).
- Instance-wide features (backups, monitoring) sit behind `requireInstanceAdmin`
  (`BELEGBAUM_ADMIN_EMAILS`, else the first user); never reachable with API tokens. Admin match is strict on the
  stored, normalized email — store user emails via `normalizeEmail()` and check duplicates with `lower(email)`.
- Account actions (password, email, 2FA, passkeys, new API tokens, logout-all) use `denyApiToken` + `accountThrottle`; after
  security-relevant changes call `bumpTokenVersion()` (ends all sessions via `tv` in the JWT) and `renewSession()`.
  Verify TOTP with `consumeTotp()` / `consumePortalTotp()` (single use); tests use codes of successive 30-s steps.
- Outbound connections to user-configured targets (webhooks, SMTP) go through `src/netGuard.js` (`checkUrl` on save,
  `lookup`/`resolvePublic` on connect; internal targets only via `BELEGBAUM_OUTBOUND_ALLOW`). Never `fetch()` user URLs
  or read user-supplied file paths; company logos are PNG/JPEG data URLs only.
- The CSP (`src/securityHeaders.js`) forbids inline scripts: no `onclick="…"` attributes or inline `<script>` in HTML —
  use `data-href="/path"` for clickable rows (delegated listener in `public/js/app.js`), `data-stop` for elements inside
  them that must not navigate, otherwise assign handlers in JS. Verify UI changes in a real browser (jsdom ignores
  CSP). Writing cookie requests from foreign sites get 403 (`sameOriginGuard`, CSRF).
- Errors without `err.status` reach the client only as "Internal server error" + `request_id`; throw user-facing
  messages with a `status`, never send `e.message` from a `catch` yourself (per-item errors: `itemError()`).
  Messages are English in the code; `localizeErrors` (`src/errorMessages.js`) delivers them in the UI language
  (`X-UI-Locale` header → portal company → `users.locale` → German). Every new message needs a German entry in
  `src/locales/errors.de.js` (enforced by `test/errorMessages.test.js`).
- Stored credentials/TOTP secrets are encrypted: write with `sealText()`, read with `openText()` (`src/secretBox.js`,
  also reads legacy plaintext). CSV exports go through `csvEscape()`/`datevText()` (formula injection). Customer quote
  acceptance only via `acceptQuote()` (`src/documents.js`); bank matches via `bookTransaction()` (period lock, log, archive).
- XRechnung export (`xrechnung()`/`xrechnungIssues()` in `src/exports.js`) and ZUGFeRD (`src/zugferd.js`, PDF/A-3b via
  `opts.einvoice` in `src/pdf.js`) must stay valid: run `npm run validate:einvoice` after changes and add new cases to
  `scripts/einvoice-samples.js`. Customer-facing invoice PDFs use `generateInvoicePdf(inv, company, { einvoice: true })` with
  the invoice loaded via `docs.getInvoiceForEinvoice()`; PDF/A needs embedded fonts (`src/fonts/`), never standard fonts.
- Received e-invoices (`POST /api/expenses/einvoice`, `src/einvoiceImport.js`): parse XML only with `src/xml.js` (rejects
  DOCTYPE/ENTITY, no XXE); the original file goes unchanged into the WORM archive via `archive.archiveOriginal()` (entity
  `expense`, same transaction). Match vendors by VAT ID or name, never by IBAN.
- Frontend HTML: always the `html` tag from `public/js/ui.js` (all views use it; auto-escapes, so no extra `esc()`;
  interpolate arrays instead of `.join('')`, never concatenate markup with `+`; `raw()` only for vetted markup).
  `scripts/ui-smoke.mjs` fails on unescaped values (XSS probe) and on double escaping (visible tags/entities). Cookies only via `src/sessionCookies.js`
  helpers (`__Host-` in production); download headers via `contentDisposition()`; writing API requests need a JSON or
  multipart body (else 415).
- Number fields for money, quantities, rates and exchange rates: `<input ${numeric(value, { decimals, min, max })}>` from `public/js/numberInput.js`, never
  `type="number"` (it reads "450,50" depending on the language of the browser). Read with `formToObject()`, `fieldValue()` or `numberOf()`, never `.value`; fill with
  `setNumber()`; call `checkForm()` or `checkNumbers()` before saving. Enforced by `test/numberFields.test.js`.
- DB helpers: `?` placeholders (auto-converted to `$n`); `db.all/get/run` take varargs, but
  `t.query(sql, paramsArray)` inside `db.tx` takes an array. A **single array argument** is treated as the whole
  parameter list — wrap it for `= ANY(?)`: `db.all(sql, [ids])`.
- `audit_chain`, `archive_documents` and `cash_entries` are WORM (triggers block UPDATE/DELETE/TRUNCATE). Append only
  via `utils.log()` / `archive.*`; after changing a document call `archive.archiveDocument()`.
- Before writing on invoices/quotes/payments/expenses call `assertPeriodOpen(company, date)` (HTTP 423). The lock
  itself only moves forward (`planLockChange()`): earlier/removal only by the owner within 24 h with `lock_reason`.
- Wherever a password is set, check `MIN_PASSWORD` and then `weakPassword(pw, { email })` from `src/auth.js`
  (common-password list `src/commonPasswords.js`, own e-mail).
- `POST /api/invoices/bulk` (status/mark_paid/email/delete), `POST /api/quotes/bulk` (status/convert/delete)
  and `GET /api/search` are mounted —
  any new mounted router **must** be documented in `src/openapi.js` (enforced by `test/openapi.test.js`).
- Backend is CommonJS with `'use strict';`; frontend (`public/js`, `"type": "module"`) is
  build-free ES modules. Code comments and commit messages are in **English** (rule 1). Admin UI text is DE/EN per
  user (`users.locale`, ADR-0008): never literals in views — use `at('<view>.…')` from `public/js/i18n/admin.js` with keys
  in `public/js/i18n/locales/<view>.js` (DE + EN, shared ones in `common.js`), resolved at render time; check with
  `node scripts/i18n-check.mjs` and `BELEGBAUM_UI_LOCALE=en npm run test:ui`. Customer-facing strings (PDF, portal,
  public links) need DE + EN in `src/i18n.js` / `public/js/i18n.js` (company language).
- "Today" is the business date: `businessToday()` / `addDays()` from `src/utils.js` (`BELEGBAUM_TIMEZONE`, default
  Europe/Berlin), `todayIso()` in `public/js/ui.js`. Never `new Date().toISOString().slice(0, 10)` (UTC date; an ESLint rule
  rejects it) and no `CURRENT_DATE` in SQL (the DB usually runs in UTC) — pass the date as a parameter instead.
- Schema changes go into `src/migrations/000N_*.js` (`{ id, up(exec) }`), never into the baseline
  `SCHEMA` in `src/db.js`.
- Report builder (`src/reportBuilder.js`): SQL only from the whitelists (`ENTITIES`, operators, functions), values only as
  `?` parameters, `company_id` enforced; new fields go into `ENTITIES` (+ English label in `EN.fields`; labels follow
  `users.locale`), never interpolate user input.
- List endpoints answer `{ data, total, limit, offset }`; `/api/expenses` uses `total` for the
  **sum** and `count` for the row count.

## Project map

`floorplan/index.html` is an interactive map of the modules and routes (open it in a browser). After larger changes to
files or structure it is updated; `floorplan/.cache/` stays out of Git. After every refresh run
`node scripts/clean-map.mjs .`: it removes local paths, branch, commit and the recent-work notes from the map
(`test/floorplanPrivacy.test.js` fails otherwise).

## Languages

`README.md` and `AGENTS.md` are written in English. `README.de.md`, `README.es.md` and `README.pt-BR.md` are translations of the README: whoever
changes `README.md` updates all three translations in the same pull request and stamps them (see "README translations"). The
stamp in their first line (`<!-- translated-from: README.md sha256:… -->`) marks the README version a translation follows. The code is English (rule 1); `docs/` stays German.

## README header

The badges at the top of the README (version, license, tests) are written by hand; shields.io reads their values from GitHub.
The generator `.github/workflows/readme-bereiche.yml` with `scripts/readme-bereiche` writes only between
`<!-- readme-ai:…:start/end -->` markers. The READMEs no longer have any, so it starts only by hand and stops with exit
code 2. *Reason:* its badges listed file formats and tools (JSON, .ENV, npm) and told visitors nothing about the program.

## README translations

Translate what changed in `README.md` into `README.de.md`, `README.es.md` and `README.pt-BR.md`, then run
`python3 scripts/readme_sprachen.py stempeln .` and commit everything together. Without the stamp, a finished translation
counts as stale. `.github/workflows/readme-translations.yml` checks this in every pull request that changes a README; it is
not a required check, because outside contributors may leave the translation to the maintainers.
