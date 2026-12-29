# ADR-0009: Eigene Datenbankrolle, Schema über `search_path`

- **Status:** Angenommen
- **Datum:** 2026-10-06

> Diese Entscheidung beschrieb ursprünglich den gemeinsamen Betrieb mit anderen Anwendungen in einer Datenbank. Dieser
> Betrieb ist aufgegeben; die Fassung hier hält nur fest, was davon im Code gilt.

## Kontext

Belegbaum läuft in der Regel mit einer eigenen PostgreSQL-Datenbank (siehe `docker-compose.yml`).
Manche Betreiber wollen es stattdessen in eine bestehende Datenbank legen, etwa neben andere Anwendungen. Dafür muss
klar sein, in welchem Schema Belegbaum seine Tabellen anlegt und mit welchen Rechten es arbeitet.

## Entscheidung

- **Schema über die Rolle, nicht im Code.** Das SQL in `src/` nennt keine Schemanamen. Belegbaum arbeitet in dem Schema,
  das der `search_path` seiner Datenbankrolle vorgibt, zum Beispiel
  `ALTER ROLE belegbaum_app SET search_path = belegbaum, public`. Ohne Einstellung ist das `public`.
- **Keine Superuser-Rolle für die Anwendung.** Belegbaum braucht kein `SUPERUSER` und kein `CREATEDB`.
  `scripts/db-app-role.sql` legt eine Rolle ohne Sonderrechte an und überträgt ihr die Objekte (siehe
  `docs/betrieb.md`, Abschnitt „Datenbank“).
- Trigger-Funktionen, die auch für andere Rollen laufen müssen (etwa die Löschvermerke aus ADR-0011), legen ihren
  `search_path` beim Anlegen fest (`SET search_path FROM CURRENT`).

## Konsequenzen

- Eine eigene Datenbank bleibt der empfohlene Weg; ein eigenes Schema in einer gemeinsamen Datenbank ist möglich, ohne
  den Code zu ändern.
- Neue Migrationen schreiben kein `public.` oder anderes Schema-Präfix (Regel 7 in `AGENTS.md`).
- Backup und Restore (`pg_dump`/`pg_restore`) arbeiten mit der Datenbank der Rolle. Wer Belegbaum in ein Schema einer
  gemeinsamen Datenbank legt, plant Sicherung und Wiederherstellung dafür selbst.
- Die Rolle besitzt die Tabellen und könnte die WORM-Trigger abschalten; diese Grenze steht in `docs/betrieb.md`
  („Grenzen“).
