# Architektur

Aufbau von Belegbaum, Weg einer Anfrage durch den Server, die wichtigen Mechaniken mit Begründung, Datenbank und
Fehlersuche. Regeln für Änderungen stehen in [`../AGENTS.md`](../AGENTS.md), der Betrieb in [`betrieb.md`](betrieb.md),
die API in [`api.md`](api.md).

## Überblick

- **Backend:** Node.js 22+, Express 5, CommonJS (`src/`).
- **Datenbank:** PostgreSQL 14+ über `pg` (`src/db.js`); CI und Compose nutzen PostgreSQL 16.
- **Frontend:** Single-Page-App aus ES-Modulen ohne Build-Schritt (`public/js/`), Hash-Routing.
- **Tests:** `node:test` (Unit, Datenbank, HTTP), jsdom (Oberfläche), Bash (API-Smoke).

```
Browser (SPA, ES-Module)                       IMAP-Postfach (E-Rechnung, imapflow)
  │  fetch, HttpOnly-Cookie / Portal-Cookie /           │
  │  API-Token / App-Zugriffs-Token                     │
  ▼                                                     ▼
Express 5 (src/server.js)
  ├─ localizeErrors → maintenance → securityHeaders → sameOriginGuard → contentTypeGuard → Rate-Limit
  ├─ öffentlich: /api/auth, /api/portal, /api/public, /api/pay
  ├─ geschützt: /api/… — requireAuth → attachRole → requireModule
  ├─ SPA aus public/, API-Ansicht /docs
  └─ errorHandler → 4xx oder maskierte 5xx mit request_id → error_events
  ▼
PostgreSQL — WORM-Trigger auf audit_chain, archive_documents und cash_entries
  ▲
Scheduler (im Serverprozess): wiederkehrende Belege und Ausgaben, Mahnwesen, E-Rechnungs-Postfach, Backups, Aufräumen
  ▲
ausgehend: SMTP (nodemailer), Webhooks (HMAC), Stripe/PayPal, IMAP — über src/netGuard.js (SSRF-Schutz)
           Push an FCM (feste Ziele, nur mit BELEGBAUM_FCM_CREDENTIALS)
```

## Weg einer geschützten Anfrage

1. `localizeErrors` (`src/errorMessages.js`) übersetzt Fehlermeldungen nach `X-UI-Locale`, Portal-Firma oder
   `users.locale`.
2. `maintenance.middleware()` antwortet während einer Wiederherstellung mit 503; `/api/health` und `/api/metrics`
   bleiben erreichbar.
3. `securityHeaders()` setzt CSP, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy und HSTS (Produktion über HTTPS).
4. `sameOriginGuard()` weist schreibende Cookie-Anfragen fremder Websites mit 403 ab (CSRF).
5. `contentTypeGuard()` weist schreibende Anfragen ohne JSON- oder Multipart-Körper mit 415 ab.
6. Rate-Limit (`src/http.js`), dann der Router, z. B. `src/routes/invoices.js`.
7. `requireAuth` (`src/auth.js`) liest Sitzungs-Cookie, API-Token (`blb_…`) oder App-Zugriffs-Token und setzt
   `req.user` und `req.company`. Erst danach liest `express.json` den Körper (bis 2 MB) und `sanitizeBody` bereinigt
   ihn; anonyme Bereiche (`/api/auth`, `/api/portal`, `/api/public`) parsen vorab nur kleine, unkomprimierte Körper.
8. `attachRole` löst die Modulrechte auf (`req.can(modul, aktion)`); `viewer` darf nur lesen.
9. `requireModule('<modul>')` antwortet mit 403, wenn das Modul fehlt.
10. Der Handler prüft `assertPeriodOpen()`, `assertOwned()` und `enforceLockedPrices()` und arbeitet mit der Fachlogik
    aus `src/documents.js`, meist in `db.tx`.
11. GoBD: Belegänderungen landen über `archive.archiveDocument()`, `archiveDeletion()` oder `archiveOriginal()` im
    Archiv, Aktionen über `utils.log()` in Protokoll und Hash-Kette.
12. Fehler: `src/errorHandler.js` übernimmt `err.status`, bildet Eingabefehler der Datenbank auf 400 ab und maskiert
    5xx (Antwort nur mit `request_id`, Details im Fehlerprotokoll).

## Mechaniken

