# Sicherheitsrichtlinie

Belegbaum verarbeitet Rechnungs-, Kunden- und Zahlungsdaten. Sicherheitsmeldungen haben deshalb Vorrang vor neuen
Funktionen.

## Unterstützte Versionen

Es gibt noch keine Release-Linien. Sicherheitskorrekturen erscheinen auf `main`; selbst gehostete Installationen
aktualisieren zeitnah auf den aktuellen Stand.

## Sicherheitslücke melden

Bitte keine öffentlichen Issues für Sicherheitslücken anlegen. Stattdessen vertraulich über GitHub melden: im Repository
den Reiter **Security** öffnen und **Report a vulnerability** wählen (Private vulnerability reporting).

Hilfreich sind:

- betroffener Endpunkt bzw. betroffene Datei und Commit,
- Schritte zum Nachvollziehen, möglichst mit den Demo-Daten aus `npm run seed`,
- Auswirkung, etwa Zugriff auf eine fremde Firma, Umgehung der Periodensperre oder Manipulation der Hash-Kette.

Der Eingang wird in der Regel innerhalb weniger Werktage bestätigt. Den Zeitpunkt einer Veröffentlichung stimmen wir mit
der meldenden Person ab.

## Besonders relevante Bereiche

- **Mandantentrennung:** Zugriff auf Daten einer anderen Firma (`req.company.id`, `assertOwned()`).
- **GoBD-Unveränderbarkeit:** `audit_chain` und `archive_documents` (WORM-Trigger, Hash-Kette).
- **Authentifizierung:** Sitzungs-Cookies, API-Tokens (`blb_…`), App-Sitzungen (`blr_…`), 2FA, Login des Kundenportals.
- **Gespeicherte Zugangsdaten:** Schlüssel der Zahlungsanbieter, SMTP- und IMAP-Passwörter, TOTP-Secrets (AES-256-GCM,
  `src/secretBox.js`).
- **Instanzweite Funktionen:** Backup, Restore und Überwachung hinter `requireInstanceAdmin`.
- **Ausgehende Verbindungen:** Webhooks, SMTP und IMAP nur über den SSRF-Schutz (`src/netGuard.js`).
- **Frontend und HTTP:** CSP ohne Inline-Skripte, CSRF-Prüfung (`src/securityHeaders.js`), `html`-Tag
  (`public/js/ui.js`).
- **E-Rechnungs-Import:** hochgeladene XML- und PDF-Dateien (`src/xml.js` ohne DOCTYPE und Entitäten,
  `src/einvoiceImport.js` mit Größen- und Entpackgrenzen).

## Betrieb

- `BELEGBAUM_SECRET` muss im Produktivbetrieb gesetzt und stark sein; sonst bricht der Start ab.
- `BELEGBAUM_SECRET` nicht wechseln: Daraus wird der Schlüssel für gespeicherte Zugangsdaten abgeleitet. Was nach einem
  unvermeidbaren Wechsel zu tun ist, steht in [`docs/betrieb.md`](docs/betrieb.md#belegbaum_secret).
- `.env` nie einchecken.
- Abhängigkeiten hält Dependabot aktuell (`.github/dependabot.yml`); die CI bricht bei bekannten Schwachstellen hoher
  Stufe ab.

Anleitung für den sicheren Betrieb: [`docs/betrieb.md`](docs/betrieb.md).
