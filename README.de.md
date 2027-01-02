<!-- translated-from: README.md sha256:11652c709e1c -->
# Belegbaum

<!-- languages:start -->
[English](README.md) · **Deutsch** · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)
<!-- languages:end -->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo/belegbaum-logo-dark.svg">
    <img src="docs/media/logo/belegbaum-logo-light.svg" alt="Belegbaum" width="360">
  </picture>
  <br>
  <strong>Alle Belege, ein Baum.</strong>
  <br>
  <a href="https://datlippi.github.io/belegbaum/">Projektseite</a> · <a href="https://datlippi.github.io/belegbaum/anleitungen/">Anleitungen</a> · <a href="#schnellstart-mit-docker">Schnellstart</a>
</p>

<p align="center">
  <a href="https://github.com/DatLippi/belegbaum/releases"><img src="https://img.shields.io/github/v/release/DatLippi/belegbaum?style=flat-square&label=Version" alt="Neueste Version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/DatLippi/belegbaum?style=flat-square&label=Lizenz" alt="Lizenz: MIT"></a>
  <a href="https://github.com/DatLippi/belegbaum/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DatLippi/belegbaum/ci.yml?branch=main&style=flat-square&label=Tests" alt="Teststatus"></a>
</p>

Belegbaum ist ein selbst gehostetes Rechnungsprogramm für kleine Unternehmen in Deutschland. Es schreibt Angebote und
Rechnungen, sendet und empfängt E-Rechnungen (XRechnung, ZUGFeRD/Factur-X), ordnet Zahlungen zu und mahnt. Jede Änderung
an einem Beleg landet in einem unveränderbaren Archiv mit Hash-Kette. Es läuft mit Docker auf deinem eigenen Rechner oder
Server, ohne Abo, Lizenz: MIT.

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: Rechnung schreiben, als E-Rechnung senden, Bankzahlung zuordnen, und jede Änderung landet in einer Hash-Kette" width="800"></a>
</p>

**Beta.** Belegbaum ist nicht im produktiven Dauereinsatz erprobt. Es ist **keine** vollständige Buchhaltung und
gibt keine rechtlichen oder steuerlichen Garantien. Die Oberfläche gibt es auf Deutsch und Englisch.

<p align="center">
  <img src="docs/media/dashboard.png" alt="Dashboard mit Umsatz, offenen Rechnungen und nächsten Schritten" width="49%">
  <img src="docs/media/invoice.png" alt="Rechnung mit Positionen, Umsatzsteuer und Zahlungsstand" width="49%">
</p>

## Was Belegbaum kann

- **Angebote und Rechnungen**: Rabatte, Steuermodi, Gutschriften, Anzahlungs- und Schlussrechnungen, wiederkehrende Belege,
  Online-Annahme von Angeboten mit Unterschrift, Auftragsbestätigungen, Lieferscheine ohne Preise, PDF mit **GiroCode** (QR-Code,
  der die Überweisung in der Banking-App des Kunden ausfüllt).
- **E-Rechnungen**: ausgehend XRechnung 3.0 und ZUGFeRD/Factur-X (PDF/A-3b, EN 16931), eingehend per Upload oder aus einem
  IMAP-Postfach. Die Originaldatei wird unverändert archiviert.
- **Zahlungen**: manuell, als Teilzahlung, aus Kontoauszügen (CAMT.053 oder CSV, mit begründeten
  Zuordnungsvorschlägen) und online über Stripe oder PayPal
  (**experimentell**).
- **Umstieg aus einem anderen Programm**: Bereits verschickte Rechnungen kommen als CSV mit Originalnummer und Zahlungsstand herein.
  Offene lassen sich bezahlen und mahnen, und der alte Umsatz zählt nicht doppelt.
- **Mahnwesen** mit Stufen, Gebühren und Verzugszinsen.
- **Ausgaben und Lieferanten**, auch wiederkehrend. Belege mit dem Handy fotografieren oder aus einem Postfach holen; eine Liste
  zeigt, welche noch fehlen. **Projekte, Aufgaben und Zeiterfassung**, abrechenbar auf Rechnungen.
- **GoBD-Werkzeuge**: Hash-Kette, unveränderbares Belegarchiv, Periodensperre, Integritätsprüfung, Prüfer-Export und eine
  Vorlage für die Verfahrensdokumentation.
- **Kleinunternehmer (§ 19 UStG)**, **Skonto** mit Berichtigung der Umsatzsteuer, **Kennzahlen für die
  Umsatzsteuer-Voranmeldung** und **EÜR-Übersicht** nach den Zeilen der amtlichen Vordrucke, **Anlagenverzeichnis mit Abschreibung**, **Kassenbuch**, das bare Zahlungen von selbst übernimmt (keine Registrierkasse, keine TSE), und **DATEV-Export** (alles Vorschau, nicht steuerlich geprüft), CSV, Berichts-Baukasten.