| Mechanik | Dateien | Verhalten und Fallstricke |
|---|---|---|
| Konfiguration | `.env.example`, `src/db.js` (dotenv), `src/securityChecks.js` | Startwarnungen (⚠) nennen riskante Einstellungen. Mit `NODE_ENV=production` bricht der Start ohne gültiges `BELEGBAUM_SECRET` ab (mindestens 32 Zeichen, kein Beispielwert). Klartext aus älteren Ständen wird beim Start nachverschlüsselt (`SEALED_COLUMNS`). |
| Datenbankzugriff | `src/db.js` | `?` wird zu `$1, $2 …`. `db.all/get/run` nehmen Varargs, `t.query(sql, params)` in `db.tx` ein **Array**. Ein einzelnes Array bei `db.all` ist die ganze Parameterliste, also `db.all(sql, [ids])` für `= ANY(?)`. Statement-Timeout 60 s, Pool 10. |
| Migrationen | `src/migrations.js`, `src/migrations/000N_*.js` | Laufen genau einmal, jede in einer Transaktion, protokolliert in `schema_migrations`. Die Baseline (`0001_baseline`, `SCHEMA` in `src/db.js`) bleibt unverändert. In einer bestehenden Datenbank laufen sie nur über die Update-Prozedur (nächste Zeile); `npm run db:migrate` migriert ohne Prüfung und ist für Test- und Entwicklungsdatenbanken gedacht. |
| Update-Prozedur | `src/updateProcedure.js`, `scripts/maintenance.js`, `deploy/belegbaum-host` | `npm run db:update`, `belegbaum-host update` und der Serverstart (bei ausstehenden Migrationen): Vorprüfung (Verbindungen, Schema-Stand, WORM-Trigger, Kette und Archiv jeder Firma tief) → Backup `kind: update` → Migrationen → Nachprüfung (letztes Glied von vorher unverändert) → Glied `system.update` je Firma, Zeile in `update-log.jsonl`. Exit 1 = nichts verändert, 2 = verändert. Session-Sperre `pg_try_advisory_lock`. `npm run db:check` prüft nur (ADR-0013). |
| Geschäftsdatum | `src/utils.js` (`businessToday`, `addDays`), `public/js/ui.js` (`todayIso`) | „Heute“ gilt in `BELEGBAUM_TIMEZONE` (Standard Europe/Berlin), unabhängig von Server- und Datenbankzeitzone. Kein `CURRENT_DATE` in SQL; das Datum geht als Parameter hinein (ESLint-Regel). |
| Rechte | `src/permissions.js`, `company_users.permissions`, `api_tokens.scopes` | Rollen `owner/admin/member/accountant/viewer` als Vorgaben, je Modul `none/read/write` überschreibbar. API-Tokens: Minimum aus Ersteller und `scopes`. Prüfung über `req.can()`; `assertCan()` für Endpunkte, die über ihr Modul hinaus wirken (ADR-0005). |
| GoBD | `src/utils.js` (`log`, `planLockChange`), `src/archive.js` | `hash = SHA-256(prev | seq | … | payload_hash | occurred_at)`; `log()` schreibt Protokoll und Kettenglied atomar. Periodensperre nur vorwärts und höchstens bis heute; früher setzen oder aufheben nur durch den Eigentümer binnen 24 h mit Begründung (ADR-0001). |
| Sitzungen | `src/auth.js`, `src/sessionCookies.js`, `src/sessions.js`, `src/throttleStore.js`, `src/appSessions.js` | JWT im HttpOnly-Cookie mit Token-Version `tv`; Abmeldung sperrt die JWT-ID serverseitig. Cookies mit Präfix `__Host-` in Produktion. Login-Sperren zusätzlich in `login_throttle` (nur Hashes). App-Sitzungen mit Refresh-Token (ADR-0010). |
| Passkeys | `src/passkeys.js`, `src/webauthn.js`, `src/routes/passkeys.js`, `public/js/passkeys.js` | `webauthn.js` prüft die Antworten des Browsers nur mit `node:crypto`, `passkeys.js` verwaltet Anfragen (`passkey_challenges`, einmalig) und Schlüssel. Die Adresse kommt nur aus `BELEGBAUM_PUBLIC_URL`. Tests nutzen `test/helpers/authenticator.js` als Gerät (ADR-0016). |
| Kundenportal | `src/portalAuth.js`, `src/portalLogin.js` | Eigenes Cookie und eigene Token-Version. Einmal-Links werden nur per POST eingelöst (Mail-Scanner öffnen GET), gespeichert ist nur ihr SHA-256. |
| HTTP-Schicht | `src/securityHeaders.js` | CSP ohne Inline-Skripte (`script-src 'self'`), Inline-Styles erlaubt. Notausgänge `BELEGBAUM_CSP=report-only|off`, `BELEGBAUM_CSRF=off` (ADR-0007). |
| SSRF-Schutz | `src/netGuard.js` | `checkUrl()` beim Speichern, geprüfter DNS-Lookup beim Verbinden; für IMAP und SMTP `resolvePublic()`. Interne Ziele nur per `BELEGBAUM_OUTBOUND_ALLOW`. Logos nur als PNG/JPEG-Data-URL. |
| Gespeicherte Zugangsdaten | `src/redact.js`, `src/secretBox.js`, `src/gatewayConfig.js` | AES-256-GCM mit Schlüssel aus `BELEGBAUM_SECRET`. Schreiben mit `sealText()`, lesen mit `openText()`; `SECRET_FIELDS` werden nie ausgeliefert. |
| E-Rechnung | `src/exports.js`, `src/zugferd.js`, `src/pdf.js`, `src/einvoiceImport.js`, `src/expenseEinvoice.js`, `src/einvoiceInbox.js`, `src/xml.js` | XRechnung 3.0 (UBL 2.1) einschließlich Gutschriften; ZUGFeRD/Factur-X als PDF/A-3b, Profil EN 16931, mit eingebetteten Schriften. Empfang per Upload oder IMAP; XML nur über `src/xml.js` (kein DOCTYPE, keine Entitäten); Originale unverändert über `archiveOriginal()` (ADR-0006). |
| Report-Builder | `src/reportBuilder.js` | SQL nur aus Whitelists, Werte als Parameter, `company_id` erzwungen, `SET LOCAL jit = off`, höchstens 5000 Zeilen. |
| Lagerbestand | `src/stock.js`, `src/routes/products.js` | Rechnungen nehmen Artikel aus dem Bestand, Gutschriften legen sie zurück, beide schon als Entwurf. `stock_bookings` hält je Beleg und Produkt fest, was wirklich gebucht wurde. Löschen und Stornieren geben genau das zurück, unter der Zeilensperre des Belegs und damit einmal. Wer Positionen oder Status einer Rechnung schreibt, ruft `bookItems()`, `giveBack()` oder `bookAgain()` in derselben Transaktion auf. |
| Preise | `src/pricing.js`, `src/documents.js` (`acceptQuote`) | Kundenpreis vor Gruppenpreis vor Listenpreis abzüglich Gruppenrabatt. Preissperre über `enforceLockedPrices`. Angebotsannahme genau einmal, protokolliert und archiviert. |
| Online-Zahlungen | `src/integrations/`, `src/onlinePayments.js`, `src/routes/pay.js` | Anbieter als Plugins, jeder Bezahlversuch in `payment_attempts`, idempotente Buchung bei Rückkehr und Webhook (ADR-0004). Experimentell, siehe [`zahlungen.md`](zahlungen.md). |
| Konflikte und Abgleich | `src/concurrency.js`, `src/sync.js`, `src/routes/sync.js` | `If-Match` bzw. `expected_updated_at` → 409 bei fremder Änderung; `updated_since` für Deltas; Löschvermerke über `/api/sync/deleted` (ADR-0011). |
| Push | `src/push.js`, `src/routes/devices.js` | FCM HTTP v1, nur mit `BELEGBAUM_FCM_CREDENTIALS`; Nachrichten ohne Geschäftsinhalt, Empfänger nach Sitzung, Mitgliedschaft und Leserecht (ADR-0012). |
| Fehlermeldungen | `src/errorMessages.js` | Meldungen im Code auf Englisch, die deutsche Fassung steht in `src/locales/errors.de.js` und wird beim Antworten eingesetzt. Ohne Sprachangabe antwortet die API deutsch. Jede neue Meldung braucht einen Eintrag; `test/errorMessages.test.js` prüft das. |
| Sprachen | `src/i18n.js`, `public/js/i18n.js`, `public/js/i18n/admin.js`, `public/js/i18n/locales/` | Belege, PDF, Mail und Portal nach Firmensprache (`companies.locale`), Verwaltung nach Benutzersprache (`users.locale`, ADR-0008). `node scripts/i18n-check.mjs` prüft die Wörterbücher. |
| Englisch im Code | `scripts/language-check/` | Kommentare, Namen, Ausgaben, Logzeilen und Tests sind auf Englisch. `npm run check:language` (Teil von `npm run check`) meldet deutsche Stellen anhand von `german-words.txt`. Was deutsch bleiben muss, steht mit Grund in `exceptions.mjs`: gespeicherte Werte, Texte der Hash-Kette, frühere Befehlsnamen, amtliche Begriffe, Texte für Nutzer. Eine Ausnahme, die nichts mehr trifft, wird ebenfalls gemeldet. |
| Sicherheitsprüfung von Pull Requests | `scripts/security-review/`, `.github/workflows/security-review.yml` | Zwei kostenlose Modelle, die nicht von Anthropic stammen, lesen Änderung und betroffene Dateien; daraus entsteht ein Kommentar mit Hinweisen; die Regeln dafür kommen aus `AGENTS.md`. Der Workflow läuft von `main` aus und führt nichts aus der Änderung aus. Hinweise zu Code außerhalb der Änderung werden nur gezählt. Dateien ohne Antwort werden bis zu 25 Minuten lang nachgeholt. Blockiert nie (ADR-0014). |
| Tutorial | `public/js/tutorial/` (`chapters.js`, `progress.js`, `guide.js`), `public/js/views/tutorial.js`, `GET /api/onboard/progress` | Haken folgen aus den Daten der Firma (ohne Beispieldaten, Kunden nur mit Anschrift, Belege nur mit beschriebener Position und Betrag, „gesendet“ nur nach echtem Mailversand); jeder Schritt nennt Modul und Stufe, ohne dieses Recht ist er gesperrt. Eigene Haken und zuletzt benutztes Kapitel liegen im Browser, je Benutzer und Firma. Die Regeln sind reine Funktionen in `progress.js`, geprüft in `test/tutorialProgress.test.js`. Pflege: [`tutorial.md`](tutorial.md#für-mitwirkende-tutorial-pflegen). |
| Beträge je Steuersatz | `taxGroups()` in `src/utils.js`, `public/js/documentTotals.js` | Netto, Rabattanteil und Steuer je Satz, die Steuer je Satz gerundet (EN 16931, BR-CO-14 und BR-CO-17). `calculateTotals()`, E-Rechnung und Berichte nutzen dieselbe Funktion; das Formular rechnet mit `documentTotals()` nach, `test/documentTotals.test.js` hält beide gleich. Ob ein ganzes Jahr stimmt, prüft der [Musterbetrieb](musterbetrieb.md). |
| Fehlende Angaben vor dem Ausstellen | `src/invoiceDetails.js`, `public/js/invoiceCheck.js`, `public/js/views/documents.js` | Dieselbe reine Funktion auf beiden Seiten nennt, was fehlt. Die Oberfläche fragt vor dem Ausstellen nach, die API nennt es in `missing_details`; abgelehnt wird nichts. `test/invoiceCheck.test.js` hält beide gleich. Übersicht: [Pflichtangaben auf der Rechnung](#pflichtangaben-auf-der-rechnung). |
| Leistungsdatum | `src/serviceDate.js` | `invoices.service_from`/`service_to` (gleich = ein Tag, leer = keine Angabe) und die Regel `recurring_invoices.service_period`. `service_date_legacy` kennzeichnet Rechnungen, die vor dem Feld ausgestellt wurden; ihre E-Rechnung bleibt gleich. |
| Kleinunternehmer | `src/taxMode.js`, `public/js/smallBusiness.js` | `companies.small_business` mit `small_business_from`/`_until`. Neue Belege ohne eigene Steuerart bekommen über `resolveTaxMode()` `tax_mode = 'small_business'`; es zählt das Leistungsende, sonst das Belegdatum. Vorhandene Belege behalten ihre Steuerart. `public/js/smallBusiness.js` entscheidet, wann die Einstellungen vor dem Speichern ohne „Gilt ab“ nachfragen (`test/smallBusinessUi.test.js`). `public/js/invoiceCheck.js` spiegelt den Zeitraum, `test/taxMode.test.js` hält beide gleich. |
| Belege zu Ausgaben | `src/expenseReceipts.js`, `src/expenseDrafts.js`, `public/js/receipts.js` | Die Datei liegt über `archiveOriginal()` im WORM-Archiv, `expense_receipts` verweist auf die Archivversion; Entfernen setzt nur `removed_at`. Der Typ folgt dem Inhalt (PDF, JPEG, PNG, WebP), nie dem Dateinamen. Anhänge aus `/api/attachments` zählen als Beleg mit, liegen aber außerhalb des Archivs. Entwürfe aus dem Postfach stehen in eigenen Tabellen und kommen erst beim Übernehmen ins Archiv, weil jeder an das Postfach schreiben kann; höchstens 200 offene je Firma. |
| EÜR-Übersicht | `src/cashBasis.js`, `src/expensePayment.js` | Zahlungen und Ausgaben eines Kalenderjahrs nach Zahlungsdatum, je Kennzahl der Anlage EÜR. Zeilennummern stehen je Jahr in `FORMS`: Erscheint ein neuer Vordruck, kommt dort ein Eintrag dazu. Teilzahlungen teilt `paymentParts()` im Verhältnis der Rechnung auf, eine Mahngebühr zuletzt (`splitPaid()` in `src/taxReport.js`, auch für die Voranmeldung nach Ist). `expenses.payment_date`/`payment_open` kennen drei Zustände: bezahlt, offen, nicht angegeben (dann zählt das Belegdatum). Schalter: `companies.cash_basis_report`. |
| Umsatzsteuer-Voranmeldung | `src/vatReturn.js`, `src/vatCase.js`, `public/js/vatCase.js` | Kennzahlen des Vordrucks USt 1 A je Monat oder Quartal. `invoiceEntries()` und `expenseEntries()` machen aus jedem Beleg Einträge mit Tag, Kennzahl und Betrag, `buildReturn()` summiert und rundet wie der Vordruck. Welche Kennzahl ein Umsatz ohne Steuer bekommt, folgt aus `revenueKey()` (`src/revenueKey.js`). Soll oder Ist bestimmt der Leistungstag, damit bei einem Wechsel nichts doppelt oder gar nicht zählt. Umsatzsteuer-Bericht (`vatByRate()`) und DATEV-Export bleiben beim Rechnungsdatum; was dadurch anders liegt, nennen `invoicesTaxedElsewhere()` und `creditsTaxedElsewhere()` nach derselben Regel. Ab wann eine Gutschrift auf eine bezahlte Rechnung zählt, rechnet `creditReduction()` (`src/creditReduction.js`). Vordrucke stehen je Jahr in `FORMS`; ab 2028 ändert sich der Vorsteuerabzug aus Rechnungen von Ist-Versteuerern, das Jahr braucht also eine neue Regel. `expenses.vat_case` nennt Ausgaben, bei denen der Empfänger die Steuer schuldet. Schalter: `companies.vat_return_report`. |
| Skonto | `src/cashDiscount.js`, `public/js/cashDiscount.js` | `invoices.cash_discount_percent`/`_days` (Vorgabe aus `companies`), der Abzug steht an der Zahlung (`payments.cash_discount`) und summiert in `invoices.cash_discount_taken`. `payments.amount` bleibt das eingegangene Geld; den offenen Betrag rechnet nur `openAmount()` (`src/utils.js`). `cashDiscounts()` (`src/taxReport.js`) teilt den Abzug je Steuersatz auf, für Umsatzsteuer-Bericht und DATEV nach Zahlungsdatum. Schalter: `companies.cash_discount_enabled`. |
| Altbelege | `src/legacyImport.js`, `src/legacyInvoices.js`, `NOT_LEGACY` in `src/invoiceAmounts.js` | Rechnungen mit `is_legacy` zählen für Saldo, Zahlung und Mahnung, nicht für Umsatz und Steuer. `legacy_paid` steckt in `amount_paid`, ist aber keine Zahlung; Einnahmen deshalb immer aus `payments` rechnen. Import in einer Transaktion mit einem Savepoint je Rechnung, der Trockenlauf rollt sie zurück. `nextNumber()` überspringt Nummern, die ein Altbeleg schon hat. Eine zurückgenommene Übernahme (`cancelled`) gibt ihre Nummer frei (ADR-0018). |
| Kassenbuch | `src/cashBook.js`, `src/routes/cashBook.js`, `public/js/views/cashBook.js` | `cash_entries` ist nur anfügbar (Trigger), jede Zeile steht mit Betrag in der Hash-Kette. `syncPayment()` und `syncExpense()` vergleichen eine Zahlung oder Ausgabe mit ihrem gültigen Eintrag und buchen den Unterschied als Gegenbuchung und neuen Eintrag. Wer Zahlungen oder Ausgaben schreibt, ruft sie in derselben Transaktion auf (`insertPayment()` und `createExpense()` tun es). Reihenfolge der Sperren: Firmenzeile, Archiv, Protokoll. Schalter: `companies.cash_book`, Beginn: `cash_book_start`. ADR-0015. |
| Anlagenverzeichnis | `src/depreciation.js`, `src/assets.js`, `src/routes/assets.js`, `public/js/views/assets.js` | `schedule()` rechnet aus einer Anlage die Beträge aller Jahre, in Cent und ohne Datenbank; Regeln und Quellen stehen im Kopf der Datei. Gespeichert wird nur die Anlage, kein Jahresbetrag. `assertYearsOpen()` vergleicht deshalb vor jedem Schreiben alle Jahre mit dem Stand davor und lehnt Änderungen an ganz gesperrten Jahren ab. `src/cashBasis.js` zieht die Kosten verbundener Anlagen von der Ausgabe ab und setzt Abschreibung, Restbuchwert und Erlös an ihre Stelle. Neue Vordrucke: `FORMS` in `src/cashBasis.js`, `FORM_YEARS` und `FORM_LINES` in `src/assets.js`. Schalter: `companies.asset_register`. ADR-0017. |
| Vorführung | `src/demoMode.js` | Öffentliche Installation ohne Anmeldung (`BELEGBAUM_DEMO_MODE`). `guard()` lehnt vor dem Lesen des Körpers alles Schreibende ab, `prepare()` legt die Beispielfirma an oder verweigert den Start, `/demo` gibt eine Sitzung mit Sprache und Aussehen im Token. GET-Routen dürfen deshalb nichts schreiben. |
| GiroCode | `src/girocode.js`, `drawBankDetails()` in `src/pdf.js` | QR-Code nach EPC069-12 im Rechnungs-PDF. `girocode()` entscheidet, ob er erscheint, und liest IBAN, BIC und Kontoinhaber aus dem Freitext `companies.bank_details`; Betrag ist der offene Rest. Gezeichnet als ein Vektorpfad, damit das PDF/A-3 gültig bleibt. `attachCreditFor()` meldet mit `credited`, dass es eine Gutschrift gibt. Schalter: `companies.girocode`. |
| Listen auf schmalen Schirmen | `labelStackTables` (`public/js/ui.js`), `table.stack` | Unter 900 px wird jede Zeile eine Karte. Neue Listen bekommen `class="stack"` (in einer Karte mit Innenabstand `stack stack-full`), den Titel gibt `<strong>` oder `stack-title`. Eine Summenzeile (`tfoot`) wird zur letzten Karte, `stack-sparse` lässt leere Spalten auch in den übrigen Karten weg. Schmale Zahlentabellen, die man spaltenweise vergleicht (Gewinn und Verlust, EÜR, Umsatzsteuer), bleiben Tabellen. |
| Zahlenfelder | `public/js/numberText.js`, `public/js/numberInput.js` | Geld, Mengen, Sätze und Kurse stehen in `<input ${numeric(wert, { decimals, min, max })}>`, nie in `type="number"`: Wie ein solches Feld Komma und Punkt liest, hängt von der Sprache des Browsers ab. `parseNumber()` liest beide Schreibweisen und meldet Mehrdeutiges mit den möglichen Lesarten. Gelesen wird mit `formToObject()`, `fieldValue()` oder `numberOf()`, gefüllt mit `setNumber()`, vor dem Speichern prüft `checkForm()` oder `checkNumbers()`. Ganze Zahlen wie Tage und Ports bleiben bei `type="number"`. `test/numberFields.test.js` findet Felder, die daran vorbeigehen. |
| Frontend-Sicherheit | `public/js/ui.js` (`html`, `raw`), `scripts/ui-smoke.mjs` | HTML nur über den Template-Tag `html`, der automatisch maskiert. Der UI-Smoke prüft fehlende und doppelte Maskierung. |
| Paginierung | `src/pagination.js` | Antwort `{ data, total, limit, offset }`. Ausnahme `/api/expenses`: `total` ist die Summe, `count` die Anzahl. |
| Fehlerprotokoll | `src/errorHandler.js`, `src/monitoring.js`, `src/sentry.js` | `error_events` gruppiert nach Fingerabdruck; `/api/metrics` im Prometheus-Format; Sentry optional, ohne Körper, Cookies und Mails. |
| Ausfälle melden | `src/failureAlerts.js`, `src/failureAlertTexts.js`, `public/js/views/failureAlerts.js` | Eigener Takt neben dem Scheduler, damit auffällt, wenn dieser steht. Jede Prüfung in `CHECKS` liefert Störung, keine, nicht geprüft oder nichts Neues; `settle()` entscheidet über Mail, Erinnerung und Entwarnung. Der Stand liegt in `failure_alerts` und übersteht Neustarts. Die Störung `mail` endet erst, wenn die Entwarnung zugestellt ist. Neue Prüfung: `KINDS`, `CHECKS`, Texte für Mail und Oberfläche, Tabelle in [`betrieb.md`](betrieb.md#ausfälle-melden). |
| Backup | `src/backup.js`, `src/maintenance.js` | `tar.gz` aus `pg_dump`, Anhängen und Manifest. Wiederherstellung ersetzt die ganze Instanz, im Wartungsmodus, mit Sicherheits-Backup vorab. |
| Sicherung am zweiten Ort | `deploy/offsite.sh`, `src/restoreDrill.js`, `scripts/maintenance.js check-restored` | restic im Container, ein Snapshot je Instanz. Die Probe läuft in eigenem Volume, Netz und Datenbank-Container und hängt nichts von der Instanz ein. Das Ergebnis schreibt das Skript nach `data/backups/offsite-status.json`, `src/failureAlerts.js` liest es. Update und Auszug der Datenbank schließen sich über `.database.lock` aus. |
| Auslastung | `src/http.js` (`exclusive`) | Höchstens zwei Exporte und zwei Importe gleichzeitig; bcrypt gedrosselt. |
| API-Vertrag | `src/openapi.js`, `test/openapi.test.js` | Jeder in `src/server.js` eingehängte Router muss in der Spezifikation stehen, sonst schlägt `npm test` fehl. |

### Pflichtangaben auf der Rechnung

Gelesen am 01.01.2027: [§ 14 Abs. 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html),
[§ 14a UStG](https://www.gesetze-im-internet.de/ustg_1980/__14a.html),
[§ 34a UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__34a.html). „Nennt“ heißt: Oberfläche und API nennen die Lücke beim
Ausstellen, die Rechnung geht trotzdem hinaus. Nicht steuerlich geprüft.

| Angabe | Fundstelle | Was Belegbaum tut |
|---|---|---|
| Name und Anschrift beider Seiten | § 14 Abs. 4 Nr. 1 UStG | Name des Kunden ist Pflichtfeld; nennt fehlenden Firmennamen und fehlende Straße, PLZ oder Ort |
| Steuernummer oder USt-IdNr. | Nr. 2 | nennt, wenn beide fehlen |
| Ausstellungsdatum | Nr. 3 | immer gesetzt |
| Fortlaufende Nummer | Nr. 4 | vergibt der Server, je Firma einmalig |
| Menge und Bezeichnung der Leistung | Nr. 5 | die Oberfläche verlangt eine beschriebene Position, die API nicht |
| Zeitpunkt der Leistung | Nr. 6 | nennt; nicht bei Kleinunternehmern (§ 34a UStDV) und Anzahlungen |
| Entgelt je Steuersatz, vereinbarte Minderungen | Nr. 7 | PDF zeigt bei mehreren Sätzen Netto und Steuer je Satz, dazu Rabatt und Skonto |
| Steuersatz und Betrag oder Hinweis auf die Befreiung | Nr. 8 | Hinweis je Steuerart auf dem PDF; nennt Positionen mit 0 %, wenn kein Text auf der Rechnung einen Grund erkennen lässt („steuerfrei“, „§ 4 …“) |
| Aufbewahrungspflicht des Kunden bei Arbeiten an einem Grundstück | Nr. 9 | **prüft Belegbaum nicht**, der Satz gehört in die Hinweise (Anleitung, Kapitel zu Rechnungen) |
| „Gutschrift“, wenn der Kunde abrechnet | Nr. 10 | nicht vorgesehen; Gutschriften in Belegbaum berichtigen eine eigene Rechnung und nennen sie |
| USt-IdNr. beider Seiten | § 14a Abs. 1 und 3 UStG | nennt bei EU-Lieferungen und bei Reverse-Charge mit Kunden im EU-Ausland |
| Bankverbindung | keine Pflicht | nur die Oberfläche erinnert daran (`missingPaymentDetails()`), nicht bei einem Zahlungsweg im Text (gültige IBAN, PayPal, Barzahlung; „nicht in bar“ zählt nicht) und nicht, wenn der Kunde sie im Kundenportal online bezahlen kann (`online_payment`, ohne Testmodus; der Kunde hat dort schon ein Passwort) |
| „Steuerschuldnerschaft des Leistungsempfängers“ | § 14a Abs. 1 und 5 UStG | steht bei Reverse-Charge auf dem PDF |
| Hinweis auf die Befreiung für Kleinunternehmer | § 34a UStDV | steht auf dem PDF |

## Module

| Modul | Aufgabe |
|---|---|
| `server.js` | Express-App, öffentliche und geschützte Router, Fehlerhandler, SPA-Fallback |
| `db.js` | Pool, Query-Helfer `all/get/run/tx/exec`, Baseline-Schema |
| `auth.js` | Login, Registrierung, JWT, `requireAuth`, `attachRole`, `weakPassword()` |
| `documents.js` | Rechnungen und Angebote: Summen, Nummern, Annahme |
| `stock.js` | Lagerbestand: was ein Beleg gebucht hat und was er zurückgibt |
| `orderDocuments.js`, `orderDocumentRoutes.js` | Auftragsbestätigungen und Lieferscheine: Übernahme aus Angebot oder Rechnung, offene Mengen, Status |
| `archive.js` | Hash-Kette, WORM-Archiv, Verifikation, Audit-Export |
| `utils.js` | `calculateTotals`, `taxGroups`, `nextNumber`, `log()`, `assertPeriodOpen`, Geschäftsdatum |
| `ownership.js` | `assertOwned()`: Firmenzugehörigkeit referenzierter IDs |
| `permissions.js` | Rechte je Modul, `requireModule()`, `req.can()` |
| `dunning.js`, `recurring*.js`, `scheduler.js` | Mahnlauf, wiederkehrende Belege und Ausgaben, Hintergrundjobs. Mails je Firma und Lauf mit Budget (`BELEGBAUM_DUNNING_MAX`, `BELEGBAUM_DUNNING_SECONDS`, Abbruch nach drei Fehlschlägen in Folge); ein manueller Lauf sperrt nur die eigene Firma |
| `importer.js`, `importValues.js` | CSV-Import mit Trockenlauf, Zahlen, Daten und Kunden aus den Zellen lesen |
| `legacyImport.js`, `legacyInvoices.js` | Altbelege aus einem anderen Programm: Import und Regeln danach (ADR-0018) |
| `importFields.js`, `csvTable.js`, `bankStatement.js` | Felder je Importart, Kopfzeile finden und Spalten zuordnen, Kontoauszug als CSV lesen |
| `camt.js`, `bankDuplicates.js`, `bankMatching.js` | Kontoauszug im Format CAMT lesen, schon gespeicherte Umsätze erkennen, Rechnungen mit Begründung vorschlagen |
| `backup.js`, `maintenance.js` | Backup und Wiederherstellung, Wartungsmodus |
| `restoreDrill.js` | Urteil über eine zurückgespielte Sicherung, für `belegbaum-host offsite` |
| `updateProcedure.js` | Update-Prozedur und Instandhaltungsprüfung von Datenbank und Nachweiskette (CLI: `scripts/maintenance.js`) |
| `monitoring.js`, `sentry.js` | Fehlerprotokoll, Metriken, optionale Sentry-Weiterleitung |
| `failureAlerts.js`, `failureAlertTexts.js` | Selbstüberwachung: Störungen an die Instanz-Admins melden |
| `securityHeaders.js`, `securityChecks.js`, `netGuard.js`, `secretBox.js`, `redact.js` | HTTP-Schutz, Startwarnungen, SSRF-Schutz, Verschlüsselung, Schwärzung |
| `integrations/`, `onlinePayments.js`, `gatewayConfig.js`, `payments.js` | Zahlungsanbieter, Bezahlablauf, Anbieterkonfiguration, Zahlungsarten |
| `companyExport.js`, `companyExportPage.js`, `zip.js` | Alle Daten einer Firma als ZIP: liest Archiv, Belege und Datensätze stückweise, dazu Übersichtsseite und Prüfsummen |
| `exports.js`, `zugferd.js`, `einvoiceImport.js`, `expenseEinvoice.js`, `einvoiceInbox.js`, `xml.js` | Exporte und E-Rechnung |
| `expenses.js`, `expenseReceipts.js`, `expenseDrafts.js` | Ausgabe anlegen, Belege, Entwürfe aus dem Postfach |
| `pdf.js`, `pdfService.js`, `mailer.js`, `i18n.js` | PDF, Mail, Übersetzungen |
| `reportBuilder.js`, `taxReport.js`, `datev.js`, `pricing.js`, `pagination.js`, `errorMessages.js`, `openapi.js` | Auswertungen, Preise, Listen, Meldungen, API-Spezifikation |
| `appSessions.js`, `concurrency.js`, `sync.js`, `push.js` | App-Anmeldung, Konfliktprüfung, Abgleich, Push |
| `routes/` | je Ressource ein Router, Übersicht in [`api.md`](api.md) |

Die Oberfläche liegt in `public/js/`: `app.js` (Shell, `NAV`, `ROUTES`, delegierte Klicks über `data-href`), `api.js`,
`ui.js`, `widgets.js` und je Seite eine Datei in `public/js/views/`.

Das Aussehen steht in `public/css/app.css`, gesteuert über Variablen am Dateianfang. Zwei Optiken je Benutzer
(`users.look`, `PUT /api/settings/profile`): „leitsystem“ (Standard, `:root`, in der Oberfläche „Nachtblau“) und „klassisch“
(`:root[data-look="klassisch"]`). `public/js/look.js` setzt `data-look` und merkt sich die Wahl im Browser.
`app.js` ordnet jede Route über die Gruppen von `NAV` einem Bereich zu (`.layout[data-area]`: overview, sales,
finance, work, system); daran hängen die Marken in der Seitenleiste. Symbole kommen aus `icon()` in `ui.js`
(SVG als CSS-Maske), die Schrift Archivo liegt in `public/fonts/`, das Zeichen in
`public/img/belegbaum-mark.svg` (Maske, Farbe `--logo`) und als Kachel für den Browser-Tab in `belegbaum-icon.svg`.
Gestaltungsregeln: `DESIGN.md`, Logo und Tonfall: `docs/marke.md`.

## Datenbank

Das Schema entsteht aus der Baseline und den fortlaufend nummerierten Migrationen ab `0002` in `src/migrations/`.

```sql
SELECT id FROM schema_migrations ORDER BY id;   -- 0001_baseline, 0002_…, …
```

| Gruppe | Tabellen |
|---|---|
| Konten und Firmen | `users`, `companies`, `company_users`, `company_invites`, `sessions`, `revoked_sessions`, `login_throttle`, `app_sessions` |
| Kunden und Produkte | `clients`, `client_groups`, `client_group_prices`, `client_product_prices`, `products`, `vendors` |
| Belege | `invoices`, `invoice_items`, `quotes`, `quote_items`, `recurring_invoices`, `recurring_invoice_items`, `recurring_quotes`, `recurring_quote_items`, `recurring_expenses`, `payments`, `expenses`, `purchase_orders`, `purchase_order_items`, `signatures` |
| Zahlungen und Bank | `bank_transactions`, `exchange_rates`, `payment_attempts`, `company_gateways` |
| Projekte und Zeit | `projects`, `tasks`, `time_entries`, `running_timers` |
| Mahnwesen und Mail | `reminder_levels`, `invoice_reminders`, `email_templates`, `email_log`, `text_snippets` |
| Portal | `portal_login_tokens` |
| E-Rechnung und Auswertungen | `einvoice_inboxes`, `saved_reports` |
| Dateien, Felder, API | `attachments`, `custom_fields`, `api_tokens`, `webhooks`, `webhook_deliveries`, `activity_log` |
| Abgleich und Push | `sync_tombstones`, `sync_resets`, `push_devices`, `push_sent` |
| **GoBD (WORM)** | `audit_chain`, `archive_documents`, `cash_entries`: Trigger `belegbaum_worm_*` verbieten `UPDATE`, `DELETE` und `TRUNCATE` |
| Betrieb | `error_events`, `schema_migrations` |

Das SQL im Code nennt keine Schemanamen. Belegbaum arbeitet deshalb in jedem Schema, das der `search_path` seiner
Datenbankrolle vorgibt (ADR-0009).

## Typische Änderungen

### Neues Feld an einer Ressource

1. Neue Migration `src/migrations/00NN_<name>.js` (siehe unten), zum Beispiel
   `ALTER TABLE clients ADD COLUMN IF NOT EXISTS reference TEXT NOT NULL DEFAULT '';`.
2. Feld in die Feldliste der Route aufnehmen (etwa `FIELDS` in `src/routes/clients.js`).
3. Eingabefeld im View ergänzen (`public/js/views/clients.js`), damit `formToObject` es mitsendet.
4. In `scripts/smoke.sh` oder einem HTTP-Integrationstest prüfen, dass das Feld gespeichert und geliefert wird.

### Neue Migration

```js
module.exports = { id: '00NN_add_xyz', async up(exec) { await exec(`ALTER TABLE … ADD COLUMN IF NOT EXISTS …`); } };
```

Die nächste freie Nummer verwenden, `npm run db:migrate` ausführen. Die Baseline in `src/db.js` bleibt unverändert;
Migrationen sind die Quelle für jede Schemaänderung. Bestehende Installationen erhalten die Migration über die
Update-Prozedur (`npm run db:update`, `belegbaum-host update` oder den Serverstart); sie bricht ab, wenn die Migration
ein Glied von `audit_chain` oder `archive_documents` verändert. Gegenprobe vor dem Commit: eine Datenbank mit dem
vorherigen Stand anlegen und `npm run db:update` ausführen.

### Neue API-Route

1. `src/routes/<name>.js` als Express-Router anlegen.
2. In `src/server.js` am geschützten Router einhängen, mit passendem `requireModule()`.
3. Pfade in `src/openapi.js` beschreiben, sonst schlägt `test/openapi.test.js` fehl.
4. IDs aus dem Körper mit `assertOwned()` prüfen; jede Abfrage filtert auf `company_id`.
5. Fehlermeldungen im Code auf Englisch schreiben und die deutsche Fassung in `src/locales/errors.de.js` eintragen.
6. Einen HTTP-Integrationstest in `test/integration/` und einen Block in `scripts/smoke.sh` ergänzen.

### Neue Seite in der Oberfläche

1. View in `public/js/views/` anlegen und exportieren.
2. In `public/js/app.js` in `NAV` und `ROUTES` eintragen; feste Pfade (`/invoices/new`) vor Parametern
   (`/invoices/:id`).
3. Route in `scripts/ui-smoke.mjs` aufnehmen, `npm run test:ui`.

### GoBD-relevante Änderung

- Nach jeder Belegänderung `archive.archiveDocument()`, beim Löschen `archive.archiveDeletion()`.
- Aktionen über `log()` protokollieren; es schreibt Protokoll und Kettenglied in einem Schritt.
- `GET /api/audit/verify?deep=1` muss danach `ok: true` liefern.
- Bei neuen Belegarten oder Abläufen die Vorlage [`GoBD-Verfahrensdokumentation.md`](GoBD-Verfahrensdokumentation.md)
  ergänzen.

### Übersetzungen

- Belege, PDF, Mail: `src/i18n.js` (DE und EN), im PDF über `tr('key')`.
- Kunden-Mails: Standardvorlagen in `src/mailer.js` (`DEFAULT_TEMPLATES`, `DEFAULT_TEMPLATES_EN`), gewählt nach
  `companies.locale`, Beträge und Daten wie im PDF. Konto- und Team-Mails (`src/accountVerify.js`, `src/teamInvites.js`, `src/passwordReset.js`)
  folgen der Oberflächensprache der Anfrage (`errorLocale`). Gleichlauf der Platzhalter prüft `test/mailer.test.js`.
- Portal und öffentliche Seiten: `public/js/i18n.js`, im View `t('key')`.
- Verwaltung: `public/js/i18n/locales/<view>.js`, im View `at('<view>.…')`. Danach `node scripts/i18n-check.mjs` und
  `BELEGBAUM_UI_LOCALE=en npm run test:ui`.

### Neuer Zahlungsanbieter

1. Modul `src/integrations/<id>.js` mit `{ id, label, methods, defaultMethods, configFields, isConfigured(cfg),
   createCheckout?, confirmReturn?, parseWebhook?, testConnection? }`.
2. In `src/integrations/index.js` registrieren.
3. Ablauf, Rückkehr und Webhook laufen über `src/onlinePayments.js` und `src/routes/pay.js`, die Konfiguration über
   `src/routes/gateways.js`.
4. Tests in `test/integrations.test.js` und mit Fake-Treiber in `test/integration/http-pay.integration.test.js`
   (Signatur, Idempotenz, Rückkehr, Abbruch).
5. Zugangsdaten nur über `src/gatewayConfig.js` und `src/secretBox.js` speichern.

### Liste mit Seiten

`parsePagination(req.query)` und `fetchPage()` aus `src/pagination.js` verwenden (Muster: `src/routes/invoices.js`);
in der Oberfläche `state.limit/offset` wie in `public/js/views/documents.js`.

## Fallstricke

- Fremde IDs: `WHERE id=? AND company_id=?` schützt nur den Hauptdatensatz. IDs im Körper (etwa `client_id` einer
  neuen Rechnung) brauchen `assertOwned()`.
- Nummernkreise nur über `nextNumber(company, kind, t)`.
- `status` und `effective_status` unterscheiden: `effective_status` leitet der Server aus Zahlungen und Fälligkeit ab.
- Beträge bleiben in Belegwährung, der Kurs steht als `exchange_rate` am Beleg. Eine Gutschrift
  übernimmt den Kurs ihrer Rechnung. Bei Ausgaben steht der abgebuchte Betrag in `base_amount`. Wer summiert, rechnet über
  `src/companyCurrency.js` um und nennt mit `withoutRate()`, was mangels Kurs fehlt; ein Kurs von 1 in Fremdwährung heißt „fehlt“.
- Gutschriften stehen mit positiven Beträgen in der Datenbank. Summen über Rechnungen nehmen Vorzeichen und Filter aus
  `src/invoiceAmounts.js`, sonst zählt eine Gutschrift zum Umsatz dazu. Einnahmen je Monat kommen aus
  `receiptsByMonth()` (nach Zahlungsdatum), nie aus `paid_at`. Was der Kunde für
  eine Rechnung noch schuldet (Mahnung, Erinnerung, Push, Bezahlen im Portal), ist `PAYABLE`, nicht `balance`.
- CSS-IDs beginnen mit einem Buchstaben (`#2fa-box` wirft in `querySelector`).
- Portal-Kunden nie allein über die E-Mail auflösen: Dieselbe Adresse kann in mehreren Firmen vorkommen.
- Sammelaktionen (`/api/invoices/bulk`, `/api/quotes/bulk`) verarbeiten jeden Beleg einzeln und melden Fehler je Beleg
  in `items[]`.
- Das Frontend hat keinen Build-Schritt; nach Änderungen hart neu laden.

## Fehlersuche

| Symptom | Ursache | Lösung |
|---|---|---|
| HTTP 423 bei Beleg, Zahlung oder Ausgabe | Periodensperre | Gewollt. Stichtag prüfen; ein späteres Sperrdatum geht immer, früher nur als Eigentümer binnen 24 h. |
| Nur „Interner Serverfehler“ mit `request_id` | 5xx werden maskiert | *Einstellungen → System & Fehler* (Instanz-Admin) oder das Log nach der `request_id` durchsuchen. |
| `ERROR: … belegbaum_worm_…` | `UPDATE`/`DELETE`/`TRUNCATE` auf den WORM-Tabellen | Verboten. Ursache beheben und neu buchen; Reset der Demo-Daten nur mit `node src/seed.js --force`, und nur in einer reinen Demo-Datenbank außerhalb der Produktion. |
| Server startet in Produktion nicht | `BELEGBAUM_SECRET` fehlt, ist zu kurz oder ein Beispielwert | `openssl rand -hex 32` setzen, siehe [`betrieb.md`](betrieb.md#belegbaum_secret). |
| 2FA oder gespeicherte Zugangsdaten nach Secret-Wechsel unlesbar | Mit altem Schlüssel verschlüsselt | Altes Secret zurück oder 2FA mit `node scripts/reset-2fa.js <email>` zurücksetzen und Zugangsdaten neu eintragen. |
| Webhook, SMTP oder IMAP: „internes Ziel“ | SSRF-Schutz | Ziel per `BELEGBAUM_OUTBOUND_ALLOW` freigeben. |
| Firmenlogo fehlt im PDF | Logo als URL oder Pfad hinterlegt | Logo in den Einstellungen neu hochladen (nur PNG/JPEG). |
| Zahlungs-Rückkehr oder Webhook ohne Adresse | `BELEGBAUM_PUBLIC_URL` fehlt oder ist kein HTTPS | Feste HTTPS-Adresse setzen. |
| CSP-Verstöße in der Browser-Konsole | Inline-Skript oder `onclick` ergänzt | `data-href`/`data-stop` bzw. `html`-Tag verwenden; jsdom erkennt CSP-Verstöße nicht, im Browser prüfen. |
| 403 „Anfrage von einer fremden Website abgelehnt“ | CSRF-Schutz | Gleicher Ursprung oder API-Token; `BELEGBAUM_PUBLIC_URL` setzen. |
| 415 bei schreibender Anfrage | kein JSON- oder Multipart-Körper | `Content-Type: application/json` senden. |
| 409 mit `code: 'conflict'` | Datensatz wurde inzwischen geändert | `current` aus der Antwort übernehmen und erneut speichern. |
| `npm test` meldet OpenAPI-Fehler | neuer Router nicht in `src/openapi.js` | Router dokumentieren. |
| XRechnung ungültig | Pflichtangaben fehlen | `GET /api/invoices/:id/xrechnung/check`; nach Code-Änderungen `npm run validate:einvoice`. |
| E-Rechnung wird abgewiesen | Dublette (409), Periodensperre, defektes Format | Hinweise prüfen; Fehlschläge stehen im Postfach-Tab, das Original im Archiv. |
| Login bleibt gesperrt, auch nach Neustart | Sperre in `login_throttle` | `DELETE FROM login_throttle;` und Server neu starten. |
| Parameterfehler bei `t.query` oder `= ANY(?)` | Array-Regel der Helfer | `t.query(sql, [a, b])` bzw. `db.all(sql, [ids])`. |
| `/api/expenses`: `total` passt nicht zur Zeilenzahl | `total` ist dort die Summe | Anzahl aus `count` lesen. |
| Portal-Login antwortet `choose` | gleiche Kunden-Mail in mehreren Firmen | `client_id` mitsenden. |
| TOTP-Code beim zweiten Mal abgelehnt | Codes gelten einmal | Nächsten Code abwarten. |
| Magic-Link „ungültig“, obwohl frisch | Mail-Scanner hat ihn per GET geöffnet | Neuen Link anfordern; eingelöst wird nur per POST. |
| Öffentliches PDF zeigt alte Firmendaten | 60-Sekunden-Cache für öffentliche PDFs | Bis zu 60 s warten; Belegänderungen erneuern sofort. |
| E-Mail im Protokoll „nicht gesendet“ (`simulated`) | kein Firmen-SMTP | *Einstellungen → E-Mail* einrichten. |
| Server startet nicht: „Update procedure aborted“ | Beim Start standen Migrationen aus, die Prüfung hat einen Befund | `npm run db:check`; Exit-Codes und Rückweg in [`betrieb.md`](betrieb.md#updates). |
| Backup oder Wiederherstellung scheitert an `pg_dump`/`pg_restore` | Werkzeugversion passt nicht zur Server-Hauptversion | Client in der Hauptversion des Servers installieren oder `BELEGBAUM_PG_DUMP`/`BELEGBAUM_PG_RESTORE` setzen. |
| Integrationstests teilen sich eine Datenbank oder hängen | Kopien fehlen oder Pool bleibt offen | `npm run test:integration` verwenden; Testdateien ohne `startApp()` schließen den Pool mit `test.after(() => db.pool.end())`. |
