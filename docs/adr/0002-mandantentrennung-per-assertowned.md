# ADR-0002: Mandantentrennung über `company_id` und `assertOwned()`

- **Status:** Angenommen
- **Datum:** 2026-09-28 (nachträglich dokumentiert)

## Kontext

Eine Instanz bedient mehrere Firmen in einer gemeinsamen Datenbank (Shared Schema). Die
HTTP-E2E-Tests haben gezeigt, dass `WHERE id=? AND company_id=?` nur den Hauptdatensatz schützt:
IDs im Request-Body (z. B. `client_id` einer neuen Rechnung) konnten auf Datensätze fremder
Firmen zeigen.

## Entscheidung

- `requireAuth` setzt `req.company`; jede Query in geschützten Routen wird über
  `req.company.id` begrenzt, verknüpfte Lesezugriffe zusätzlich mit `AND company_id=?`.
- Jede ID aus Body/Params, die auf einen anderen Datensatz verweist (`client_id`, `invoice_id`,
  `product_id` in Positionen, `project_id`, `task_id`, `vendor_id`), wird vor dem Schreiben mit
  `assertOwned(req.company.id, { … })` aus `src/ownership.js` geprüft (→ HTTP 400).
- `attachRole` erzwingt für die Rolle `viewer` Nur-Lesen bei Nicht-GET-Methoden.
- Instanzweite Funktionen (Backups, Monitoring) liegen hinter `requireInstanceAdmin` und sind
  nie per API-Token erreichbar.
- Das Kundenportal löst Kunden nie allein per E-Mail auf (gleiche Adresse bei mehreren Firmen
  möglich → Firmenauswahl).

## Konsequenzen

- Keine Row-Level-Security in PostgreSQL; die Trennung liegt in der Anwendung und muss durch
  Tests abgesichert werden. Jede neue Route mit Fremdverweisen braucht einen HTTP-E2E-Test
  für den mandantenübergreifenden Fall.
- Row-Level-Security kann später als zusätzliche Schicht per neuem ADR ergänzt werden.
