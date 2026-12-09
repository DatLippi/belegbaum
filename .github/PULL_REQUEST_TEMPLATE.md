## Was ändert sich?

<!-- Kurz: Zweck der Änderung, betroffene Bereiche (Backend/Frontend/DB/Doku). -->

## Checkliste

- [ ] `npm run check` (tsc + eslint) ohne Fehler und Warnungen
- [ ] `npm test` grün; bei DB-/Routenänderungen auch `npm run test:integration`
- [ ] Neue Abläufe/Berechtigungsregeln durch HTTP-E2E-Test abgesichert
- [ ] Nach Backend-Änderungen `npm run smoke`, nach Frontend-Änderungen `npm run test:ui`
- [ ] Referenzierte IDs aus dem Request mit `assertOwned()` geprüft, Queries per `company_id` begrenzt
- [ ] Schemaänderungen nur als neue Migration in `src/migrations/` (Baseline unverändert)
- [ ] Neue gemountete Router in `src/openapi.js` dokumentiert
- [ ] Belegänderungen: `assertPeriodOpen()`, `log()` und `archive.archiveDocument()` aufgerufen
- [ ] Kein `UPDATE`/`DELETE` auf `audit_chain`/`archive_documents`
- [ ] Kundenorientierte Texte in DE + EN (`src/i18n.js` / `public/js/i18n.js`)
- [ ] Doku aktualisiert (README, `AGENTS.md`, `docs/`, `ROADMAP.md`), falls nötig

## Tests / Verifikation

<!-- Was wurde wie geprüft? -->
