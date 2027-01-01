# Contributing

Thank you for your interest in Belegbaum. Issues and pull requests are welcome.

## Language

Code, comments, commands, commit messages, issues and pull requests are in English. Issues in German are welcome too.
The documentation in `docs/` is German. Texts for customers (PDF, email, portal) and the interface always need German
and English. In German, the administration says "du" and texts for customers say "Sie".

## Steps

1. For larger changes, open an issue first and describe your approach briefly.
2. Create a branch from `main`.
3. Follow the rules in [`AGENTS.md`](AGENTS.md); they apply to people and AI tools alike.
4. Add tests and run them locally (see below).
5. Update the documentation in the same pull request: `README.md`, `AGENTS.md`, `docs/` and, for new endpoints,
   `src/openapi.js`.
6. Open a pull request against `main` and fill in the template. `main` only accepts it once the CI is green for the
   current state.

Do not report security vulnerabilities as an issue; follow [`SECURITY.md`](SECURITY.md) instead.

## Tests

```bash
npm run check                 # TypeScript check, ESLint and language check, without warnings
npm test                      # unit tests
npm run test:integration      # with a local PostgreSQL: database and HTTP tests
```

For changes to the interface, also run `npm run test:ui` against a running server with demo data. `npm run test:browsers` goes through the
ten most important journeys in Firefox and WebKit; the CI does so too. For e-invoices, run `npm run validate:einvoice` (Java 11+). Details are in [`AGENTS.md`](AGENTS.md#tests).

## Style

- Backend: CommonJS with `'use strict';`, indented by two spaces. Frontend: ES modules without a build step.
- HTML in the interface only through the template tag `html` from `public/js/ui.js`.
- Schema changes only as a new migration in `src/migrations/`; existing databases get them through `npm run db:update`
  (update procedure, ADR-0013).
- New runtime dependencies only with a reason in the pull request. The licence must be compatible with the MIT License
  and is added to [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) if code is shipped.
- Small, self-contained commits with a meaningful message.

## Data

Use only invented data: no real customers, invoices, credentials or keys in code, tests, issues or screenshots. For bank
accounts, use the official sample IBANs, such as `DE89370400440532013000`.

## Licence

By contributing, you agree that your contribution is published under the [MIT License](LICENSE) of the project.
