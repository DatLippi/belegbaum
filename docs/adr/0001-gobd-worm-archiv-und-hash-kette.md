# ADR-0001: GoBD: WORM-Archiv und Hash-Kette in PostgreSQL

- **Status:** Angenommen
- **Datum:** 2026-09-28 (nachträglich dokumentiert)

## Kontext

Nach GoBD müssen Buchungsbelege und steuerrelevante Aktionen unveränderbar und nachvollziehbar
aufbewahrt werden. Belegbaum soll selbst gehostet ohne externen Archivdienst laufen.

## Entscheidung

- Zwei append-only-Tabellen: `audit_chain` (Protokoll jeder Aktion) und `archive_documents`
  (versionierte Beleg-Snapshots).
- PostgreSQL-Trigger `belegbaum_worm_audit_chain` und `belegbaum_worm_archive_documents`
  verbieten `UPDATE`, `DELETE` und `TRUNCATE`.
- Jedes Kettenglied enthält `hash = SHA-256(prev | seq | … | payload_hash | occurred_at)`;
  Manipulationen fallen bei `GET /api/audit/verify?deep=1` auf.
- Geschrieben wird ausschließlich über `utils.log()` / `archive.appendAuditEntry()` und
  `archive.archiveDocument()` / `archiveDeletion()`.
- Die Periodensperre (`companies.lock_date`, `assertPeriodOpen()` → HTTP 423) verhindert
  Änderungen an Belegen abgeschlossener Zeiträume.

## Konsequenzen

- Korrekturen werden als neue Buchung/Version erfasst, nie durch Überschreiben.
- Migrationen, Seeds und Aufräumcode dürfen diese Tabellen nicht verändern; einziger zulässiger
  Reset ist `seed.js --force` (Trigger kurz deaktivieren → `TRUNCATE` → wieder aktivieren).
- Umbenennen der Trigger oder Ändern der Hash-Formel erfordert eine Migration und eine
  Verifikationsstrategie für Bestandsketten.
- Fachliche Referenz: `docs/GoBD-Verfahrensdokumentation.md`.
