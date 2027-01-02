# REST-API

Alle Endpunkte liegen unter `/api` und sprechen JSON. Die maßgebliche Beschreibung jedes Pfads ist die
OpenAPI-Spezifikation unter `GET /api/openapi.json` (Ansicht unter `/docs`; in Produktion nur angemeldet). Ihre Texte sind englisch. Sie umfasst
241 Pfade; `test/openapi.test.js` prüft, dass jeder eingehängte Router darin steht. Diese Seite beschreibt Anmeldung,
Rechte und Konventionen.

## Anmeldung

| Weg | Für | Wie |
|---|---|---|
| Sitzungs-Cookie | Browser | `POST /api/auth/login` mit `{ "email", "password" }` (bei 2FA zusätzlich `code`) setzt ein HttpOnly-Cookie; `POST /api/auth/logout` beendet die Sitzung. |
| Passkey | Browser | `POST /api/auth/passkey/options` liefert die Anfrage für das Gerät, `POST /api/auth/passkey/login` prüft die Antwort und setzt dasselbe Cookie (ADR-0016). |
| API-Token | Integrationen, Skripte | Unter *Einstellungen → API* anlegen (`POST /api/api-tokens`); Kopfzeile `Authorization: Bearer blb_…`. |
| App-Sitzung | Begleit-App | `POST /api/auth/app/login` liefert ein Zugriffs-Token (15 Minuten) und ein Refresh-Token `blr_…`; `POST /api/auth/app/refresh` erneuert und ersetzt es (ADR-0010). |
| Portal-Cookie | Kundenportal | `POST /api/portal/login` oder Einmal-Link (`/api/portal/magic-link/request`, eingelöst per `consume`). |

Die Firma wählt der Aufrufer je Anfrage mit `X-Company-Id`, sonst gilt die zuletzt gewählte Firma des Kontos.

Mit Mail-Bestätigung (`BELEGBAUM_SMTP_HOST` oder `BELEGBAUM_REGISTRATION_VERIFY=1`) antwortet `POST /api/auth/register`
immer mit `{ verify_required: true }`. Eine erneute Registrierung einer noch unbestätigten Adresse ersetzt Passwort und
Namen und entwertet ältere Links. `POST /api/auth/verify` braucht `{ token, password }`: Bestätigt wird nur mit dem Link
**und** dem Passwort der letzten Registrierung. Falsche Zugangsdaten und ein noch nicht bestätigtes Konto beantwortet
der Login gleich (401).

Passwort vergessen (nur mit `BELEGBAUM_SMTP_HOST` und, in Produktion, einer HTTPS-Adresse in `BELEGBAUM_PUBLIC_URL`; sonst 404 mit `password_reset: false`; `GET /api/instance` meldet
`password_reset`): `POST /api/auth/password/forgot` mit `{ email }` antwortet immer `{ ok: true }`, ob es das Konto
gibt oder nicht, und schickt den Link `#/password-reset/<token>` (60 Minuten, einmal; ein neuer entwertet ältere; je
Adresse höchstens drei Mails je Stunde). `POST /api/auth/password/reset` mit `{ token, password }` setzt das Passwort
(Regeln wie bei der Registrierung, sonst 400), beendet alle Sitzungen des Kontos und meldet nicht an; 2FA bleibt
bestehen. Beide laufen auch mit `BELEGBAUM_OFFLINE=1`.

### API-Tokens

- Ein Token handelt mit der Rolle seines Erstellers, auf Wunsch enger: `scopes` ist `full`, `read` oder je Modul eine
  Stufe, zum Beispiel `{ "invoices": "write", "clients": "read" }`. Es gilt das Minimum aus beidem.
- Per Token gesperrt sind Konto-Aktionen (Passwort, E-Mail, 2FA, Passkeys, neue Tokens), Portalzugänge von Kunden (Passwort,
  2FA-Reset, Einladung, neue Anmeldeadresse eines Portal-Kunden) und instanzweite Funktionen (Backups, Überwachung).
