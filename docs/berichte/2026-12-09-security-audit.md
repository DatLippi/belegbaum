# Security-Audit 2026-12-09

Prüfwerkzeug: Skill `security-audit` von Cloudflare (Prüfstand `pruefstand/security-audit-skill`), Lauf mit Opus über
den Stand `a909d4b`. Der Zielcode lief nur in einer Sandbox ohne Netz (bubblewrap, leere Umgebung, Ziel schreibgeschützt).
Rohdaten des Laufs: `work/2026-12-09-security-audit-belegbaum/run-1/` (`REPORT.md`, `FINDINGS-DETAIL.md`,
`NEEDS-VALIDATION.md`, `findings.json`).

## Ergebnis

Kein kritischer und kein hoher Befund. 22 bestätigte Befunde (8 mittel, 14 niedrig) und 2 Hinweise, die noch zu
belegen waren. Mandantentrennung, SQL-Aufbau, SSRF-Schutz, XML-Parser, CSP/Escaping und die Prüfung der
Zahlungs-Webhooks hielten. Schwachstellen lagen bei Rechten innerhalb einer Firma, bei Statuswechseln ausgestellter
Belege, bei der Bindung von E-Mail-Adressen und bei der Verfügbarkeit des gemeinsamen Prozesses.

## Befunde und Stand