- **Deine Daten gehören dir**: Ein Knopf packt alles, was zu einer Firma gehört, in eine ZIP-Datei: Belege im Original, alle Datensätze,
  Prüfsummen und eine Übersichtsseite, die ohne Belegbaum aufgeht.
- **Kundenportal**, mehrere Firmen je Instanz, Rollen und Rechte je Modul, 2FA auf Wunsch, Anmeldung per Passkey.
- **REST-API** mit OpenAPI-Beschreibung (`/docs`), API-Tokens und Webhooks.
- **Betrieb**: Sicherung und Wiederherstellung in der Oberfläche, Fehlerprotokoll, Prometheus-Metriken und eine Mail an den Betreiber, wenn eine Sicherung scheitert, ein Hintergrundjob steht oder die Platte voll wird.

## Was Belegbaum nicht ist

- **Keine Finanzbuchhaltung.** Es gibt keine doppelte Buchführung, keine fertige EÜR und keinen
  Jahresabschluss, und ans Finanzamt geht nichts. Die Kennzahlen der Umsatzsteuer-Voranmeldung tippst du selbst bei ELSTER ein. Den Rest
  erledigt ein Buchhaltungsprogramm oder die Steuerberatung.
- **Kein PEPPOL**: E-Rechnungen laufen per Datei, Mail oder Postfach.
- **Kein zertifiziertes oder geprüftes Verfahren**, siehe [Rechtlicher Hinweis](#rechtlicher-hinweis).

## Schnellstart mit Docker

Voraussetzung: Docker mit Compose.

```bash
git clone https://github.com/datlippi/belegbaum.git
cd belegbaum

# Eigene Werte setzen. Ohne starkes Secret startet der Container nicht.
cat > .env <<EOF
BELEGBAUM_SECRET=$(openssl rand -hex 32)
PGPASSWORD=$(openssl rand -hex 24)
PGPASSWORD_APP=$(openssl rand -hex 24)
BELEGBAUM_SANDBOX_ONLY=1
EOF

docker compose up -d
```

Öffne <http://127.0.0.1:3000> auf demselben Rechner. Das erste registrierte Konto wird Instanz-Admin.

- **Von anderen Geräten aus geht die Anmeldung nur über HTTPS**: Stelle einen Reverse-Proxy mit TLS davor oder nimm die
  Einrichtung für einen Server weiter unten.
- Ist Port 3000 belegt, schreibe `BELEGBAUM_HOST_PORT=3001` in die `.env`.
- `docker compose up -d --build` baut das Image aus dem Ordner, statt das veröffentlichte zu laden.

## Auf einem eigenen Server

Ein Befehl richtet das Programm, HTTPS (Caddy) und eine leere Instanz unter deiner eigenen Adresse ein. Das erste Konto
legst du danach im Browser mit dem angezeigten Einrichtungscode an.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

Die Instanz baut keine Verbindungen nach außen auf. Willst du Rechnungen aus Belegbaum per Mail verschicken, häng `--online` an.

Voraussetzungen, mehrere Instanzen und Fehlersuche: [`docs/selbst-hosten.md`](docs/selbst-hosten.md).

Synology, Unraid oder Coolify: Dafür gibt es [Vorlagen mit Anleitung](docs/nas-coolify.md). Geprüft sind sie mit
gewöhnlichem Docker, nicht auf den Geräten selbst.

## Ohne Docker

Voraussetzungen: Node.js 22.2 oder neuer, PostgreSQL 14 oder neuer.

```bash
npm install
cp .env.example .env          # PGPASSWORD und BELEGBAUM_SECRET eintragen (openssl rand -hex 32)
# als PostgreSQL-Admin (z. B. sudo -u postgres): Rolle (fragt nach dem Wert von PGPASSWORD) und Datenbank anlegen
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # optional: Demo-Daten, Anmeldung demo@example.org / demo1234
npm start                     # http://localhost:3000
```

Das Demo-Konto ist nur zum lokalen Ausprobieren gedacht.

## Einstellungen, Sicherung, Updates

Alle Einstellungen sind Umgebungsvariablen: [`.env.example`](.env.example) ist die Vorlage, die ganze Liste steht in
[`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). Ändere `BELEGBAUM_SECRET` später nicht mehr, es verschlüsselt
gespeicherte Zugangsdaten. Setze `BELEGBAUM_REGISTRATION=closed`, sobald alle Konten angelegt sind.

Sicherungen laufen in Compose automatisch (alle 24 Stunden) oder unter *Einstellungen → Backups*. Bewahre eine verschlüsselte
Kopie an einem anderen Ort auf: Auf dem eigenen Server erledigt das `deploy/belegbaum-host offsite setup <ort>` jede Nacht und probt jede Woche das
Zurückspielen.

```bash
git pull && docker compose pull belegbaum && docker compose up -d     # Docker Compose
git pull && deploy/belegbaum-host update                              # eigener Server
git pull && npm ci --omit=dev && npm run db:update                    # ohne Docker: vorher den Server anhalten, danach starten
```

Ein Update prüft die Kette, legt eine Sicherung an, migriert und weist nach, dass alle früheren Kettenglieder unverändert
sind. Scheitert die Vorprüfung, bleibt die Datenbank, wie sie war. Einzelheiten und der Weg zurück:
[`docs/betrieb.md`](docs/betrieb.md#updates).

## Projektstand

- Belegbaum wird von einer Person mit Unterstützung durch KI-Werkzeuge entwickelt. Rückmeldungen aus echtem Einsatz sind
  willkommen: [Issue anlegen](https://github.com/DatLippi/belegbaum/issues).
- Unit-, Datenbank-, HTTP- und Oberflächentests laufen in der CI. E-Rechnungen werden dort gegen die offiziellen Regeln
  geprüft, und die Installation wird auf einem leeren System ausprobiert.
- **Stripe und PayPal sind experimentell**: mit nachgebildeten Anbieterantworten getestet, nicht mit echten Konten
  abgenommen. Lies vorher [`docs/zahlungen.md`](docs/zahlungen.md) und lass `BELEGBAUM_SANDBOX_ONLY=1` gesetzt.
- Die steuerliche Darstellung von Anzahlungsrechnungen ist nicht von einer Steuerberatung abgenommen.

Änderungen: [`CHANGELOG.md`](CHANGELOG.md) (englisch). Offene Punkte: [`ROADMAP.md`](ROADMAP.md).

## Rechtlicher Hinweis

Belegbaum ist Software, keine Steuer- oder Rechtsberatung.

- Es gibt **kein Testat, keine Zertifizierung und keine Prüfung** durch Steuerberatung, Wirtschaftsprüfung oder
  Finanzverwaltung. Niemand sichert zu, dass Belege, E-Rechnungen, DATEV-Exporte oder das Archiv den GoBD, dem UStG oder
  anderen Vorschriften genügen.
- Die Pflichten nach GoBD, AO, HGB und UStG trägt, wer Belegbaum betreibt und nutzt. Dazu gehören eine **eigene
  Verfahrensdokumentation**, ein internes Kontrollsystem, die Aufbewahrung und der Datenzugriff bei Prüfungen.
  [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) ist nur eine Vorlage zum Ausfüllen.
- Hash-Kette und WORM-Trigger erschweren Manipulation, schließen sie aber nicht aus: Wer Administratorrechte an der
  Datenbank hat, kann sie umgehen.
- Vor dem produktiven Einsatz mit der eigenen Steuerberatung klären, ob das Verfahren für den Betrieb geeignet ist.
- Die Software wird ohne Gewährleistung bereitgestellt (siehe Lizenz).

## Dokumentation

| Datei | Inhalt |
|---|---|
| [`docs/tutorial.md`](docs/tutorial.md) | Anleitung in elf Kapiteln mit Bildern |
| [`docs/anleitungen/`](docs/anleitungen/README.md) | Anleitungen: E-Rechnung ohne Abo, XRechnung öffnen, Kleinunternehmer und ihre Umsatzgrenzen, unbezahlte Rechnungen, Rechnungsprogramm wechseln, Vergleich mit Lexware Office, sevdesk, Papierkram und FastBill, CAMT.053-Kontoauszug öffnen |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md), [`docs/betrieb.md`](docs/betrieb.md) | Server einrichten; Betrieb, Einstellungen, Sicherung, Updates, Grenzen |
| [`docs/api.md`](docs/api.md) | REST-API |
| [`docs/architektur.md`](docs/architektur.md), [`docs/adr/`](docs/adr/README.md) | Aufbau und Architekturentscheidungen |
| [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md) | Mitarbeit: Ablauf, Tests, Regeln (englisch) |
| [`SECURITY.md`](SECURITY.md) | Sicherheitslücken melden (englisch) |

## Lizenz

[MIT](LICENSE), © The Belegbaum Authors. Mitgelieferte Komponenten Dritter: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
