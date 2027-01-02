# Betrieb

Anleitung für den Betrieb einer eigenen Belegbaum-Instanz: Checkliste, Reverse-Proxy, Datenbank, Container, Secret,
Zugang, Überwachung, E-Rechnung, Umgebungsvariablen, Datensicherung, Updates und Grenzen. Aufbau und Fehlersuche stehen
in [`architektur.md`](architektur.md).

Belegbaum ist nicht im produktiven Dauereinsatz erprobt. Wer es produktiv nutzt, prüft die Einstellungen selbst und
klärt die steuerlichen Fragen mit der eigenen Steuerberatung (siehe [README](../README.md#rechtlicher-hinweis)).

## Checkliste vor dem Produktivstart

| Punkt | Einstellung oder Maßnahme |
|---|---|
| Starkes Secret | `BELEGBAUM_SECRET` = Zufallswert mit mindestens 32 Zeichen (`openssl rand -hex 32`), sicher aufbewahren, danach nicht mehr ändern ([Abschnitt](#belegbaum_secret)) |
| HTTPS | Reverse-Proxy mit TLS davor, `NODE_ENV=production`, `BELEGBAUM_TRUST_PROXY=1`, `BELEGBAUM_PUBLIC_URL=https://…` |
| Datenbank | nicht öffentlich erreichbar, starkes Passwort, eingeschränkte App-Rolle ([Abschnitt](#datenbank)) |
| Container | läuft automatisch als Benutzer `node` |
| Registrierung | `BELEGBAUM_REGISTRATION=closed`, sobald alle Konten angelegt sind |
| Instanz-Admin | `BELEGBAUM_ADMIN_EMAILS` nur mit bereits registrierten Adressen |
| Zahlungsanbieter | `BELEGBAUM_SANDBOX_ONLY=1`, solange Stripe und PayPal nur getestet werden ([`zahlungen.md`](zahlungen.md)) |
| Ausgehende Verbindungen | interne Ziele (etwa ein SMTP-Relay) nur per `BELEGBAUM_OUTBOUND_ALLOW`; zusätzlich eine Egress-Firewall |
| Backups | automatisch (`BELEGBAUM_BACKUP_INTERVAL_H`) und zusätzlich verschlüsselt an einem anderen Ort (mit `belegbaum-host`: [`offsite setup`](selbst-hosten.md#sicherung-an-einen-zweiten-ort)); `pg_dump`/`pg_restore` passend zur Hauptversion des Datenbankservers |
| Ausfälle | `BELEGBAUM_SMTP_HOST` setzen, damit Belegbaum Störungen per Mail meldet, und von außen `GET /api/health/alerts` abfragen ([Abschnitt](#ausfälle-melden)) |
| Startwarnungen | Server-Log nach dem Start prüfen: Zeilen mit ⚠ nennen riskante Einstellungen samt Abhilfe |

## Start

Lokal:

```bash
npm install
npm run db:migrate     # läuft auch beim Serverstart
npm run seed           # optional: Demo-Daten
npm start              # Port 3000 (PORT)
```

`npm run restart` startet einen lokal laufenden Server neu und schreibt das Log nach `/tmp/belegbaum.log`. Bei
`SIGTERM`/`SIGINT` fährt der Server geordnet herunter (Scheduler, HTTP, Datenbank-Pool). Eine systemd-Unit liegt nicht
bei; Docker Compose ist der vorgesehene Weg.

Docker Compose (`docker-compose.yml`):

- `db`: `postgres:16-alpine`, Volume `belegbaum-pgdata`, Healthcheck `pg_isready`, ohne Port nach außen.
- `belegbaum`: Image aus dem `Dockerfile` (`node:22-bookworm-slim` mit `postgresql-client-16` und `-17`; die Sicherung nutzt das Werkzeug der Server-Hauptversion), Port nur auf
  `127.0.0.1:3000` (`BELEGBAUM_BIND=0.0.0.0` für direkten Zugriff, anderer Host-Port mit `BELEGBAUM_HOST_PORT`),
  Volume `belegbaum-data` unter `/app/data`.
- Compose stellt den Volume-Namen den Projektnamen voran (Standard: Name des Ordners). Aus einem Ordner `belegbaum`
  heißen sie `belegbaum_belegbaum-pgdata` und `belegbaum_belegbaum-data` (`docker volume ls`).
- `scripts/docker-start.sh` übergibt `/app/data` an den Benutzer `node` und startet die Anwendung dann ohne
  root-Rechte. Ältere Volumes mit root-Dateien werden dabei einmalig umgestellt.
- Wer den Container selbst mit `user:` startet, sorgt für ein schreibbares `/app/data`:
  `docker compose run --rm --user root belegbaum chown -R node:node /app/data`.
- Das Image installiert Abhängigkeiten mit `npm ci` exakt nach `package-lock.json`.
- `docker compose up -d` lädt das fertige Image der neuesten Version (`ghcr.io/datlippi/belegbaum:latest`, für amd64 und
  arm64). Eine feste Version stellst du mit `BELEGBAUM_IMAGE=ghcr.io/datlippi/belegbaum:<version>` in der `.env` ein. Mit
  `--build` baut Compose stattdessen aus dem Ordner, zum Beispiel für den Stand von `main`.
- `.github/workflows/image.yml` baut das Image bei jedem Versions-Tag (`v…`), startet es auf einem leeren System und
  veröffentlicht es erst danach. `.github/workflows/install.yml` prüft beide Installationswege
  und die Vorlagen für Synology, Unraid und Coolify ([`nas-coolify.md`](nas-coolify.md)), diese nur mit gewöhnlichem Docker.

## Reverse-Proxy, TLS, HSTS

Belegbaum spricht selbst nur HTTP. TLS übernimmt ein Reverse-Proxy, zum Beispiel Caddy:

```
belegbaum.example.org {
  reverse_proxy 127.0.0.1:3000
}
```

oder nginx (Auszug):

```
server {
  listen 443 ssl http2;
  server_name belegbaum.example.org;
  # ssl_certificate … / ssl_certificate_key …
  client_max_body_size 20m;   # Anhänge bis 15 MB, Backup-Upload
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

- `BELEGBAUM_TRUST_PROXY=1` setzen, damit Belegbaum `X-Forwarded-For` und `X-Forwarded-Proto` übernimmt. Erst dann
  zählen die Rate-Limits je echter IP und Belegbaum sendet HSTS. Ohne Proxy bleibt der Wert aus, sonst lassen sich
  IP-Adressen fälschen.
- Nur den Proxy (443/80) nach außen öffnen; App-Port und PostgreSQL bleiben intern.
- In Produktion tragen die Sitzungs-Cookies das Präfix `__Host-` und das `Secure`-Flag. Über reines HTTP ist dann keine
  Anmeldung möglich, außer am Server selbst über `http://localhost`. Die Anmeldeseite sagt das und sperrt das Formular.
- Content-Security-Policy, Clickjacking-Schutz und CSRF-Prüfung sind eingebaut. Notausgänge nur zur Fehlersuche:
  `BELEGBAUM_CSP=report-only`, `BELEGBAUM_CSRF=off`.

## Datenbank

- **Nicht veröffentlichen:** Der Datenbank-Container hat kein `ports:`. Außerhalb von Docker PostgreSQL an `localhost`
  binden.
- **Eingeschränkte App-Rolle:** Die Rolle aus `POSTGRES_USER` ist im offiziellen Postgres-Image Superuser. Ein Restore
  spielt per `pg_restore`/`psql` SQL ein; mit Superuser-Rechten hätte ein manipuliertes Backup Zugriff auf den ganzen
  Datenbankserver (etwa über `COPY … TO PROGRAM`). `scripts/db-app-role.sql` legt eine Rolle ohne Sonderrechte an und
  überträgt ihr Datenbank, Schema und alle Objekte. Migrationen, Seed-Reset, Backup und Restore laufen danach
  unverändert. **`deploy/belegbaum-host` erledigt das selbst:** bei `new`, vor jedem `update` (bestehende Instanzen
  werden dabei umgestellt) und nach `rollback`. Rolle und Passwort stehen als `PGUSER_APP`/`PGPASSWORD_APP` in
  `instanz.env`; `PGPASSWORD` dort bleibt der Superuser für Sicherung und Rückweg und erreicht den App-Container nicht.
  **Docker Compose (`docker-compose.yml`)** legt die Rolle beim ersten Start auf leerem Volume an
  (`scripts/docker-db-init.sh`), wenn `PGPASSWORD_APP` in der `.env` steht; `scripts/docker-start.sh` verbindet die
  Anwendung dann als `PGUSER_APP` (Standard `belegbaum_app`). Ein Volume von vor dieser Umstellung stellt man einmal
  von Hand um:

  ```bash
  # 1. Passwort in die .env schreiben
  echo "PGPASSWORD_APP=$(openssl rand -hex 24)" >> .env
  # 2. Rolle anlegen und Objekte übertragen (als bisheriger Superuser), Passwort aus der .env
  docker compose exec -T db psql -U belegbaum -d belegbaum -v app_role=belegbaum_app \
    -v app_password="$(sed -n 's/^PGPASSWORD_APP=//p' .env)" < scripts/db-app-role.sql
  # 3. Anwendung neu starten, sie verbindet sich danach als belegbaum_app
  docker compose up -d
  ```

  Ohne Docker: `psql -v app_role=… -v app_password=… -d belegbaum -f scripts/db-app-role.sql`. Das Skript ist
  wiederholbar, etwa nach einem Restore.
- **Eigenes Schema:** Das SQL nennt keine Schemanamen. Soll Belegbaum in einem eigenen Schema einer bestehenden
  Datenbank laufen, bekommt seine Rolle dieses Schema als `search_path` (ADR-0009).

## `BELEGBAUM_SECRET`

Aus `BELEGBAUM_SECRET` werden die Signatur der Sitzungen und der Schlüssel für gespeicherte Zugangsdaten abgeleitet:
2FA-Secrets, SMTP- und IMAP-Passwörter, Zahlungsanbieter-Schlüssel (AES-256-GCM).

- Mit `NODE_ENV=production` startet der Server nur mit einem Secret aus mindestens 32 Zeichen, das kein Beispielwert
  ist.
- **Nicht wechseln.** Nach einem Wechsel enden alle Sitzungen, und die gespeicherten Zugangsdaten sind nicht mehr
  lesbar (der Start warnt mit Liste).
- Ist ein Wechsel unvermeidbar, weil das Secret bekannt geworden ist:
  1. Neues Secret setzen und neu starten.
  2. 2FA der Betroffenen mit `node scripts/reset-2fa.js <email>` zurücksetzen (im Container:
     `docker compose exec belegbaum node scripts/reset-2fa.js <email>`).
  3. SMTP-Passwort unter *Einstellungen → E-Mail*, Postfach-Zugang und Anbieter-Schlüssel neu eintragen.
  4. Portal-Kunden mit 2FA über *Kunde → Portal → 2FA zurücksetzen* entsperren.
- Backups enthalten die Werte verschlüsselt: Ein Restore auf einer anderen Instanz braucht dasselbe Secret.

## Zugang und Rechte

- Selbstregistrierung schließen (`BELEGBAUM_REGISTRATION=closed`) und Konten über *Einstellungen → Team* einladen.
- Instanzweite Funktionen (Backups, Restore, Fehlerprotokoll) haben nur Instanz-Admins, nie API-Tokens.
- API-Tokens handeln mit der Rolle ihres Erstellers, auf Wunsch enger (nur lesen oder je Modul). Konto-Aktionen
  (Passwort, E-Mail, 2FA, neue Tokens) sind per Token gesperrt. Ungenutzte Tokens löschen.
- 2FA für alle Konten mit Admin- oder Eigentümerrechten empfehlen.
- Passkeys brauchen `BELEGBAUM_PUBLIC_URL` mit HTTPS und einem Hostnamen (keine IP-Adresse) sowie ein Zertifikat, dem der Browser
  vertraut. Sie gelten nur für diese Adresse: Nach einem Umzug auf eine andere legt jeder seine Passkeys neu an, das Passwort gilt
  weiter. Kommt jemand nach einem Geräteverlust nicht mehr hinein, setzt `node scripts/reset-2fa.js <email> --passkeys` die 2FA
  zurück, entfernt alle Passkeys des Kontos und beendet seine Sitzungen (ADR-0016).
- Login-Sperren (Standard 5 Fehlversuche, dann 15 Minuten) zählen für Verwaltung und Kundenportal getrennt je E-Mail und IP, bei Passkeys und Links je
  Passkey oder Link und IP, bei 2FA-Codes je Konto. Sie stehen zusätzlich in `login_throttle`
  (nur SHA-256-Schlüssel) und gelten über Neustarts und Instanzen hinweg. Alle Sperren aufheben:
  `DELETE FROM login_throttle;` und den Server neu starten.

## Systemmails der Instanz

Mit `BELEGBAUM_SMTP_HOST` hat die Instanz einen eigenen Mailserver des Betreibers. Darüber gehen:

| Mail | Wann |
|---|---|
| Bestätigung der E-Mail-Adresse | Registrierung und Wechsel der Profiladresse (Mail-Bestätigung ist mit `_HOST` an) |
| Team-Einladung | mit Mail-Bestätigung immer bei neuen Adressen; sonst, wenn der Mailversand der Firma sie nicht zugestellt hat: keiner eingerichtet, Fehler oder Offline-Betrieb |
| Passwort vergessen | Link `#/password-reset/<token>` (60 Minuten, einmal) und danach ein Hinweis, dass das Passwort geändert wurde |
| Feedback | bei `BELEGBAUM_FEEDBACK=internal` und `BELEGBAUM_FEEDBACK_MAIL` |
| Störung, Erinnerung, Entwarnung | an die Instanz-Admins, siehe [Ausfälle melden](#ausfälle-melden) |

`BELEGBAUM_OFFLINE=1` sperrt nur den Mailversand der Firmen, IMAP, Zahlungen, Push und Webhooks; Systemmails gehen
weiter raus. Ohne `_HOST` stehen Systemmails nur im Log (Entwicklung), und „Passwort vergessen“ ist aus: Die Anmeldung
zeigt den Link nicht (`GET /api/instance` meldet `password_reset: false`), der Endpunkt antwortet 404. Dasselbe gilt
in Produktion ohne gültige HTTPS-Adresse in `BELEGBAUM_PUBLIC_URL`: Links in Systemmails bauen nur auf ihr auf, nie auf
dem Host-Header der Anfrage, damit ein gefälschter Host keinen Reset-Link auf eine fremde Domain lenkt.

Typischer Mailserver mit Anmeldung über STARTTLS auf Port 587:

```bash
BELEGBAUM_SMTP_HOST=mail.example.org
BELEGBAUM_SMTP_PORT=587        # Standard; STARTTLS handelt der Server aus
BELEGBAUM_SMTP_SECURE=0        # 1 nur für TLS ab Verbindungsbeginn (Port 465)
BELEGBAUM_SMTP_USER=belegbaum@example.org
BELEGBAUM_SMTP_PASS=…          # aus dem Tresor, nie ins Repository
BELEGBAUM_SMTP_FROM=belegbaum@example.org
BELEGBAUM_PUBLIC_URL=https://belegbaum.example.org   # Grundlage der Links in den Mails
```

Mit Docker Compose stehen diese Zeilen in der `.env`, danach `docker compose up -d`. Enthält das Passwort Zeichen wie `$`
oder `#`, setze es in einfache Anführungszeichen: `BELEGBAUM_SMTP_PASS='a$b#c'`. Sonst kommt es verstümmelt an. Bis
Version 0.15.0 reichte `docker-compose.yml` die Mail-Einstellungen nicht weiter; dafür brauchst du die neue Fassung der Datei.

Ist der Benutzername keine E-Mail-Adresse, trage `BELEGBAUM_SMTP_FROM` ein; fehlt es, warnt der Serverstart. Kommt eine Mail nicht
an, steht der Grund im Log in einer Zeile mit `"type":"system-mail"`.

Passwort vergessen antwortet für bekannte und unbekannte Adressen gleich und schickt je Adresse höchstens drei Mails
je Stunde (je IP 20 Anforderungen). Nach dem Setzen enden alle Sitzungen des Kontos; eine eingerichtete
Zwei-Faktor-Anmeldung bleibt und wird beim nächsten Login verlangt. Die Aktion steht als `password_reset` im
Protokoll jeder Firma, in der das Konto Mitglied ist.

## Rückmeldungen lesen

Was jemand über *Hilfe → Feedback* schreibt, landet in der Datenbank dieser Installation. Das Belegbaum-Projekt bekommt es
nicht; der Dialog sagt das und verlinkt für Fehler im Programm die öffentlichen Meldungen auf GitHub. Der Link überträgt keine
Daten aus der Installation.

- **Per Mail:** `BELEGBAUM_FEEDBACK_MAIL` und der Mailserver aus dem Abschnitt darüber.
- **Mit Docker Compose nachsehen** (Standardnamen der Datenbank):

  ```bash
  docker compose exec db psql -U belegbaum -d belegbaum \
    -c "SELECT created_at, kind, page, message FROM feedback ORDER BY created_at DESC LIMIT 50"
  ```

- **Mit `belegbaum-host`:** `deploy/belegbaum-host feedback`.

`BELEGBAUM_FEEDBACK_NAME` nennt im Dialog, wer die Nachrichten liest, etwa `Muster GmbH, IT`.

## Überwachung und Logs

| Endpunkt | Zugang | Zweck |
|---|---|---|
| `GET /api/health` | öffentlich | Liveness |
| `GET /api/ready` | öffentlich | Readiness mit Datenbankprüfung |
| `GET /api/health/alerts` | Bearer `BELEGBAUM_METRICS_TOKEN` (ohne Token 404) | 200 ohne Störung, sonst 503 ([Ausfälle melden](#ausfälle-melden)) |
| `GET /api/metrics` | Bearer `BELEGBAUM_METRICS_TOKEN` (ohne Token 404) | Prometheus-Metriken, auch im Wartungsmodus |
| `GET /api/openapi.json`, `/docs` | in Produktion nur angemeldet (`BELEGBAUM_PUBLIC_API_DOCS`) | API-Spezifikation |
| `GET /api/audit/verify?deep=1` | Modul `audit` | Integrität von Hash-Kette und Archiv |
| `GET /api/monitoring/status` | Instanz-Admin | Scheduler, Backups, Fehler, Datenbank |

- Das Log ist JSON auf stdout, eine Zeile je Anfrage mit `X-Request-Id`; Tokens in URLs sind maskiert. Eine eigene
  Rotation gibt es nicht; im Container übernimmt das Docker bzw. journald.
- Serverfehler erscheinen gruppiert unter *Einstellungen → System & Fehler* (Instanz-Admin) bzw.
  `GET /api/monitoring/errors`; optional zusätzlich an Sentry (`SENTRY_DSN`).
- Das GoBD-Archiv wächst nur: Jede Belegversion enthält ihr PDF, empfangene E-Rechnungen und Belege zu Ausgaben liegen als Original darin
  (Upload bis 15 MB). Speicher und Backups entsprechend bemessen.

## Ausfälle melden

Belegbaum prüft sich alle zehn Minuten selbst. Findet es eine Störung, bekommen die Instanz-Admins (`BELEGBAUM_ADMIN_EMAILS`, sonst das erste
Konto) eine Mail über den [Mailserver der Instanz](#systemmails-der-instanz).

| Störung | Wird gemeldet, wenn |
|---|---|
| Datensicherung | die letzte Sicherung gescheitert ist oder die neueste mehr als das Anderthalbfache von `BELEGBAUM_BACKUP_INTERVAL_H` alt ist (bei 24 Stunden also 36). Nach einem Start hat Belegbaum eine Stunde Zeit, sie nachzuholen |
| Hintergrundjobs | drei Läufe in Folge ausgefallen sind, mindestens aber eine Stunde lang keiner fertig wurde |
| Speicherplatz | der Datenträger mit Anhängen oder Sicherungen zu mehr als 80 % belegt ist (`BELEGBAUM_ALERT_DISK_PERCENT`), noch einmal ab 95 % |
| Hash-Kette | die tägliche Prüfung von Kette und Belegarchiv einen Fehler findet. Sie liest nur und repariert nichts. Eine mit `--known-chain-fault` bestätigte Störung meldet sie nicht noch einmal |
| Mailserver der Instanz | er zweimal in Folge nicht antwortet, die Anmeldung ablehnt oder Mails nicht annimmt. Geprüft wird stündlich |
| Mailversand einer Firma | ihre letzten drei Mails am Mailserver gescheitert sind. Falsche Empfängeradressen zählen nicht. Vorbei ist die Störung erst, wenn wieder eine Mail hinausgeht |
| Sicherung am zweiten Ort | sie gescheitert ist, der Schlüssel nicht passt oder seit mehr als zwei Tagen keine angekommen ist. Nur wenn sie mit [`belegbaum-host offsite`](selbst-hosten.md#sicherung-an-einen-zweiten-ort) eingerichtet ist |
| Rückspielprobe | sich die Sicherung am zweiten Ort nicht fehlerfrei zurückspielen ließ oder seit mehr als neun Tagen keine Probe gelungen ist |

Scheitert eine Prüfung selbst dreimal in Folge, gilt auch das als Störung. Je Störung kommt eine Mail, nach einer Woche eine Erinnerung, danach alle 30 Tage eine, und am Ende eine Entwarnung. In den Mails stehen
keine Namen von Firmen oder Kunden, keine Fehlertexte und keine Zugangsdaten; eine Firma erscheint nur mit ihrer Nummer. Den Stand aller Prüfungen
zeigt *Einstellungen → System & Fehler*, offene Störungen stehen für Instanz-Admins auch auf dem Dashboard. `BELEGBAUM_ALERTS=0` schaltet
die Prüfungen ab.

**Was Belegbaum nicht selbst melden kann**

- Steht der Prozess, der Server oder die Datenbank, kommt keine Mail.
- Ist der Mailserver der Instanz gestört oder keiner eingerichtet, stehen Störungen nur in der Oberfläche, im Log (`"type":"failure-alert"`)
  und in der Abfrage von außen. Sobald er wieder Mails annimmt, holt Belegbaum die offenen Meldungen nach.
- Mails, die ein Mailserver annimmt und später zurückschickt, sieht Belegbaum nicht.
- Liegt die Datenbank auf einem anderen Datenträger als Anhänge und Sicherungen, bleibt dessen Füllstand unbemerkt.
- Die tägliche Prüfung vergleicht die archivierten PDF-Dateien nicht mit ihrer Prüfsumme. Das macht `npm run db:check`.
- Ob sich eine Sicherung zurückspielen lässt und ob es eine Kopie an einem anderen Ort gibt, prüft nur `belegbaum-host offsite`. Ohne das meldet
  Belegbaum auch nicht, dass der zweite Ort fehlt.
- Ohne automatische Sicherungen (`BELEGBAUM_BACKUP_INTERVAL_H=0`) wird auch ihr Fehlen nicht gemeldet.
- Mit `BELEGBAUM_SCHEDULER=0` prüft sich der Prozess nicht.

**Überwachung von außen**

Frag deshalb von einem anderen Rechner aus regelmäßig ab, ob alles in Ordnung ist. Setze dafür `BELEGBAUM_METRICS_TOKEN` (mindestens 16 Zeichen):

```bash
curl -fsS -H "Authorization: Bearer $BELEGBAUM_METRICS_TOKEN" https://belegbaum.example.org/api/health/alerts
```

Die Antwort ist nur dann 200, wenn die Prüfungen laufen und keine Störung offen ist. Sonst kommt 503 mit `status` (`fault`, `stale`: die Prüfungen
stehen, `off`: abgeschaltet, `unavailable`: keine Datenbank) und den Störungen in `faults`. Keine Antwort heißt, dass der Server steht. Jedes
Überwachungsprogramm, das eine Adresse mit eigenem Header abfragt, kann das. Während einer Wiederherstellung ist die Antwort ebenfalls 503.
Für Prometheus gibt es `belegbaum_failure_alert{kind="…"}` unter `/api/metrics`.

Nimm diese Abfrage nicht als Healthcheck des Containers: Eine volle Platte wird durch einen Neustart nicht leerer. Dafür ist `/api/health` da.

## E-Rechnung

- **Ausstellen:** XRechnung (XML) gibt es immer, ZUGFeRD-PDFs bei neuen Firmen von Anfang an, bei älteren nach dem Einschalten unter
  *Einstellungen → Firma → E-Rechnung*. Vorher die Stammdaten ergänzen (Firma: E-Mail, Telefon, Anschrift, USt-IdNr. oder Steuernummer, IBAN;
  Kunden: E-Mail, Anschrift, bei öffentlichen Auftraggebern die Leitweg-ID). Die Rechnungsansicht nennt fehlende
  Angaben, `GET /api/invoices/:id/xrechnung/check` ebenso.
- **Empfangen:** per Upload unter *Ausgaben → E-Rechnung importieren* oder aus einem IMAP-Postfach je Firma
  (*Einstellungen → E-Rechnungs-Postfach*). Der Scheduler ruft es ab (Standard alle 30 Minuten), manuell
  `POST /api/einvoice-inbox/run`. Nicht verarbeitbare Anhänge erscheinen als Fehlschlag, das Original liegt im Archiv.
  Mit „PDF und Bilder als Entwurf übernehmen“ werden Anhänge ohne E-Rechnung zu Entwürfen (höchstens 200 offene und rund
  500 MB je Firma); ihre Dateien liegen bis zur Entscheidung in der Datenbank, danach nur noch die übernommenen im Archiv.
  Anmeldung nur mit Benutzername und Passwort (bei großen Mail-Anbietern ein App-Passwort). Ein Abruf liest erst die
  Kopfdaten der neuen Mails und lädt danach die Anhänge; die Mails bleiben ungelesen und im Postfach.
- **Validierung:** Java und der Mustang-Validator werden nur für `npm run validate:einvoice` und in der CI gebraucht.

## Umgebungsvariablen

Diese Liste umfasst alle Variablen, die der Code liest. [`.env.example`](../.env.example) ist die kommentierte
Vorlage. `docker-compose.yml` reicht alle Einträge daraus weiter, außer denen, die im Container feststehen: `NODE_ENV`,
`BELEGBAUM_UPLOAD_DIR`, `BELEGBAUM_BACKUP_DIR` und die Pfade zu den PostgreSQL-Werkzeugen.

**Datenbank**

| Variable | Standard | Wirkung |
|---|---|---|
| `PGHOST` / `PGPORT` | `127.0.0.1` / `5432` | PostgreSQL-Ziel |
| `PGDATABASE` / `PGUSER` / `PGPASSWORD` | `belegbaum` / `belegbaum` / `belegbaum` | Zugang (auch für Test-Datenbank, Backup und Restore) |
| `PGPOOL_MAX` | `10` | höchste Zahl Pool-Verbindungen |
| `PGPOOL_CONNECT_TIMEOUT_MS` | `10000` | Verbindungs-Timeout |
| `BELEGBAUM_DB_STATEMENT_TIMEOUT_MS` | `60000` | Timeout je Abfrage |
| `BELEGBAUM_DB_IDLE_TX_TIMEOUT_MS` | `60000` | offene Transaktion ohne Aktivität wird beendet; die Sicherung hebt das Limit für ihre Snapshot-Verbindung auf |

**Server und Sicherheit**

| Variable | Standard | Wirkung |
|---|---|---|
| `PORT` | `3000` | HTTP-Port |
| `BELEGBAUM_BIND` | `127.0.0.1` | nur Docker Compose: Adresse, an die der Port gebunden wird |
| `BELEGBAUM_HOST_PORT` | `3000` | nur Docker Compose: Port auf dem Host (im Container bleibt `3000`) |
| `NODE_ENV` | – | `production`: Secret-Pflicht, `__Host-`-Cookies, HSTS über HTTPS, API-Spezifikation nur angemeldet |
| `BELEGBAUM_SECRET` | – | Signatur und Schlüssel für gespeicherte Zugangsdaten; in Produktion Pflicht, mindestens 32 Zeichen, nicht wechseln |
| `BELEGBAUM_TRUST_PROXY` | aus | `1` hinter einem Reverse-Proxy |
| `BELEGBAUM_LOG_IP` | `short` | IP-Adresse im Anfrage-Protokoll (eine JSON-Zeile je Anfrage auf stdout): `short` = IPv4 auf /24, IPv6 auf /48 (keine vollständige Adresse, Datenschutz), `full` = ganze Adresse, `off` = ohne IP. Rate-Limits und Login-Sperre nutzen unabhängig davon die volle Adresse, nur im Speicher bzw. als Hash |
| `BELEGBAUM_TIMEZONE` | `Europe/Berlin` | Zeitzone für „heute“ (Beleg- und Zahlungsdatum, Fälligkeit, Mahnlauf, Periodensperre, Nummernmuster) |
| `BELEGBAUM_PUBLIC_URL` | leer | feste öffentliche Adresse; in Produktion HTTPS, nötig für Zahlungs-Rückkehr, Webhooks, Links in Mails und Passkeys |
| `BELEGBAUM_REGISTRATION` | `open` | `closed`, `0`, `false` oder `off` schließt die Selbstregistrierung |
| `BELEGBAUM_REGISTRATION_VERIFY` | an, sobald `BELEGBAUM_SMTP_HOST` gesetzt ist | `1` erzwingt die Bestätigung der E-Mail-Adresse, `0` schaltet sie ab. Ohne `BELEGBAUM_SMTP_HOST` kommen bei `1` weder Bestätigungen noch Einladungen an neue Adressen an |
| `BELEGBAUM_SMTP_HOST` / `_PORT` / `_SECURE` / `_USER` / `_PASS` / `_FROM` | aus / `587` / aus / – / – / `_USER` bzw. `belegbaum@localhost` | Mailer der Instanz für Systemmails (Bestätigung, Einladungen, Passwort vergessen, Feedback, siehe [Systemmails](#systemmails-der-instanz)); Belege versendet jede Firma über ihren eigenen SMTP-Zugang. Er gehört dem Betreiber, deshalb sperrt `BELEGBAUM_OFFLINE` ihn nicht. Mit `_HOST` ist „Passwort vergessen“ an |
| `BELEGBAUM_ADMIN_EMAILS` | leer = erstes Konto | Instanz-Admins (Backups, Überwachung, System & Fehler); die eigene Adresse mit eintragen, sonst verliert das erste Konto die Admin-Rechte |
| `BELEGBAUM_CSP` | `enforce` | `report-only` meldet nur, `off` schaltet die CSP ab |
| `BELEGBAUM_CSRF` | an | `off` schaltet den CSRF-Schutz ab (Notausgang) |
| `BELEGBAUM_PUBLIC_API_DOCS` | außerhalb Produktion öffentlich | `1` erzwingt öffentlich, `0` nur angemeldet |
| `BELEGBAUM_SANDBOX_ONLY` | `0`, Compose `1` | `1` sperrt Live-Schlüssel und Livemodus der Zahlungsanbieter |
| `BELEGBAUM_GATEWAYS` | leer (alle) | angebotene Zahlungsanbieter, kommagetrennt (`stripe`, `paypal`, `bank_transfer`); nicht genannte fehlen in Einstellungen, Kundenportal und Webhooks. `belegbaum-host new --beta` setzt `bank_transfer` |
| `BELEGBAUM_UPLOAD_DIR` | `data/uploads` | Ablage der Anhänge |
| `BELEGBAUM_OUTBOUND_ALLOW` | leer | erlaubte interne Ziele für Webhooks, SMTP und IMAP: Hostnamen, IPs, IPv4-Netze, kommagetrennt |
| `BELEGBAUM_OUTBOUND_BLOCK` | leer | weitere IP-Adressen und Netze, die als intern gelten, kommagetrennt: vor allem die öffentliche Adresse des eigenen Servers, über die sonst Dienste erreichbar wären, die nur eine Firewall davor verbirgt. `deploy/belegbaum-host` trägt sie bei Instanzen mit Internetzugang selbst ein |
| `BELEGBAUM_OUTBOUND_ALLOW_PRIVATE` | `0` | `1` schaltet die SSRF-Prüfung ganz ab (nur für Instanzen mit einer einzigen Firma) |
| `BELEGBAUM_OFFLINE` | `0` | `1` sperrt alle ausgehenden Verbindungen: Mailversand (Rechnungen bleiben Entwürfe, Mahnungen bleiben fällig), die DNS-Abfragen von „Absenderadresse prüfen“, IMAP, Stripe/PayPal, Push, Webhooks, Sentry |
| `BELEGBAUM_NOTICE` | leer | Hinweiszeile unten in der Oberfläche (höchstens 200 Zeichen), z. B. für einen Testbetrieb |
| `BELEGBAUM_BLOCKED_TEXT` | leer | Text im Pop-up, wenn jemand eine gesperrte Funktion anklickt (Versand, Registrierung); leer = „Diese Funktion ist auf dieser Installation nicht verfügbar.“ |
| `BELEGBAUM_DEMO_MODE` | `0` | `1` = öffentliche Vorführung ohne Anmeldung, nur mit eigener, leerer Datenbank ([Abschnitt](#vorführung-ohne-anmeldung)) |
| `BELEGBAUM_DEMO_IMPRINT_URL`, `BELEGBAUM_DEMO_PRIVACY_URL` | leer | https-Adressen für die Links „Impressum“ und „Datenschutz“ in der Hinweiszeile der Vorführung |
| `BELEGBAUM_SETUP_CODE` | leer | Einrichtungscode für das erste Konto bei geschlossener Registrierung; gilt nur, solange es kein Konto gibt. Dieses Konto muss seine Adresse nicht per Mail bestätigen. `deploy/belegbaum-host` setzt ihn. |
| `BELEGBAUM_FEEDBACK` | `internal` | Feedback-Knopf: `internal` (Tabelle `feedback`), eine https-Adresse (Knopf öffnet sie) oder `off`. |
| `BELEGBAUM_FEEDBACK_NAME` | leer | bei `internal`: wer die Rückmeldungen liest, so steht es im Dialog (höchstens 80 Zeichen); leer = „die Person oder Firma, die Belegbaum unter … betreibt“. Der Name steht auch ohne Anmeldung in `/api/instance` |
| `BELEGBAUM_FEEDBACK_MAIL` | – | bei `internal` zusätzlich eine Mail je Rückmeldung an diese Adressen (Komma-Liste), über `BELEGBAUM_SMTP_*`; scheitert sie, bleibt die Rückmeldung gespeichert |
| `BELEGBAUM_MAIL_NETWORK` | – | nur `deploy/belegbaum-host`: internes Docker-Netz zum Mailserver des Betreibers (`deploy/instance.mail.compose.yml`) |
| `BELEGBAUM_FCM_CREDENTIALS` | leer = aus | Service-Account für Push-Nachrichten an die Begleit-App (JSON-Text oder Pfad zu einer JSON-Datei) |

**Rate-Limits** (Fenster `BELEGBAUM_RATELIMIT_WINDOW_MS`, Standard `60000`)

| Variable | Standard | Wirkung |
|---|---|---|
| `BELEGBAUM_RATELIMIT_MAX` | `600` | Anfragen je Fenster und IP; `/api/instance` und `/api/openapi.json` zählen jeweils für sich |
| `BELEGBAUM_RATELIMIT_AUTH_MAX` | `30` | Anmeldevorgänge (POST) an `/api/auth` und alle Anfragen an `/api/portal`; lesende Aufrufe wie `/api/auth/me` zählen unter `BELEGBAUM_RATELIMIT_MAX` |
| `BELEGBAUM_RATELIMIT_PUBLIC_MAX` | `120` | öffentliche Beleglinks |
| `BELEGBAUM_TRACK_RATELIMIT_MAX` | `300` | Zähl-Pixel `/api/public/track/…` |
| `BELEGBAUM_MAGIC_LINK_IP_MAX` / `BELEGBAUM_MAGIC_LINK_EMAIL_MAX` | `10` / `3` | Portal-Anmeldelinks je IP bzw. E-Mail in 15 Minuten |
| `BELEGBAUM_LOGIN_MAX_ATTEMPTS` / `BELEGBAUM_LOGIN_LOCK_MIN` | `5` / `15` | Fehlversuche und Sperrdauer in Minuten |

**Scheduler, Backup, Überwachung, Auslastung**

| Variable | Standard | Wirkung |
|---|---|---|
| `BELEGBAUM_SCHEDULER` | an | `0` schaltet die Hintergrundjobs ab |
| `BELEGBAUM_SCHEDULER_INTERVAL_MIN` | `30` | Takt der Hintergrundjobs (mindestens 1) |
| `BELEGBAUM_DUNNING_MAX` | `50` | höchstens so viele Mahnungen bzw. Zahlungserinnerungen je Firma und Scheduler-Lauf; der Rest folgt im nächsten Lauf |
| `BELEGBAUM_DUNNING_SECONDS` | `120` | Zeitbudget je Firma für diese Mails; nach drei gescheiterten Mails in Folge endet der Mailversand der Firma für diesen Lauf |
| `BELEGBAUM_BACKUP_DIR` | `data/backups` | Ablage der Backups |
| `BELEGBAUM_BACKUP_INTERVAL_H` | `0` (aus) | automatische Backups alle N Stunden; Compose setzt `24` |
| `BELEGBAUM_BACKUP_KEEP` | `14` | Zahl der aufbewahrten automatischen Backups |
| `BELEGBAUM_BACKUP_KEEP_UPDATE` | `5` | Zahl der aufbewahrten Update-Sicherungen; nach einem gelungenen Update werden ältere gelöscht (bei offenem Update nie) |
| `BELEGBAUM_BUILD` | Git-Commit | Kennung des Programmstands für das Update-Protokoll; im Docker-Image per Build-Argument (`BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose up -d --build`), sonst der Commit des Programmordners; `belegbaum-host bauen`/`update` setzen ihn selbst (Git-Commit, sonst die Datei `.deployed-commit` einer rsync-Kopie) |
| `BELEGBAUM_UPDATE_ON_START` | an | `0`: der Serverstart migriert ohne Update-Prozedur (ohne Vorprüfung, Sicherung, Nachweis); eine stehende Marke „Update unvollständig“ hält den Start trotzdem an |
| `BELEGBAUM_BACKUP_UPLOAD_MAX_MB` | `1024` | höchste Größe hochgeladener Backup-Dateien |
| `BELEGBAUM_RESTORE_MAX_BYTES` | 20 GiB | höchste Größe eines Restore-Uploads |
| `BELEGBAUM_PG_DUMP` / `BELEGBAUM_PG_RESTORE` / `BELEGBAUM_PSQL` | `pg_dump` / `pg_restore` / `psql` | Pfade zu den Werkzeugen (Wiederherstellen: `pg_restore` erzeugt das SQL, `psql` führt es in einer Transaktion aus) |
| `BELEGBAUM_EXPORT_CONCURRENCY` / `BELEGBAUM_IMPORT_CONCURRENCY` | `2` / `2` | gleichzeitige Exporte bzw. Importe; „Alle Daten mitnehmen“ zählt getrennt von den übrigen Exporten |
| `BELEGBAUM_ALERTS` | an | `0` schaltet die Selbstüberwachung und ihre Mails ab ([Ausfälle melden](#ausfälle-melden)) |
| `BELEGBAUM_ALERT_DISK_PERCENT` | `80` | belegter Speicherplatz in Prozent, ab dem gewarnt wird (50 bis 99) |
| `BELEGBAUM_METRICS_TOKEN` | leer = aus | Bearer-Token für `/api/metrics` und `/api/health/alerts` |
| `SENTRY_DSN` / `SENTRY_ENVIRONMENT` | leer = aus | optionale Weiterleitung an Sentry |

**Nur für Tests und Werkzeuge**

| Variable | Standard | Wirkung |
|---|---|---|
| `BELEGBAUM_TEST_DB` | – | `1` schaltet die Datenbank-Integrationstests ein |
| `BELEGBAUM_TEST_DB_NAME` | `belegbaum_test` | Name der Test-Datenbank |
| `BELEGBAUM_TEST_DB_SLOTS` | `4` (npm-Skript) | Zahl paralleler Kopien `_1 … _N` |
| `BELEGBAUM_ADMIN_PSQL` | `sudo -u postgres psql` | `psql`-Aufruf mit Adminrechten für `scripts/test-db.sh` |
| `BELEGBAUM_URL` | `http://localhost:3000` | Ziel für `scripts/ui-smoke.mjs` |
| `BELEGBAUM_UI_LOCALE` | `de` | Sprache des UI-Smoke |
| `BELEGBAUM_LOADTEST_EMAIL` / `_PASSWORD` | Demo-Zugang | Anmeldung für `npm run loadtest` |

## Datensicherung und Wiederherstellung

- Ein Backup ist ein `tar.gz` aus `pg_dump` (alle Firmen einschließlich GoBD-Archiv), den Anhängen und einem Manifest.
  Arten: `manual`, `auto`, `pre-restore` (vor einer Wiederherstellung) und `update` (vor den Migrationen eines Updates).
- Automatisch mit `BELEGBAUM_BACKUP_INTERVAL_H` > 0, Aufbewahrung `BELEGBAUM_BACKUP_KEEP`; von Hand unter
  *Einstellungen → Datensicherung*. Fällig ist die nächste nach dem Alter der letzten automatischen, auch über Neustarts hinweg; nach einem
  Fehlschlag versucht es Belegbaum eine Stunde später wieder.
- Backups enthalten alle Firmen der Instanz und verschlüsselte Zugangsdaten. Sie gehören zusätzlich verschlüsselt an
  einen anderen Ort und brauchen beim Restore dasselbe `BELEGBAUM_SECRET`. Auf einem Server mit `belegbaum-host` macht das
  [`offsite setup`](selbst-hosten.md#sicherung-an-einen-zweiten-ort), samt wöchentlicher Rückspielprobe.
- Die Wiederherstellung ersetzt die ganze Instanz. Sie verlangt eine TOTP-Bestätigung, legt vorher ein
  Sicherheits-Backup an, läuft im Wartungsmodus (API antwortet mit 503) und wird in der Kette jeder Firma und in
  `data/backups/restore-log.jsonl` protokolliert.
- Offene Links aus der Sicherung (Passwort vergessen, Bestätigung, Einladungen, Anmeldelinks des Portals) gelten nach der Wiederherstellung nicht mehr.
  API-Tokens, Passkeys und Team-Mitglieder stehen dagegen wieder auf dem Stand der Sicherung: Wer seitdem etwas davon entfernt hat, muss es
  noch einmal entfernen.
- `pg_dump` und `pg_restore` müssen zur Hauptversion des Datenbankservers passen. Zu alte Werkzeuge können nicht dumpen,
  deutlich neuere schreiben Befehle, die ältere Server nicht kennen (`transaction_timeout`). Das Docker-Image bringt
  Client 16 und 17 mit und wählt das Werkzeug der Server-Hauptversion selbst; sonst `BELEGBAUM_PG_DUMP`/
  `BELEGBAUM_PG_RESTORE` setzen. Passt das Werkzeug nicht, verweigert die Update-Prozedur die Sicherung (Exit 1, nichts migriert), weil sich die Sicherung sonst nicht zurückspielen ließe; nur mit `--ignore-tools` läuft sie trotzdem.

## Updates

Befehle, Optionen und Ausgaben sind seit dem 28.12.2026 englisch. Die früheren deutschen Namen gelten weiter, auch in
Cronjobs und `.env`-Dateien ([Liste](#frühere-namen)).

Korrekturen an Berechnungen können auch ältere Zahlen ändern. Betroffene Firmen sehen danach im Dashboard einen Hinweis mit ihren
Belegen; was geprüft wird und was sich nicht erkennen lässt, steht in [`nach-dem-update.md`](nach-dem-update.md).

Ein Update ist ein Befehl. Er prüft, sichert, migriert und weist nach, dass die GoBD-Nachweiskette danach unverändert
und intakt ist (`src/updateProcedure.js`, ADR-0013).

```bash
# eigener Server mit deploy/belegbaum-host (alle Instanzen)
git pull && deploy/belegbaum-host update

# Docker Compose (Schnellstart): die Prozedur läuft beim Start des neuen Images
git pull && docker compose pull belegbaum && docker compose up -d
# … oder selbst aus dem Ordner gebaut:
git pull && BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose up -d --build
docker compose logs belegbaum         # Ausgabe der Prozedur; bei Exit-2-Lage startet der Container nicht
docker compose stop belegbaum && docker compose run --rm belegbaum npm run db:update && docker compose up -d belegbaum   # Fortsetzen von Hand: den Dienst vorher anhalten (er startet sonst nach jedem Abbruch neu und hält eine Verbindung offen)

# jede andere Installation: Server anhalten, dann
git pull && npm ci --omit=dev
npm run db:update             # Vorprüfung → Sicherung → Migrationen → Nachprüfung → Nachweis
npm start
```

| Schritt | Was geschieht | Bei einem Fehler |
|---|---|---|
| Vorprüfung | liest nur: keine andere Verbindung zur Datenbank, Datenbank nicht neuer als das Programm, alle WORM-Trigger aktiv, Kette und Belegarchiv jeder Firma tief geprüft | Exit 1, nichts verändert |
| Sicherung | App-Backup `belegbaum-…-update.tar.gz` (wie unter *Einstellungen → Datensicherung*), nur wenn Migrationen ausstehen | Exit 1, nichts verändert |
| Migrationen | setzt zuerst die Marke „Update unvollständig“ in `schema_migrations`, dann `src/migrations/`, jede in eigener Transaktion | Exit 2; Exit 1 nur, wenn feststeht, dass keine Migration angewendet wurde (dann ist die Marke wieder entfernt) |
| Nachprüfung | jede Firma tief geprüft; das letzte Kettenglied und die letzte Archivversion von vorher tragen noch denselben Hash; **Bestand erhalten**: kein Benutzer, keine Firma und keine Mitgliedschaft, kein Kunde, keine Rechnung, kein Angebot, keine Zahlung und keine Ausgabe ist verschwunden (Zeilenzahlen und IDs von Benutzern und Firmen wie vorher) | Exit 2 |
| Nachweis | je Firma ein Kettenglied `system.update` mit Version, Migrationen und Sicherung, dann wird die Marke entfernt; jeder Lauf steht zusätzlich in `<Backup-Ordner>/update-log.jsonl` | – |

**Exit 1** heißt: Die Datenbank ist im Stand von vor dem Update, der bisherige Programmstand kann weiterlaufen. **Exit 2**
heißt: Das Update ist begonnen und nicht abgeschlossen. Die Marke „Update unvollständig“ steht dann in der Datenbank
selbst; solange sie steht, startet der Server nicht, `db:check` meldet sie, und jeder weitere Abbruch ist wieder
Exit 2. Ein unerwarteter Absturz während `update` endet ebenfalls mit Exit 2.

- **Benutzer und Daten bleiben:** Ein Update migriert die Datenbank an Ort und Stelle; es leert nichts und legt nichts neu an. Die Nachprüfung belegt das mit der Zeile „Records kept: 3 users, 1 company, …“. Fehlt danach ein Benutzer, eine Firma oder eine Zeile einer Kerntabelle, ist das ein Befund (Exit 2); dann hilft nur der Rückweg, ein Fortsetzen meldet denselben Befund wieder. Eine Migration, die absichtlich Zeilen einer Kerntabelle entfernt, erklärt das mit `removes: ['clients']` in ihrer Datei (nur diese Tabelle ist dann ausgenommen). Mit Docker Compose liegt die Datenbank im Volume `belegbaum-pgdata`; `docker compose up -d --build` ersetzt nur das Programm-Image, nie das Volume (nicht `docker compose down -v` ausführen).
- Steht nichts aus, endet `db:update` nach der Vorprüfung mit „Database is up to date“, ohne Sicherung und ohne
  Kettenglied. `--always-backup` sichert trotzdem, `--fast` lässt die PDF-Tiefenprüfung weg, `--json` gibt das
  Ergebnis maschinenlesbar aus.
- **Instandhaltung:** `npm run db:check` prüft dasselbe wie die Vorprüfung, ändert nichts und endet mit 0 nur, wenn
  alles stimmt; geeignet für einen regelmäßigen Lauf (z. B. wöchentlich per Timer mit `--json`).
  `node scripts/maintenance.js log` zeigt die letzten Update-Läufe mit Programmstand (Git-Commit bzw. Build-Kennung).
  Bei Exit 2 nennt die Ausgabe zusätzlich den vorherigen Programmstand, auf den ein Rückweg zurückgeht
  (`git checkout <Commit>`, bzw. das Image mit dieser Kennung). Nach einem gelungenen Update bleiben die jüngsten
  `BELEGBAUM_BACKUP_KEEP_UPDATE` Update-Sicherungen erhalten, ältere werden gelöscht.
- **Siegel:** `node scripts/maintenance.js seal --json` gibt den letzten Hash von Kette und Belegarchiv jeder Firma aus;
  außerhalb der Datenbank aufbewahren. `seal --compare < siegel.json` prüft später, ob alle Einträge bis dahin
  unverändert sind (Exit 1 bei Abweichung).
- **Serverstart:** Findet der Server beim Start ausstehende Migrationen in einer bestehenden Datenbank, führt er
  dieselbe Prozedur aus und startet nur, wenn sie gelingt. Ein Start nach `git pull` oder mit neuem Image migriert damit
  nie ungeprüft. Steht die Marke „Update unvollständig“, startet er nicht. Ist dieser Lauf gescheitert, versucht ein Neustart mit demselben Stand es nicht erneut (sonst legte
  jede Runde eines Supervisors eine neue Sicherung an); erneut versucht wird mit `npm run db:update`.
  `BELEGBAUM_UPDATE_ON_START=0` schaltet das ab.
- **Exit 1 (nichts verändert):** den vorherigen Programmstand weiter nutzen; die Zeile „Next:“ nennt den nächsten
  Schritt für die jeweilige Ursache. Eine schon vorher gebrochene Kette wird gemeldet, nie repariert (AGENTS.md,
  „Nicht tun“).
- **Exit 2 (verändert), eins von beiden:**
  1. *Fortsetzen:* Ursache beheben und erneut `npm run db:update`. Der Lauf erkennt das unvollständige Update, legt
     keine Sicherung des halben Stands an, prüft vorab Siegel, Bestand und den Fingerabdruck über den ganzen Inhalt von
     Kette und Archiv gegen den **Ausgangsstand**, den der erste Lauf vor der Marke als Eintrag „begonnen“ ins
     Update-Protokoll geschrieben hat (auch wenn der Prozess hart beendet wurde). Hat sich die Kette seitdem verändert, fehlt
     Bestand oder fehlt der Ausgangsstand im Protokoll (Datei verloren), wird nicht fortgesetzt; dann hilft nur der
     Rückweg. Danach wendet sie den Rest an, prüft nach und vermerkt
     „Fortsetzung“ samt **allen** Migrationen des Updates in der Kette.
  2. *Zurück:* auf dem Server `deploy/belegbaum-host rollback <name>` (vermerkt den Rückweg im Update-Protokoll der Instanz, damit ein späteres Update nicht gegen den Stand des abgebrochenen rechnet). Sonst, ohne Server und ohne Oberfläche:
     Server anhalten und `node scripts/maintenance.js rollback <Sicherung> --yes` ausführen (Name der Sicherung in der
     Ausgabe und in `node scripts/maintenance.js log`; der Befehl nennt vorher, was er ersetzt, und sichert den
     jetzigen Stand als `pre-restore`). Er spielt die Sicherung ein, **ohne danach zu migrieren**, und prüft die Kette;
     danach den vorherigen Programmstand einsetzen und starten. Die Sicherung enthält die Marke nicht, die Marke ist
     damit weg. Die Oberfläche (*Einstellungen → Datensicherung*) kann dieselbe Sicherung ebenfalls zurückspielen; sie
     migriert danach aber auf den Stand des laufenden Programms (die Migrationen stehen im Kettenglied
     „Datensicherung wiederhergestellt“). Das Zurückspielen leert vorher das ganze Schema
     (auch Tabellen, die erst das gescheiterte Update angelegt hat) und spielt den Dump in **einer** Transaktion ein;
     Belegbaum braucht dafür ein Schema für sich allein, Tabellen anderer Anwendungen darin gingen verloren. Was nach
     der Sicherung entstanden ist (Kettenglieder, Belege), ersetzt der Stand der Sicherung; der jetzige Stand bleibt nur
     in der `pre-restore`-Sicherung. Vorher nennt `rollback` je Firma, wie viele Kettenglieder und Archivversionen
     dabei verloren gehen, und die Benutzer, die erst nach der Sicherung angelegt wurden, und verlangt dann
     `--accept-losses` (in der Oberfläche steht dieselbe Liste im Bestätigungsfenster, der Knopf wird erst nach einem
     Häkchen frei; `GET /api/backups/<Name>/impact`); das Kettenglied „Datensicherung wiederhergestellt“ nennt sie
     ebenfalls. Weicht die Kette von der der Sicherung ab (etwa nach einem früheren Rückweg), ist die Zahl eine
     Obergrenze. Die Oberfläche schaltet vor dem Zählen und vor der Sicherung des jetzigen Stands den Wartungsmodus
     ein, damit zwischen Zählen und Einspielen nichts Bestätigtes mehr dazukommt. Scheitert das Zurückspielen, bleibt die Datenbank unverändert (Exit 1, die Oberfläche zeigt einen verständlichen Satz, den
     Rohtext des Werkzeugs nur das Fehlerprotokoll).
- **Docker Compose, Exit 2:** Der Container startet nicht (Marke „Update unvollständig“). Fortsetzen: Ursache beheben,
  dann `docker compose stop belegbaum && docker compose run --rm belegbaum npm run db:update && docker compose up -d belegbaum`. Zurück: `docker compose stop belegbaum`, dann
  `docker compose run --rm belegbaum node scripts/maintenance.js rollback <Sicherungsname> --yes` (die Sicherungen liegen im
  Volume `belegbaum-data`, Name im Protokoll: `docker compose run --rm belegbaum node scripts/maintenance.js log`),
  danach den vorherigen Stand auschecken (`git checkout <Commit aus dem Protokoll bzw. der Exit-2-Ausgabe>`) und mit `BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose up -d --build` neu bauen. Die
  Fehlermeldung des Containers und die „Next“-Zeilen nennen diese Befehle selbst, wenn die Prozedur im Container läuft.
- **Kette schon vor dem Update gebrochen (Exit 1, „chain of evidence … not intact“):** Die Prozedur migriert dann nichts und
  repariert nichts. Der bisherige Programmstand läuft weiter. Die Ursache (wer hat auf die Datenbank geschrieben, was
  zeigen die letzten Sicherungen?) wird geklärt und nach Abschnitt 12 der Verfahrensdokumentation festgehalten. Wer
  Programmänderungen trotzdem einspielen muss, tut das bewusst am Nachweis vorbei und dokumentiert es: Server mit
  `BELEGBAUM_UPDATE_ON_START=0` starten (migriert ohne Prüfung; bleibt eine Marke „Update unvollständig“ stehen, startet er
  auch dann nicht) oder `npm run db:migrate`. Die Kette bleibt dabei
  gebrochen und wird weiter gemeldet.
  Der geregelte Weg ist die **bestätigte Störung**: `npm run db:update -- --known-chain-fault "<Ursache und wo sie
  dokumentiert ist>"` (mindestens vier Wörter). Die Prozedur sichert und migriert dann wie gewohnt. Weil `verify` bei
  einer gebrochenen Kette nur den ersten Befund meldet, vergleicht sie je Firma einen **Fingerabdruck über
  den ganzen Inhalt** aller Kettenglieder und Archivversionen von vorher mit nachher (das tut sie bei jedem Update mit ausstehenden Migrationen, nicht nur hier; gebildet über feste Spalten, das PDF geht nur als `pdf_hash` ein, eine später angefügte Spalte ändert ihn nicht): jede weitere Änderung bis zum
  Stand von vor dem Update ist ein Befund (Exit 2); angehängt werden darf, doch jedes angehängte Glied wird einzeln auf seinen
  Vorgänger-Hash geprüft. Die Ausgabe sagt am Ende ausdrücklich
  „chain of evidence still NOT intact“. Begründung und Befunde stehen im Protokoll (`kette_bekannt`,
  `kette_befunde`) und im Kettenglied `system.update`. Repariert wird nichts: `db:check` bleibt rot, bis die Ursache
  nach Verfahrensdokumentation Abschnitt 12 aufgearbeitet ist.
- Für Überwachung gilt: jeder Exit-Code ungleich 0 ist ein Befund (1 nichts verändert, 2 verändert, 64 falscher Aufruf).
- Laufen mehrere Anwendungsprozesse auf derselben Datenbank, alle anhalten; `--ignore-connections` nur, wenn sicher
  kein Belegbaum-Prozess mehr läuft.

### Frühere Namen

| Früher | Heute |
|---|---|
| `npm run db:pruefen` | `npm run db:check` |
| `node scripts/wartung.js` | `node scripts/maintenance.js` |
| `pruefen`, `zurueck`, `protokoll`, `siegel`, `rueckweg-vermerken`, `hilfe` | `check`, `rollback`, `log`, `seal`, `record-rollback`, `help` |
| `--schnell`, `--immer-sichern`, `--trotz-verbindungen`, `--trotz-werkzeug` | `--fast`, `--always-backup`, `--ignore-connections`, `--ignore-tools` |
| `--kette-bekannt`, `--vergleiche`, `--ja`, `--verluste-ok` | `--known-chain-fault`, `--compare`, `--yes`, `--accept-losses` |
| `node scripts/konto-anlegen.js` | `node scripts/create-account.js` |
| `BELEGBAUM_HINWEIS`, `BELEGBAUM_SPERRHINWEIS` | `BELEGBAUM_NOTICE`, `BELEGBAUM_BLOCKED_TEXT` |
| `BELEGBAUM_MAHNLAUF_MAX`, `BELEGBAUM_MAHNLAUF_SEKUNDEN` | `BELEGBAUM_DUNNING_MAX`, `BELEGBAUM_DUNNING_SECONDS` |
| `BELEGBAUM_UPDATE_BEIM_START` | `BELEGBAUM_UPDATE_ON_START` |
| `belegbaum-host einrichten`, `bauen`, `neu`, `konto`, `einrichtungscode`, `liste`, `stopp` | `setup`, `build`, `new`, `account`, `setup-code`, `list`, `stop` |
| `belegbaum-host sicherung`, `pruefen`, `update-protokoll`, `siegel`, `zurueck`, `loeschen`, `hilfe` | `backup`, `check`, `update-log`, `seal`, `rollback`, `delete`, `help` |
| `belegbaum-host neu --hinweis`, `--sperrhinweis` | `new --notice`, `--blocked-text` |
| `BELEGBAUM_HINWEIS_STANDARD`, `BELEGBAUM_IMAGE_VORHER`, `BELEGBAUM_MAILNETZ` | `BELEGBAUM_NOTICE_DEFAULT`, `BELEGBAUM_IMAGE_PREVIOUS`, `BELEGBAUM_MAIL_NETWORK` |
| `BELEGBAUM_LOG_IP=gekuerzt`, `voll`, `aus` | `short`, `full`, `off` |
| `BELEGBAUM_FEEDBACK=intern`, `aus` | `internal`, `off` |

Ist beides gesetzt, gilt der neue Name. Die Feldnamen in `update-log.jsonl`, in Siegeln und in der Ausgabe mit `--json`
bleiben deutsch: Ältere Programmstände und Überwachungen lesen sie. Auch die Ordner und Dateien auf dem Server
(`instanzen/`, `sicherungen/`, `instanz.env`, `UPDATE-ANGEHALTEN`) heißen weiter so.

Es gibt keine Release-Linien; Korrekturen erscheinen auf `main` ([`SECURITY.md`](../SECURITY.md)).

## Mehrere Instanzen

Rate-Limits, Wartungsmodus und Metriken liegen im Speicher und gelten je Prozess. Der Scheduler läuft in jedem
Prozess, ebenso die Selbstüberwachung; bei mehreren Instanzen auf allen außer einer `BELEGBAUM_SCHEDULER=0` setzen. Login-Sperren liegen zusätzlich in
der Datenbank und gelten instanzübergreifend.

## Vorführung ohne Anmeldung

Mit `BELEGBAUM_DEMO_MODE=1` zeigt eine Installation die Beispielfirma jedem, der die Adresse öffnet. Ändern kann dort niemand etwas.

**Einrichten:** neue, leere Datenbank, eigener Datenordner, eigenes `BELEGBAUM_SECRET`,
`NODE_ENV=production`, HTTPS und hinter einem Proxy `BELEGBAUM_TRUST_PROXY=1` (sonst teilen sich alle Besucher eine Grenze). Beim ersten Start
legt der Server die Beispielfirma an (etwa 10 bis 20 Sekunden) und nimmt erst danach Anfragen an. Ein `npm run seed` ist nicht nötig. Enthält die
Datenbank andere Konten oder Firmen, startet der Server nicht.

| Adresse | Ergebnis |
|---|---|
| `/` oder `/demo` | Rechnung mit Teilzahlung |
| `/demo?to=dashboard`, `/demo?to=dunning` | Dashboard, Mahnwesen |
| `/demo?lang=de`, `/demo?lang=en` | Sprache; ohne Angabe gilt die Sprache des Browsers |

- **Nur lesen:** Jede schreibende Anfrage an die API endet mit 403, auch Anmeldung, Registrierung, Uploads und Änderungen am Konto. Ausgenommen
  sind der Auswertungs-Baukasten (rechnet nur) und die Wahl von Sprache und Aussehen, die nur für die eigene Sitzung gilt.
- **Konten:** ein Inhaber und ein Besucher mit der Rolle „Nur Lesen“, beide ohne Passwort. Eine Sitzung gilt vier Stunden; je Adresse sind 30
  neue Sitzungen in zehn Minuten möglich und 40 aufwendige Anfragen (PDF, Export, Suche) je Minute.
- **Abgeschaltet:** Verbindungen nach außen, Hintergrundaufgaben, Rückmeldeknopf, Verwaltung und Sicherungen, GiroCode im PDF. Alle Antworten
  tragen `X-Robots-Tag: noindex`.
- **Zurücksetzen:** Die Beispieldaten rechnen vom Tag ihrer Anlage aus und veralten. Deshalb jede Nacht eine zweite Installation mit
  leerer Datenbank und leerem Datenordner starten, `/api/ready` und `/demo` prüfen und dann umschalten. Belegbaum setzt sich
  nicht selbst zurück, die Hinweiszeile kündigt es den Besuchern aber an.
- **Systemmails:** keine `BELEGBAUM_SMTP_*`-Werte setzen.

## Last- und Performancetest

Die Werkzeuge kommen ohne zusätzliche Abhängigkeiten aus und laufen nur gegen Wegwerf-Datenbanken:

```bash
createdb belegbaum_perf                 # Name muss auf _perf enden
export PGDATABASE=belegbaum_perf BELEGBAUM_SCHEDULER=0
npm run db:migrate && npm run seed
npm run perf:seed -- --scale 1          # Massendaten, nur in Datenbanken *_perf
PORT=3100 BELEGBAUM_RATELIMIT_MAX=1000000 BELEGBAUM_RATELIMIT_AUTH_MAX=100000 node src/server.js &
npm run loadtest -- --url http://localhost:3100 --seconds 5 --concurrency 10   # optional --only dashboard,search
PGDATABASE=belegbaum_perf node scripts/sql-profile.js /api/dashboard /api/projects
```

`loadtest` gibt je Szenario Anfragen pro Sekunde sowie p50/p95/p99 aus und endet mit Exit-Code 1, wenn Anfragen
scheitern. `sql-profile.js` nennt die langsamsten SQL-Abfragen je Endpunkt.

Gemessen am 2026-12-08 (Laptop, PostgreSQL 16 in Docker, `perf:seed --scale 3` mit 150 000 Rechnungen, dazu
20 000 Kettenglieder und 20 000 Archivversionen mit je 40 KB; Datenbank knapp 1 GB):

| Vorgang | Dauer |
|---|---|
| `db:check` (tief) | 7 s |
| `db:update --always-backup` (Sicherung 900 MB, Fingerabdruck, Nachprüfung) | 2 min 12 s |
| `rollback … --yes --accept-losses` (Sicherung des jetzigen Stands, Einspielen, Prüfung) | 3 min 12 s |
| Lasttest, 10 Verbindungen | 0 Fehler; p95 unter 300 ms für Listen und Details, 1,2–2,8 s für Dashboard, Rechnungssuche und Auswertungen |

Die Sicherung braucht etwa so viel freien Platz wie die Datenbank groß ist; reicht er nicht, bricht das Update vor
jeder Änderung ab.

- Der Report-Builder setzt `SET LOCAL jit = off`, weil die JIT-Übersetzung von PostgreSQL bei großen Auswertungen
  länger dauern kann als die Abfrage selbst. `PGOPTIONS='-c jit=off'` schaltet JIT bei Bedarf für alle Verbindungen ab.
- Die Suche nutzt `ILIKE` ohne Trigramm-Index; ein `pg_trgm`-Index brachte bei mittleren Datenmengen wenig, weil der
  Planer den Datumsindex bevorzugt.

## Grenzen

- **WORM in der Anwendung:** Wer Superuser-Rechte an der Datenbank hat, kann die Trigger entfernen. Ein externer
  Zeitstempel ist nicht eingebaut. Datenbankrechte einschränken, Backups versioniert und extern aufbewahren.
- **E-Rechnung:** kein PEPPOL; ZUGFeRD nur im Profil EN 16931. Beim Einlesen gibt es eine Plausibilitätsprüfung, keine
  volle Schematron-Validierung; ZUGFeRD 1.0, verschlüsselte PDFs und eingebettete Anhänge werden nicht verarbeitet.
  Das Postfach kennt kein OAuth2.
- **Anzahlungsrechnungen:** steuerliche Darstellung nicht abgenommen; XRechnung ohne `PrepaidAmount` (BT-113).
- **Rechnungen bis Version 0.13.1 mit mehreren Steuersätzen:** Der gespeicherte Betrag kann einen Cent von der Summe der Steuersätze in PDF
  und E-Rechnung abweichen. Er bleibt, wie er ausgestellt wurde.
- **Preise:** Fehlende Positionspreise ergänzt der Server; angegebene Preise erzwingt er nur mit „Preise sperren“.
- **Mail-Tracking** ist unzuverlässig (Datenschutz-Proxys der Mail-Programme) und muss eingeschaltet werden.
- **Sprachen:** Deutsch und Englisch; Wechselkurse werden von Hand gepflegt, ein Steuersatz je Position.
- **Fremdwährung:** Ein Kurs je Rechnung, auch wenn Zahlungen zu einem anderen Kurs eingehen; Kursgewinne und -verluste weist Belegbaum nicht aus. Belege
  ohne Kurs oder umgerechneten Betrag zählen in keinem Bericht. In einem gesperrten Zeitraum lässt sich beides nicht nachtragen.
- **Altersstruktur** listet höchstens 5000 offene Posten; die Summen gelten für alle.
- **Geschäftsdatum** gilt in `BELEGBAUM_TIMEZONE` für alle Firmen. Zeitstempel wie `created_at` und `paid_at` stehen in der
  Sitzungszeit der Datenbank (meist UTC). Auswertungen nach Monat rechnen mit den Datumsfeldern der Belege und Zahlungen,
  nicht mit diesen Zeitstempeln.
- **Backup und Restore** gelten immer für die ganze Instanz. Eine einzelne Firma lässt sich als ZIP mitnehmen ([Tutorial](tutorial.md#alle-daten-mitnehmen)), aber nicht wieder einlesen. Die Datensätze liegen dabei kurz im Ordner für temporäre Dateien (`TMPDIR`), die Dokumente nicht.
- **Import:** Angebote und Rechnungen werden Entwürfe mit neuer Nummer. Originalnummer und Zahlungsstand behalten nur „Altbelege“
  ([ADR-0018](adr/0018-altbelege-aus-dem-vorgaengerprogramm.md)). Gutschriften, Positionen, der Tag früherer Zahlungen und das
  Original-PDF werden nicht übernommen, und in gesperrte Zeiträume geht kein Import.

## Kompatibilität

| Umgebung | Version | Quelle |
|---|---|---|
| Node.js | 22.2 oder neuer | `package.json` (`engines`) |
| PostgreSQL | 14 oder neuer; CI und Compose nutzen 16 | `.github/workflows/ci.yml`, `docker-compose.yml` |
| Docker-Image | `node:22-bookworm-slim`, `postgresql-client-16`/`-17`, Start ohne root | `Dockerfile`, `scripts/docker-start.sh` |
| Browser | aktuelle Browser mit ES-Modulen; Firefox und WebKit werden bei jeder Änderung geprüft (siehe unten) | `public/js/`, `test/browser/journeys.test.js` |
| E-Rechnungs-Validierung | Java 11 oder neuer, nur für `npm run validate:einvoice` | `scripts/validate-einvoice.sh` |

**Firefox und Safari:** Zehn Wege laufen bei jeder Änderung automatisch in Firefox und in WebKit, der Technik hinter Safari: Konto anlegen, anmelden,
Kunde anlegen, Rechnung schreiben und ausstellen, PDF laden, Zahlung erfassen, Ausgabe mit Beleg, Angebot in Rechnung umwandeln, Steuerbericht, Rechnung im
Kundenportal. Jeder Weg läuft am Rechner und in Handybreite, mit deutsch und mit englisch eingestelltem Browser. Geprüft wird WebKit unter Linux, kein Safari
auf einem echten iPhone oder Mac. Offen bleiben deshalb die Bildschirmtastatur, die Kamera selbst, die PDF-Anzeige des iPhones und Passkeys. In Firefox
besteht die Handybreite nur aus schmalem Fenster und Tippen.
