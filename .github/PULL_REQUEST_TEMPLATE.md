## What changes?

<!-- In short: purpose of the change, affected areas (backend/frontend/database/docs). -->

## Checklist

- [ ] `npm run check` without errors or warnings
- [ ] `npm test` green; for database or route changes also `npm run test:integration`
- [ ] New flows and permission rules covered by an HTTP end-to-end test
- [ ] After backend changes `npm run smoke`, after frontend changes `npm run test:ui`
- [ ] Referenced IDs from the request checked with `assertOwned()`, queries limited by `company_id`
- [ ] Schema changes only as a new migration in `src/migrations/` (baseline unchanged)
- [ ] Newly mounted routers documented in `src/openapi.js`
- [ ] Document changes: `assertPeriodOpen()`, `log()` and `archive.archiveDocument()` called
- [ ] No `UPDATE`/`DELETE` on `audit_chain`/`archive_documents`
- [ ] Customer-facing texts in German and English (`src/i18n.js` / `public/js/i18n.js`)
- [ ] Documentation updated (README, `AGENTS.md`, `docs/`, `ROADMAP.md`) where needed

## Tests / verification

<!-- What was checked, and how? -->
