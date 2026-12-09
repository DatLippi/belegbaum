# ADR-0005: Rechte je Modul statt fester Rollenlogik

- **Status:** Angenommen (ergänzt ADR-0002)
- **Datum:** 2026-09-29

## Kontext

Bis P2 kannte `attachRole` nur eine Regel: `viewer` ist read-only. Alle anderen Rollen (`member`, `admin`,
`accountant` ohne Wirkung) durften faktisch alles, auch Einstellungen, API-Tokens, Webhooks und SMTP-Zugang.
Rollen waren freier Text, API-Tokens galten pauschal als `admin`, und übergreifende Endpunkte (Suche, Dashboard,
Anhänge) prüften keine Modulrechte.

## Entscheidung

- `src/permissions.js` definiert Module (Rechnungen, Angebote, Kunden, Produkte, Zahlungen, Ausgaben, Projekte,
  Berichte, Export/Import, Archiv, Verwaltung), die Rollen `owner|admin|member|accountant|viewer` als Presets und
  optionale Overrides je Mitglied (`company_users.permissions`, Werte `none|read|write`).
- `attachRole` setzt `req.can(modul, aktion)`; jeder Mount in `server.js` wird mit `requireModule('<modul>')` gesichert
  (Router ohne eigenen Mount prüfen intern). Das Modul `admin` ist an owner/admin gebunden und nicht per Override vergebbar;
  `viewer` kann nie Schreibrechte erhalten.
- API-Tokens handeln mit der **aktuellen** Rolle und den Overrides ihres Erstellers; ist der Ersteller kein Mitglied
  mehr, antwortet die API mit 401. Backups und Monitoring bleiben für Tokens gesperrt, Eigentümer werden nie per Token vergeben.
- Suche, Dashboard und Anhänge filtern nach Modulrecht statt pauschal zu antworten.
- Rollen-Whitelist, Schutz des letzten Owners und Protokollierung jeder Rollenänderung in `companies.js`.

## Konsequenzen

- `member` verliert die Verwaltungsbereiche (bewusste Verhaltensänderung, im Release-Hinweis nennen).
- Neue Router müssen ein Modul wählen; der Contract-Test erkennt den `requireModule`-Guard vor dem Router.
- Unbekannte Rollen aus Altdaten gelten als `member`; ohne Mitgliedszeile bleibt der Legacy-Fallback `owner` nur für Firmen ohne Mitglieder.

## Nachtrag 30.09.2026 – Rechte je API-Token

API-Tokens lassen sich beim Anlegen einschränken (`api_tokens.scopes`, Migration `0025`): wie der Ersteller (Standard,
Altbestand), nur lesen (ohne Verwaltung) oder je Modul. Wirksam ist je Modul das **Minimum** aus Ersteller- und
Token-Rechten (`permissions.restrict()` in `attachRole`). Folge: Rechte immer über `req.can()` prüfen, nie allein über
`req.companyRole` – Team-Verwaltung und „Firma anlegen“ verlangen deshalb zusätzlich das Modul `admin`.