- Gespeichert ist nur ein Hash des Tokens; der Klartext erscheint einmal beim Anlegen.

## Rechte

Rollen `owner`, `admin`, `member`, `accountant` und `viewer` sind Vorgaben. Je Modul lassen sich die Rechte auf
`none`, `read` oder `write` setzen. Schreibende Anfragen ohne Schreibrecht enden mit 403.

| Pfad | Prüfung |
|---|---|
| `/api/auth`, `/api/portal`, `/api/public`, `/api/pay` | öffentlich, mit eigenen Rate-Limits bzw. Signaturprüfung |
| `/api/dashboard` | Kennzahlen je Leserecht gefiltert |
| `/api/clients`, `/api/client-groups` | Modul `clients` |
| `/api/products` | Modul `products` |
| `/api/invoices`, `/api/dunning`, `/api/recurring` | Modul `invoices` |
| `/api/quotes`, `/api/recurring-quotes` | Modul `quotes` |
| `/api/payments`, `/api/banks` | Modul `payments` |
| `/api/expenses`, `/api/recurring-expenses`, `/api/vendors` | Modul `expenses` |
| `/api/projects`, `/api/tasks`, `/api/time` | Modul `projects` |
| `/api/gateways`, `/api/einvoice-inbox`, `/api/api-tokens`, `/api/webhooks` | Modul `admin` |
| `/api/custom-fields` / `/api/exchange-rates` | Schreibrecht `admin` / `invoices` |
| `/api/reports` | Modul `reports`, zusätzlich Leserecht der Quellmodule (z. B. `invoices` und `clients` für offene Posten) |
| `/api/exports`, `/api/audit` | Module `exports` bzw. `audit` |
| `/api/settings`, `/api/companies`, `/api/attachments`, `/api/email`, `/api/2fa`, `/api/passkeys`, `/api/import`, `/api/search`, `/api/sync` | Prüfung im Router je Endpunkt |
| `/api/devices` | nur App-Sitzung |
| `/api/backups`, `/api/monitoring` | nur Instanz-Admin, nie per API-Token |

## Ressourcen