| # | Stufe | Befund | Stand | Behebung | Test |
|---|---|---|---|---|---|
| 1 | mittel | Vorab-Registrierung fremder Adressen: Bestätigungslink aktivierte das Passwort des Angreifers | behoben | Erneute Registrierung einer unbestätigten Adresse ersetzt Passwort und Namen und entwertet alte Links; `POST /api/auth/verify` braucht Link **und** Passwort; Bestätigung erhöht `token_version` | `http-audit-entscheidungen` |
| 2 | mittel | CSV-Import: kleine Anfrage blockiert den Prozess (Spalten × Zeilen) | behoben | `src/csv.js`: höchstens 200 Spalten, 5001 Datensätze, 10 000 Zeichen je Zelle, sonst 400 beim Zerlegen | `csv.test.js` |
| 3 | mittel | IMAP-Server der Firma kann den Prozess beenden (kein `error`-Listener) | behoben | `buildClient()` hängt einen Listener an | `einvoiceInbox.test.js` |
| 4 | mittel | E-Mail-Adresse ohne Nachweis binden (Team-Mitglied anlegen, Profiladresse ändern) | behoben (2026-12-09, Lippis Entscheidung) | Team: jede Adresse wird eingeladen, neue Adressen legen ihr Konto mit eigenem Passwort über den Link an (`POST /api/auth/invite/register`); mit Mail-Bestätigung sieht der Einladende den Link für neue Adressen nicht. Profil: mit Mail-Bestätigung gilt eine neue Adresse erst nach dem Link an sie (`user_tokens.new_email`, Migration 0046, `POST /api/auth/email/confirm`), die alte Adresse wird benachrichtigt | `http-email-identitaet` |
| 5, 6 | mittel | Beispieldaten: löschten ausgestellte Belege ohne Sperre, Archiv und Protokoll; für jedes Mitglied und Lese-Token | behoben | `demo_records` (Migration 0044), nur Eigentümer/Admin ohne API-Token, Entwürfe, Periodensperre, Protokoll, Archiv | `http-onboard` |
| 7 | mittel | Langsamer SMTP-Server einer Firma hielt den Scheduler aller Firmen an | behoben | Mail-Budget je Firma und Lauf (`BELEGBAUM_MAHNLAUF_MAX`, `BELEGBAUM_MAHNLAUF_SEKUNDEN`, Abbruch nach drei Fehlschlägen in Folge); manueller Lauf sperrt nur die eigene Firma | `dunning.test.js`, `scheduler.test.js` |
| 8 | mittel | Anonymer 2-MB-Körper (auch gzip) blockierte die Ereignisschleife vor Rate-Limit und Anmeldung | behoben | Anonyme Bereiche: 64 KB ohne Kompression; übrige API: 2 MB erst nach Rate-Limit und `requireAuth`; `/api/pay` nach seinem Rate-Limit | `http-body-parsing` |
| 9 | niedrig | Bestätigungslink wurde beim Laden eingelöst und ersetzte die Sitzung (Login-CSRF) | behoben | Einlösen nur per Formular mit Passwort (siehe 1) | `http-audit-entscheidungen` |
| 10 | niedrig | Alte Stripe-Rückkehr im Portal setzte den Fragment-Wert in den API-Pfad | behoben | nur eine Zahl als Rechnungs-ID | – (Frontend) |
| 11 | niedrig | Wiederverwendung von Refresh-Tokens nur eine Rotation tief erkannt | behoben | `app_session_used_hashes` (Migration 0045); jedes früher eingelöste Token sperrt die Sitzung | `http-app-sessions` |
| 12 | niedrig | Öffentlicher Link blieb beim Kundenwechsel gleich | behoben | neuer `public_token` bei geändertem `client_id` (Rechnung und Angebot) | `http-audit-2026-12` |
| 13 | niedrig | Preissperre bei Vorlagen durch Kundenwechsel ohne Positionen umgehbar | behoben | `enforceLockedPrices()` prüft dann die gespeicherten Positionen für den neuen Kunden | `http-price-lock` |
| 14 | niedrig | Konto-Enumeration über den Login nach Registrierung | behoben | mit Mail-Bestätigung gleiche 401 für „falsch“ und „unbestätigt“ | `http-audit-entscheidungen` |
| 15 | niedrig | API-Token konnte Portalzugang eines Kunden erlangen (Einladung, neue Anmeldeadresse) | behoben | beides nur mit echter Sitzung | `http-audit-2026-12` |
| 16 | niedrig | Rechnungsdetail lieferte Zahlungen ohne Zahlungsrecht | behoben | Zahlungen nur mit `payments: read` | `http-audit-2026-12` |
| 17 | niedrig | Ausgestellte Rechnung über die Statusaktion zurück auf Entwurf, dann löschbar | behoben | 409 bei Rückweg auf `draft` (einzeln und Sammelaktion) | `http-audit-2026-12` |
| 18 | niedrig | Angenommenes Angebot über die Statusaktion wieder bearbeitbar | behoben | angenommene/umgewandelte Angebote behalten ihren Status (409) | `http-audit-2026-12` |
| 19 | niedrig | Feste Berichte nur mit dem Recht `reports` | behoben | zusätzlich Leserecht der Quellmodule | `http-audit-2026-12` |
| 20 | niedrig | Login-Sperre umgehbar (Schlüssel kürzte vor dem Trimmen) | behoben | `throttleKey()` normalisiert wie die Kontosuche, dann kürzen | `auditFixes.test.js` |
| 21 | niedrig | Admin konnte eine Periodensperre in ferner Zukunft setzen (nach 24 h endgültig) | behoben | Sperrdatum höchstens heute (400); Datumsfeld mit `max` | `utils.test.js` |
| 22 | niedrig | Webhook an ein IP-Literal umging `BELEGBAUM_OFFLINE` | behoben | `postJson()` ruft zuerst `offline.assertOnline()` | `auditFixes.test.js` |
| H1 | Hinweis | `belegbaum-host`: Instanzen verbinden als Superuser, eine hochgeladene Sicherung läuft mit Superuser-Rechten | behoben (2026-12-09) | `belegbaum-host` richtet die Rolle `belegbaum_app` ohne Superuser bei `neu`, vor jedem `update` und nach `zurueck` ein (`scripts/db-app-role.sql`); Superuser-Passwort nicht mehr im App-Container | lokal durchgespielt (Update einer Alt-Instanz, `neu`, `zurueck`, App-Sicherung; `COPY … TO PROGRAM` abgewiesen), dann auf dem VPS |
| H2 | Hinweis | Multipart-Uploads pufferten beliebig viele Textfelder | behoben | `fields: 20`, `fieldSize: 64 KB`, `parts: 25` für Anhänge, E-Rechnung und Sicherung; multer-Grenzen antworten 413 | `http-body-parsing` |

## Prüfläufe nach den Änderungen

- `npm run check`: ohne Befund.
- `npm test`: alle Unit-Tests grün.
- `npm run test:integration` gegen PostgreSQL 18 (Docker, Wegwerf-Container): alle Tests grün.
- `node scripts/i18n-check.mjs`: ohne Befund.
- Kette: der Test der Beispieldaten prüft `GET /api/audit/verify?deep=1` mit `ok: true`.

## Offene Punkte

Keine. Befund 4 ist seit 2026-12-09 behoben (siehe Tabelle).
