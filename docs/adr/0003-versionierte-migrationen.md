# ADR-0003: Versionierte Migrationen statt Baseline-Änderungen

- **Status:** Angenommen
- **Datum:** 2026-09-28 (nachträglich dokumentiert)

## Kontext

Das Schema wurde ursprünglich als idempotenter `SCHEMA`-String in `src/db.js` beim Start
angelegt. Für bestehende Installationen ist damit nicht nachvollziehbar, welche Änderungen
angewendet wurden, und nicht-idempotente Änderungen sind nicht möglich.

## Entscheidung

- `src/migrations.js` führt Migrationen in `schema_migrations` und wendet jede genau einmal
  in einer Transaktion an (beim Start und über `npm run db:migrate`).
- `0001_baseline` ist der eingefrorene `SCHEMA`-String aus `src/db.js`; er wird nicht mehr
  verändert.
- Neue Änderungen kommen ausschließlich als nummerierte Datei
  `src/migrations/000N_<name>.js` mit `{ id, up(exec) }`.
- DDL wird idempotent geschrieben (`IF NOT EXISTS`); destruktive Migrationen sind nicht erlaubt.

## Konsequenzen

- Das aktuelle Schema ergibt sich aus Baseline plus Migrationen, nicht aus `db.js` allein.
- Migrationen dürfen `audit_chain`/`archive_documents` nicht verändern (siehe ADR-0001).
- Ein Rückbau (down) ist nicht vorgesehen; Korrekturen erfolgen über eine weitere Migration.