| Pfad | Wichtige Endpunkte |
|---|---|
| `/api/auth` | `register`, `verify`, `password/forgot`, `password/reset`, `login`, `logout`, `logout-all`, `me` (`?optional=1`: ohne Anmeldung `{ user: null }` statt 401), `invite/info`, `invite/accept`, `invite/preview` (`?optional=1`: ungültiger Link als `200 { data: null, error, status }` statt 404/410), `invite/register`, `email/confirm`, `app/login`, `app/refresh`, `app/logout`, `app/sessions` |
| `/api/onboard` | Einführung: `status`, `progress` (Fakten für das Tutorial: Zahlen je Datenart ohne Beispieldaten, `null` ohne Leserecht), `welcome`, `demo-data` (Beispieldaten anlegen und entfernen) |
| `/api/clients` | CRUD, Portalzugang (`/:id/portal`, `/:id/portal-invite`, `/:id/portal-2fa-reset`), Kontoauszug `/:id/statement.pdf`, Kundenpreise `/:id/prices` |
| `/api/client-groups` | CRUD, Gruppenrabatt und Gruppenpreise `/:id/prices` |
| `/api/products` | CRUD, Lagerbuchung `/:id/stock` |
| `/api/invoices` | CRUD, `bulk`, `/:id/status`, `/:id/email`, `/:id/credit` (Gutschrift), `/:id/exchange-rate` (Wechselkurs setzen, auch nach dem Ausstellen), `/:id/apply-deposits`, `/:id/pdf`, `/:id/xrechnung`, `/:id/xrechnung/check` |
| `/api/quotes` | CRUD, `bulk`, `/:id/status`, `/:id/accept-onsite` (Unterschrift vor Ort), `/:id/convert`, `/:id/deposit`, `/:id/pdf` |
| `/api/order-confirmations` | Auftragsbestätigungen: Liste, Anlegen mit `quote_id`, Entwurf ändern und löschen, `/:id/status` (`issued`, `cancelled`), `/:id/pdf` |
| `/api/delivery-notes` | Lieferscheine ohne Preise: wie oben, Anlegen mit `quote_id` oder `invoice_id`, Mengen über `items: [{ id, quantity }]` |
| `/api/payments` | CRUD (`cash_discount`: abgezogenes Skonto zusätzlich zu `amount`; `allow_unallocated`: Rest ohne offene Rechnung erfassen), `meta` |
| `/api/banks` | Umsätze: `import` (`xml` für CAMT oder `csv`), `import/columns` (Spalten mit Vorschlag), `suggestions` (Vorschläge mit Gründen), `match` (bestätigte Vorschläge buchen), `auto-match` (bucht alle eindeutigen), `/:id/match` (`invoice_id`, optional `cash_discount`), `/:id/ignore` |
| `/api/expenses` | CRUD, `meta`, `einvoice` (E-Rechnung empfangen, `?dry_run=1`), `/:id/einvoice` (Original), `/:id/receipts[/:receiptId]` (Belege: PDF oder Bild, Original im Archiv), `drafts` (Entwürfe aus dem Postfach: `/:id/files/:fileId`, `/:id/accept`, `DELETE /:id`), Filter `receipt=missing` und `rate=missing` |
| `/api/einvoice-inbox` | Postfach-Konfiguration, `test`, `run` |
| `/api/recurring`, `/api/recurring-quotes`, `/api/recurring-expenses` | CRUD, `run` |
| `/api/dunning` | `levels`, `preview`, `run`, `history`, `invoice/:id` |
| `/api/projects`, `/api/tasks`, `/api/time` | CRUD, Kanban-Reihenfolge `tasks/reorder`, Timer `time/timer[/start|/stop]`, Abrechnung `time/invoice` |
| `/api/vendors` | CRUD, Bestellungen `purchase-orders`, daraus Ausgabe `purchase-orders/:id/expense` |
| `/api/reports` | `profit-loss`, `aged-receivables`, `tax-summary`, `cash-basis`, `sales-by-client`, `expenses-by-category`, `activity`; Report-Builder `builder/meta`, `builder/run[?format=csv]`, gespeicherte Auswertungen `saved`; nach einem Update betroffene Belege `update-review[/summary]`, abhaken mit `PUT update-review/:check` |
| `/api/settings` | `company`, `pdf-designs`, `pdf-preview`, `profile`, `password` |
| `/api/companies` | Firmen anlegen und wechseln, Team und Rechte `users`, Einladungen `invites` |
| `/api/email` | Versandeinstellungen, Vorlagen (`is_default`: wird für diese Art automatisch verwendet), Protokoll `log`, `test` |
| `/api/text-snippets` | Textbausteine; Lesen mit Leserecht für Rechnungen oder Angebote, Ändern nur mit dem Modul `admin` |
| `/api/exports` | `invoices.csv`, `expenses.csv`, `payments.csv`, `clients.csv`, `products.csv`, `datev.csv`, `datev/check`; alle Daten der Firma als ZIP: `POST company` liefert die Adresse, `GET` darauf die Datei (einmal, innerhalb von zwei Minuten; nur mit allen Rechten) |
| `/api/import` | `/<art>[?dry_run=1]` für Kunden, Produkte, Ausgaben, Zahlungen, Projekte, Aufgaben, Lieferanten, Zeiten, Angebote, Rechnungen, Altbelege (`legacy_invoices`); Vorlagen `templates/:kind` |
| `/api/attachments` | Hochladen, Liste, `/:id/download`, Löschen |
| `/api/custom-fields`, `/api/exchange-rates` | Zusatzfelder, Wechselkurse |
| `/api/api-tokens`, `/api/webhooks` | Tokens; Webhooks mit `events` und Zustellprotokoll `/:id/deliveries` |
| `/api/2fa` | `status`, `setup`, `enable`, `disable` |
| `/api/passkeys` | eigene Passkeys: Liste, `options` (mit Passwort), hinzufügen, `/:id` löschen |
| `/api/audit` | Protokoll, `stats`, `verify?deep=1`, `export`, `verfahrensdokumentation`, Archiv `archive[/:entity/:id[/:version[/pdf]]]` |
| `/api/search` | globale Suche, gruppiert nach Art |
| `/api/sync` | `deleted?since=`: gelöschte IDs seit einem Zeitpunkt (ADR-0011) |
| `/api/devices` | Push-Gerät der App-Sitzung registrieren, ändern, löschen (ADR-0012) |
| `/api/backups`, `/api/monitoring` | Backups und Wiederherstellung; Status und Fehlerprotokoll |
| `/api/public` | öffentliche Beleglinks `invoice/:token[/pdf]`, `quote/:token[/pdf]`, Angebotsannahme `quote/:token/approve`, Öffnungs-Pixel |
| `/api/portal` | Anmeldung, Einmal-Links, Passwort, 2FA, eigene Rechnungen, Angebote, Zahlungen, Profil |
| `/api/pay` | Rückkehr und Abbruch der Zahlungsanbieter, Webhooks (siehe [`zahlungen.md`](zahlungen.md)) |
| `/api/health`, `/api/health/alerts`, `/api/ready`, `/api/metrics` | Betrieb, siehe [`betrieb.md`](betrieb.md#überwachung-und-logs) |

## Konventionen

- **Listen** antworten mit `{ data, total, limit, offset }`; `data` ist immer ein Array. Bei `/api/expenses` ist
  `total` die Summe der Beträge und `count` die Zahl der Zeilen.
- **Fremdwährung:** Summen stehen in der Firmenwährung. Eine Rechnung braucht dafür `exchange_rate` (1 heißt: fehlt), eine Ausgabe
  `base_amount`, den Betrag laut Kontoauszug. Fehlt die Angabe, zählt der Beleg nirgends mit; Berichte und Dashboard nennen ihn in
  `skipped`. Wer bei einer Ausgabe `amount` oder `currency` ändert, schickt `base_amount` mit, sonst wird es geleert.
- **Fehler** antworten mit `{ "error": "…" }` und passendem Status. Serverfehler (5xx) nennen nur eine `request_id`;
  die Details stehen im Fehlerprotokoll. Die Sprache der Meldungen folgt `X-UI-Locale` bzw. der Kontosprache.
- **Vorführung** (`BELEGBAUM_DEMO_MODE=1`): Schreibende Anfragen enden mit 403 und `demo: true`. `GET /api/instance` meldet `demo_mode`.
- **423 Locked:** Der Vorgang fällt in eine gesperrte Periode.
- **409 Conflict:** Dublette (etwa eine schon empfangene E-Rechnung) oder ein Änderungskonflikt. Wer `If-Match` bzw.
  `expected_updated_at` mit dem zuletzt gelesenen `updated_at` sendet, bekommt bei fremder Änderung 409 mit
  `code: 'conflict'` und dem aktuellen Stand in `current`. Ohne Angabe gewinnt der letzte Schreiber.
- **Abgleich:** Listen nehmen `updated_since` (ISO 8601) für Änderungen seit einem Zeitpunkt; Löschungen liefert
  `/api/sync/deleted`.
- **415:** Schreibende Anfragen brauchen `Content-Type: application/json` oder Multipart.
- **Körpergröße:** `/api/auth`, `/api/portal` und `/api/public` nehmen höchstens 64 KB unkomprimiertes JSON (413 bzw.
  415 bei `Content-Encoding`). Die übrige API nimmt bis 2 MB und liest den Körper erst nach Rate-Limit und Anmeldung;
  `/api/pay` nach seinem Rate-Limit.
- **Pflichtangaben:** Stellt eine Anfrage eine Rechnung aus (`POST /api/invoices` mit `status: sent`, `/:id/status`, `/:id/email`, je Beleg auch `bulk`), nennt
  die Antwort neben `data` in `missing_details`, was noch fehlt, etwa `client.address`. Die Rechnung ist trotzdem ausgestellt.
- **Status:** Ausgestellte Rechnungen gehen nicht zurück auf `draft` (409, Korrektur über Storno oder Gutschrift). Mit Zahlungen ist auch `cancelled` nicht möglich (409), nur eine Gutschrift;
  angenommene oder umgewandelte Angebote behalten ihren Status (409). Ein Kundenwechsel erneuert den öffentlichen Link
  (`public_token`) des Belegs.
- **Periodensperre:** Das Sperrdatum reicht höchstens bis heute (400).
- **Team:** `POST /api/companies/users` lädt jede Adresse ein (202), niemand wird direkt eingetragen. Eine neue Adresse
  legt ihr Konto mit eigenem Passwort über `POST /api/auth/invite/register` an. Mit Mail-Bestätigung bleibt `link` für
  neue Adressen leer (`link_withheld`), die Einladung geht nur an die Adresse und nur über den Mailserver der Instanz. Stellt der Mailversand der Firma sonst nicht
  zu (keiner eingerichtet, Fehler, Offline-Betrieb), geht die Einladung über den Mailserver der Instanz
  (`BELEGBAUM_SMTP_HOST`); `mailed` sagt, ob sie zugestellt wurde.
  Eine Einladung endet, wenn die einladende Person die Firma verlässt oder keine Team-Rechte mehr hat.
- **Rechte:** Ohne Leserecht für Kunden enthält `client` in Rechnungen, Angeboten und Projekten nur Anschrift und Kontaktdaten, keine Notizen und
  eigenen Felder. Die Preise je Kunde und Kundengruppe brauchen auch das Leserecht für Produkte.
- **Mailserver und Postfach:** Ein leeres Passwort behält das gespeicherte nur, solange der Server (`host`) derselbe bleibt; sonst 400.
- **Eigene E-Mail-Adresse:** Mit Mail-Bestätigung gilt eine neue Adresse aus `PUT /api/settings/profile` erst nach dem
  Link an diese Adresse (`email_pending`, Einlösen mit `POST /api/auth/email/confirm`, angemeldet als dasselbe Konto).
- **CSV-Import:** höchstens 5000 Zeilen, 200 Spalten und 10 000 Zeichen je Zelle (400). `POST /api/import/<art>/columns` und
  `POST /api/banks/import/columns` nennen Spalten, Felder und eine vorgeschlagene Zuordnung und speichern nichts. Der Import
  nimmt sie als `mapping` (Feld → Index der Spalte ab 0) und `header_row` entgegen. Ohne `mapping` zählen bei `/api/import`
  nur die bekannten Spaltennamen, bei Kontoauszug und Altbelegen gilt der Vorschlag; fehlt eine Pflichtspalte, kommt 400.
- **Altbelege:** Rechnungen mit `is_legacy` stammen aus einem anderen Programm und entstehen nur über
  `POST /api/import/legacy_invoices`. `legacy_paid` ist der vorher bezahlte Teil von `amount_paid`, keine Zahlung. PDF, E-Rechnung,
  Versand und Bearbeiten antworten mit 409; der Status `cancelled` nimmt die Übernahme endgültig zurück.
- **Kontoauszug:** `POST /api/banks/import` lässt Umsätze aus, die schon gespeichert sind, und nennt sie in `duplicates`;
  `include_duplicates` (Liste der `index`-Werte daraus) liest einzelne trotzdem ein. Die Anfrage darf 8 MB groß sein. `POST /api/banks/auto-match` bucht nur Vorschläge mit `sure`. Passt allein der
  Name und kommen mehrere Rechnungen infrage, bleibt der Umsatz offen.
- **CSRF:** Schreibende Anfragen mit Cookie müssen vom selben Ursprung kommen; API-Tokens sind davon nicht betroffen.
- **Rate-Limits:** 429 mit `Retry-After`; die Grenzen stehen in [`betrieb.md`](betrieb.md#umgebungsvariablen).
- **Datumsangaben** sind `YYYY-MM-DD` im Geschäftsdatum der Instanz (`BELEGBAUM_TIMEZONE`).

## Beispiele

Mit Demo-Daten (`npm run seed`), wie in `scripts/smoke.sh`:

```http
POST /api/auth/login
Content-Type: application/json

{"email":"demo@example.org","password":"demo1234"}
```

```http
POST /api/invoices
Content-Type: application/json

{"client_id":1,"status":"sent","items":[{"description":"Test","quantity":1,"unit_price":100,"tax_rate":19}]}
```

Mit einem API-Token:

```bash
curl -H "Authorization: Bearer blb_…" http://localhost:3000/api/invoices?limit=20
```

## E-Rechnung

Belegbaum gibt E-Rechnungen auf zwei Wegen aus:

| Format | Endpunkt | Voraussetzung |
|---|---|---|
| XRechnung 3.0 (UBL-XML) | `GET /api/invoices/:id/xrechnung` | keine; Gutschriften kommen als UBL-CreditNote |
| ZUGFeRD/Factur-X (PDF/A-3b, Profil EN 16931) | `GET /api/invoices/:id/pdf` | Bei neuen Firmen eingeschaltet, sonst `PUT /api/settings/company` mit `{"zugferd":true}` |

- **Prüfen:** `GET /api/invoices/:id/xrechnung/check` liefert `{ data: { valid, issues } }`; jeder Eintrag in `issues`
  hat `level` (`error` oder `warning`), `field` und `message`. Mit `?format=zugferd` gilt die Prüfung für das
  ZUGFeRD-PDF.
- **XRechnung:** Das XML kommt immer mit Status 200. Die Kopfzeile `X-Einvoice-Valid: true|false` sagt, ob die
  Prüfung einen Fehler findet; bei `false` ist das XML ungültig.
- **ZUGFeRD:** Fehlen Pflichtangaben, liefert `/:id/pdf` ein normales PDF ohne eingebettete E-Rechnung. Proforma-
  Rechnungen bleiben immer normale PDFs.

Pflichtangaben (Firma über `PUT /api/settings/company`, Kunde über `POST`/`PUT /api/clients`):

| Wo | Feld | XRechnung | ZUGFeRD |
|---|---|---|---|
| Firma | `email` | Pflicht | – |
| Firma | `phone` (mindestens drei Ziffern) | Pflicht | – |
| Firma | `postal_code` und `city` | Pflicht | Pflicht |
| Firma | `vat_number` (USt-IdNr.) oder `tax_number`; bei `intra_eu`/`export` die USt-IdNr. | Pflicht | Pflicht |
| Firma | `bank_details` mit gültiger IBAN | Hinweis | Hinweis |
| Kunde | `email` | Pflicht | – |
| Kunde | `postal_code` und `city` | Pflicht | Pflicht |
| Kunde | `vat_number` bei `reverse_charge`/`intra_eu` | Pflicht | Pflicht |
| Kunde | `buyer_reference` (Leitweg-ID; öffentliche Auftraggeber) | Hinweis, sonst „n/a“ | – |
| Rechnung | `due_date` oder `terms` | Pflicht | Pflicht |
| Rechnung | `service_from`, bei einem Zeitraum auch `service_to` | Hinweis, bei `intra_eu` Pflicht | Hinweis, bei `intra_eu` Pflicht |

Ein einzelner Leistungstag steht in der E-Rechnung als Lieferdatum (BT-72), ein Zeitraum als Abrechnungszeitraum (BG-14).
Fehlt die Angabe, setzt Belegbaum kein Ersatzdatum ein. Nur innergemeinschaftliche Rechnungen, die vor Einführung des
Felds ausgestellt wurden, behalten ihr Rechnungsdatum als Lieferdatum. Vorlagen unter `/api/recurring` kennen
`service_period`: `current` (Zeitraum ab dem Rechnungsdatum), `previous` (Zeitraum davor), `date` (nur das
Rechnungsdatum) oder leer (keine Angabe).

Kleinunternehmer (§ 19 UStG, Vorschau, nicht steuerlich geprüft): `PUT /api/settings/company` mit `small_business: true`, bei
Bedarf `small_business_from` und `small_business_until`. Rechnungen und Angebote ohne eigenes `tax_mode` bekommen dann
`small_business`: Steuersätze werden 0, die E-Rechnung führt Kategorie E mit Befreiungsgrund, das Leistungsdatum ist keine
Pflicht. Ein mitgeschicktes `tax_mode` hat Vorrang. `GET /api/clients/{id}/tax-mode?date=…` nennt vorab die Steuerart.

EÜR-Übersicht (Vorschau, nicht steuerlich geprüft): `cash_basis_report: true` in den Firmeneinstellungen, dann
`GET /api/reports/cash-basis?year=2026`; `format=csv` liefert die Einzelbeträge. Ausgeschaltet antwortet der Endpunkt mit 409.
Ausgaben haben dafür `payment_date`: ein Datum = bezahlt, `null` = offen (`payment_open: true`). Fehlt das Feld beim Anlegen,
zählt das Belegdatum, und die Übersicht weist darauf hin.

Umsatzsteuer-Voranmeldung (Vorschau, nicht steuerlich geprüft): `vat_return_report: true` in den Firmeneinstellungen, dann
`GET /api/reports/vat-return?period=2026-11` oder `period=2026-Q4`; `format=csv` liefert die einzelnen Belege. Ausgeschaltet
antwortet der Endpunkt mit 409. `vat_on_receipts` stellt auf Ist-Versteuerung um, bei Bedarf mit `vat_on_receipts_from` und
`vat_on_receipts_until`. `notices.earlier_periods` nennt Rechnungen des Zeitraums, die einen früheren Monat ändern, mit `locked` für
die Periodensperre. `tax-summary` bleibt beim Rechnungsdatum und nennt Abweichungen in `other_period`, auch Gutschriften auf bezahlte Rechnungen
(`credited`, `refunded`): Bei Soll-Versteuerung mindern sie die Umsatzsteuer erst mit der Rückzahlung. Ausgaben und wiederkehrende Ausgaben haben `vat_case` (`eu_service`, `reverse_charge`, `eu_goods`,
`import_vat` oder leer) und `vat_case_rate` (19 oder 7). Bei den ersten drei muss `tax_amount` 0 sein.

Anlagenverzeichnis (Vorschau, nicht steuerlich geprüft): `asset_register: true` in den Firmeneinstellungen, dann
`GET /api/assets?year=2026` für das Verzeichnis mit den Zeilen der Anlage AVEÜR; `format=csv` liefert eine Datei. `POST /api/assets` legt eine
Anlage an, `POST /api/assets/preview` rechnet dieselben Angaben nur durch. `method` ist `linear`, `declining`, `electric`,
`immediate`, `pool` oder `digital`; `linear` und `declining` brauchen `useful_life` in Jahren. `expense_id` verbindet die Anlage mit
ihrer Ausgabe, `GET /api/assets/candidates` nennt passende Ausgaben. Ein Abgang steht in `disposed_on` und `disposal_kind` (`sold`,
`scrapped`, `withdrawn`). Ändert eine Eingabe Beträge eines ganz gesperrten Jahres, antwortet der Aufruf mit 423, ausgeschaltet mit 409.

Kassenbuch (Vorschau, nicht steuerlich geprüft): `cash_book: true` in den Firmeneinstellungen, dann einmalig
`POST /api/cash-book/start` mit `amount` und `date`. `GET /api/cash-book?period=2026-12` oder `period=2026` liefert Einträge und
Bestand, `format=csv` eine Datei. `POST /api/cash-book/entries` bucht Einlagen, Entnahmen und Bankwege (`kind`: `private_in`,
`private_out`, `bank_in`, `bank_out`), `/count` einen Kassensturz, `/entries/{id}/correct` eine Korrektur. Zahlungen mit
`method: "cash"` und Ausgaben mit `payment_method: "cash"` erscheinen von selbst, Zahlungen auf Gutschriften als `refund` mit negativem
Betrag. `misbooked` nennt Rückzahlungen, die Version 0.12.0 als Einnahme gebucht hat; `/entries/{id}/correct` mit `reason` berichtigt sie. Reicht das Geld an einem Tag nicht, antwortet
jeder dieser Aufrufe mit 409, auch der zum Ändern oder Löschen der Zahlung oder Ausgabe.

`country` ist bei Firma und Kunde ein Ländername oder ISO-Code; leer gilt `DE`. Die Straße steht in `address1`
(Zusatz in `address2`) und ist keine Pflicht.

Beispiel von einer leeren Instanz bis zur E-Rechnung (`jq` liest die Antworten; die Werte sind Beispiele):

```bash
B=http://127.0.0.1:3000/api
TOKEN=$(curl -s $B/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"inhaber@example.org","password":"ein-langes-Passwort-42","company_name":"Muster GmbH"}' | jq -r .token)
H=(-H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json')

curl -s -X PUT $B/settings/company "${H[@]}" -d '{"email":"rechnung@example.org","phone":"+49 30 1234567",
  "address1":"Musterstraße 1","postal_code":"10115","city":"Berlin","vat_number":"DE123456789",
  "bank_details":"IBAN DE89 3704 0044 0532 0130 00","zugferd":true}'

CLIENT=$(curl -s $B/clients "${H[@]}" -d '{"name":"Beispiel AG","email":"buchhaltung@example.com",
  "address1":"Beispielweg 2","postal_code":"20095","city":"Hamburg"}' | jq .data.id)

INV=$(curl -s $B/invoices "${H[@]}" -d "{\"client_id\":$CLIENT,\"due_date\":\"2026-12-31\",
  \"items\":[{\"description\":\"Beratung\",\"quantity\":2,\"unit_price\":100,\"tax_rate\":19}]}" | jq .data.id)

curl -s $B/invoices/$INV/xrechnung/check "${H[@]}"                    # {"data":{"valid":true,"issues":[…]}}
curl -s -D - -o rechnung.xml $B/invoices/$INV/xrechnung "${H[@]}"     # Kopfzeile X-Einvoice-Valid: true
curl -s -o rechnung.pdf $B/invoices/$INV/pdf "${H[@]}"                # ZUGFeRD-PDF
```

Ist die Selbstregistrierung geschlossen oder verlangt sie eine Mail-Bestätigung, beginnt das Beispiel mit
`POST /api/auth/login` bzw. einem API-Token.

## Webhooks

Unter *Einstellungen → API* lassen sich Webhooks für Ereignisse anlegen (`GET /api/webhooks/events` listet sie).
Ist für den Webhook ein Geheimnis hinterlegt, trägt jede Zustellung die Kopfzeile `X-Belegbaum-Signature`
(HMAC-SHA256 über den Körper, hexadezimal). Alle Zustellungen stehen im Zustellprotokoll. Ziele müssen öffentlich erreichbar
sein; interne Adressen gibt nur `BELEGBAUM_OUTBOUND_ALLOW` frei.
