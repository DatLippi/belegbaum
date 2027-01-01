# Belegbaum selbst hosten

Diese Anleitung bringt Belegbaum auf einen eigenen Server, erreichbar unter einer eigenen Adresse mit HTTPS. Du
brauchst dafür ein Terminal, einen SSH-Zugang zum Server und etwa 20 Minuten. Programmieren musst du nicht.

Alles läuft über einen Befehl: `deploy/belegbaum-host`. Er baut das Programm, startet den HTTPS-Eingang (Caddy), legt
Instanzen an und sichert sie. Eine Instanz ist ein vollständiges Belegbaum mit eigener Datenbank. Auf einem Server
können mehrere Instanzen laufen, zum Beispiel eine je Firma; sie sehen sich gegenseitig nicht.

Befehle und Ausgaben sind seit dem 28.12.2026 englisch. Die früheren deutschen Namen gelten weiter, zum Beispiel in
Timern ([Liste](betrieb.md#frühere-namen)).

Du hast ein Synology-NAS, einen Unraid-Server oder Coolify? Dafür gibt es
[eigene Vorlagen](nas-coolify.md).

## Was du brauchst

- Einen Linux-Server mit öffentlicher IP-Adresse, 1 GB RAM reichen für eine Instanz (je weitere etwa 150 MB), z. B.
  Ubuntu oder Debian.
- Eine Adresse (Domain oder Subdomain), z. B. `rechnungen.example.org`, deren DNS-Eintrag (A-Record) auf die IP des
  Servers zeigt. Das stellst du bei deinem Domain-Anbieter ein; es kann einige Minuten dauern, bis es wirkt.
- Die Ports 80 und 443 sind auf dem Server frei und von außen erreichbar (Firewall).
- Docker mit dem Compose-Plugin, `git` und `openssl`.

Docker installieren (Ubuntu/Debian, als root):

```bash
curl -fsSL https://get.docker.com | sh
apt-get install -y git openssl
```

## Einrichten in einem Schritt

Als root auf dem Server:

```bash
git clone https://github.com/datlippi/belegbaum.git /opt/belegbaum
cd /opt/belegbaum
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

Die zwei Angaben sind:

1. die Adresse, unter der Belegbaum erreichbar sein soll,
2. eine Mailadresse für Let's Encrypt (dorthin gehen nur Hinweise zu ablaufenden Zertifikaten).

Belegbaum startet leer. Am Ende steht ein **Einrichtungscode** im Terminal. Öffne die Adresse im Browser: Die Seite
zeigt die Ersteinrichtung. Trage deinen Namen, deine Firma, deine Mailadresse, ein Passwort und den Code ein. Dieses
erste Konto verwaltet die Installation (Sicherungen, Überwachung, weitere Mitarbeitende). Danach ist die Registrierung
geschlossen; der Code gilt nur, solange es noch kein Konto gibt. Vergessen? `deploy/belegbaum-host setup-code <name>`.

## Was dabei eingestellt wird

| Einstellung | Wert | Bedeutung |
|---|---|---|
| Registrierung | geschlossen | Nur die Ersteinrichtung mit Einrichtungscode; weitere Personen lädst du in der Oberfläche als Mitarbeitende ein. Der Link „Registrieren“ bleibt sichtbar und erklärt per Pop-up, dass es hier nicht geht. |
| Offline-Betrieb | an | Belegbaum baut keine Verbindungen nach außen auf: kein Mailversand, kein Postfach-Abruf, keine Online-Zahlungen, keine Webhooks. Die Knöpfe dafür bleiben sichtbar und zeigen beim Klick ein Pop-up. Rechnungen, PDF, E-Rechnung, Exporte und Sicherungen arbeiten normal; Rechnungen verschickst du als PDF selbst. |
| Feedback | intern | Der Eintrag „Feedback“ steht im Hilfe-Menü (Fragezeichen oben rechts). Meldungen bleiben in der Instanz; lesen mit `belegbaum-host feedback`. |
| Netz | intern | Die Instanz erreicht nur ihre Datenbank und den HTTPS-Eingang. Selbst ein Fehler im Programm kann nichts ins Internet schicken. |
| Sicherung | täglich | Belegbaum sichert seine Datenbank selbst täglich und behält 14 Stände. |

Alle Einstellungen einer Instanz stehen in `/srv/belegbaum/instanzen/<name>/instanz.env`. Die Datei enthält
Passwörter und darf nicht weitergegeben werden. Nach einer Änderung: `deploy/belegbaum-host start <name>`.
Die Anwendung verbindet sich mit der Datenbank-Rolle `belegbaum_app` (`PGUSER_APP`), die keine Superuser-Rechte hat;
`belegbaum-host` legt sie bei `new` an und stellt ältere Instanzen beim nächsten `update` um.

## Weitere Instanzen und Konten

```bash
deploy/belegbaum-host new firma-b firma-b.example.org                 # zweite Instanz, gibt ihren Einrichtungscode aus
deploy/belegbaum-host new firma-c firma-c.example.org --notice "Testbetrieb"   # mit Hinweiszeile unten
deploy/belegbaum-host new test-anna anna.beta.example.org --beta      # Beta: Hinweiszeile und „Beta: nicht möglich“
```

Gib der Person, die die Instanz nutzt, Adresse und Einrichtungscode; sie legt ihr Konto selbst an.

`--beta` setzt die Zeile „Beta-Testlauf · keine Transaktionen möglich“ und den Pop-up-Text „Beta-Testlauf: Diese
Funktion ist hier nicht möglich.“ Eigene Texte: `--notice "…"` und `--blocked-text "…"`. Außerdem bietet eine
Beta-Instanz nur Überweisung als Zahlungsart an; Stripe und PayPal sind ausgeblendet (`BELEGBAUM_GATEWAYS=bank_transfer`
in `instanz.env`; leer bietet alle an).

Abkürzung für Betreiber: `deploy/belegbaum-host account <name> <mail> [anzeigename]` legt ein Konto direkt an und zeigt
ein Passwort an. Das ersetzt die Ersteinrichtung im Browser und ist sonst nicht nötig.

Für jede Adresse braucht es einen DNS-Eintrag auf den Server. Bei vielen Instanzen lohnt ein Platzhalter-Eintrag
(`*.belegbaum.example.org`), dann genügt `new`.

Der Name einer Instanz besteht aus Kleinbuchstaben, Ziffern und Bindestrichen. Bei `setup` ist es der erste Teil
der Adresse (`rechnungen`).

`--online` beim Anlegen lässt ausgehende Verbindungen zu (Mailversand über einen eigenen SMTP-Server, Postfach-Abruf
für E-Rechnungen, Online-Zahlungen). Die Instanz hängt dann zusätzlich an einem Netz mit Internetzugang; dafür in
`deploy/instance.compose.yml` beim Dienst `app` ein Netz ohne `internal` ergänzen.

## Alltag

```bash
deploy/belegbaum-host list              # alle Instanzen mit Adresse und Zustand
deploy/belegbaum-host logs <name>       # Protokoll ansehen (Strg+C beendet)
deploy/belegbaum-host backup <name>     # Datenbank sofort sichern
deploy/belegbaum-host check [<name>]    # Datenbank und Nachweiskette prüfen, ändert nichts
deploy/belegbaum-host feedback [<name>] # Rückmeldungen aus dem Feedback-Knopf
deploy/belegbaum-host stop <name>       # anhalten
deploy/belegbaum-host start <name>      # starten
```

### Feedback

Der Eintrag „Feedback“ im Hilfe-Menü nimmt Fehler, Störendes und Ideen auf, samt der Seite, auf der die Person gerade war.
`BELEGBAUM_FEEDBACK` in `instanz.env` legt fest, wohin das geht: `internal` (Standard, bleibt in der Instanz),
eine https-Adresse (z. B. die Issue-Seite des Projekts auf GitHub; der Knopf öffnet sie) oder `off`.
Der Dialog nennt als Empfänger, wer die Instanz betreibt; mit `BELEGBAUM_FEEDBACK_NAME=Muster GmbH` steht dort dieser Name.

Per Mail benachrichtigt: Läuft auf dem Server ein eigener Mailserver, legt man einmal `/srv/belegbaum/systemmail.env`
an (nur root lesbar), etwa

```bash
BELEGBAUM_SMTP_HOST=mail.example.org      # Name des Mailservers im Mailnetz, passend zu seinem Zertifikat
BELEGBAUM_SMTP_PORT=25
BELEGBAUM_SMTP_FROM=belegbaum@example.org
BELEGBAUM_MAIL_NETWORK=belegbaum-mail     # internes Docker-Netz, an dem auch der Mailserver hängt
```

und legt Instanzen mit `belegbaum-host new <name> <adresse> --feedback-mail feedback@example.org` an. Jede
Rückmeldung kommt dann zusätzlich als Mail. Der Mailserver hängt mit dem Alias aus `BELEGBAUM_SMTP_HOST` am selben
Netz (bei docker-mailserver: `networks` in dessen Compose-Datei). Bestehende Instanzen bekommen die Zeilen von Hand in
`instanz.env` und werden mit `belegbaum-host start <name>` neu gestartet.

### Aktualisieren

```bash
cd /opt/belegbaum
git pull
deploy/belegbaum-host update
```

`update` baut das Programm neu und geht dann jede Instanz einzeln durch:

1. Datenbank sichern (`sicherungen/belegbaum-<name>-<zeit>.dump`) und die Anwendung anhalten.
2. Mit dem neuen Programmstand in einem Einmal-Container: Kette und Belegarchiv prüfen, App-Sicherung anlegen,
   Datenbank anpassen (Migrationen), danach nachweisen, dass alle Kettenglieder von vorher unverändert sind, und das
   Update in der Kette jeder Firma vermerken.
3. Die Instanz mit dem neuen Stand starten.

So sieht ein Durchlauf aus:

```text
== kanzlei
› Stopping the application …
› Backed up: /srv/belegbaum/instanzen/kanzlei/sicherungen/belegbaum-kanzlei-2026-12-07-121535.dump (224K)
  ✓ Pre-check     Chain intact: 1 company, 5 chain links, 0 archive versions, deep check.
  ✓ Backup        Backed up: belegbaum-20261207-111536-update.tar.gz (34 KB)
  ✓ Migrations    2 migrations applied: 0041_feedback, 0042_user_look
  ✓ Post-check    Chain unchanged and intact (1 company, deep check), write protection active.
  ✓ Record        Update recorded in the chain of every company (1 new link system.update).
› kanzlei is running with the new version.

Update finished: 1 updated
```

Geht etwas schief, entscheidet der Zeitpunkt:

| Zeitpunkt | Was `update` tut | Was du tust |
|---|---|---|
| Vorprüfung nicht bestanden (Datenbank unverändert) | startet die Instanz wieder mit dem **vorherigen** Programmstand (`belegbaum:vorher-<name>`) und legt `UPDATE-ANGEHALTEN` in den Instanzordner; `start` nutzt dann ebenfalls den vorherigen Stand | Befund ansehen: `belegbaum-host check <name>`; danach `update` erneut |
| nach einer Änderung an der Datenbank | lässt die Instanz **angehalten**; die Marke merkt sich die Sicherung von vor dem Update | Ursache beheben und `update` erneut (setzt fort, ohne den halben Stand zu sichern), oder `belegbaum-host rollback <name>`: spielt die Sicherung von vor dem Update ein und startet mit dem vorherigen Stand |

`update` endet mit Exit-Code 0 nur, wenn alle Instanzen aktualisiert sind. Die letzten Läufe einer Instanz zeigt
`belegbaum-host update-log <name>`. Das vorherige Programm-Image gibt es je Instanz (`belegbaum:vorher-<name>`,
Präfix über `BELEGBAUM_IMAGE_PREVIOUS`); es wird beim nächsten `update` überschrieben, außer die Instanz ist angehalten.
Die Sicherung entsteht erst, nachdem die Anwendung angehalten ist; so enthält sie keine Schreibzugriffe, die beim
Zurückspielen verloren gingen.

### Regelmäßig prüfen

`belegbaum-host check` prüft Datenbank, Schreibschutz und Nachweiskette aller Instanzen und endet mit Exit-Code 0
nur, wenn alles stimmt. Wöchentlich per systemd (als root, Pfad zum Checkout anpassen):

```ini
# /etc/systemd/system/belegbaum-pruefen.service
[Unit]
Description=Belegbaum: Datenbank und Nachweiskette prüfen
[Service]
Type=oneshot
ExecStart=/opt/belegbaum/deploy/belegbaum-host check

# /etc/systemd/system/belegbaum-pruefen.timer
[Timer]
OnCalendar=Mon 06:00
Persistent=true
[Install]
WantedBy=timers.target
```

`systemctl enable --now belegbaum-pruefen.timer`; Befunde stehen in `journalctl -u belegbaum-pruefen`, ein
fehlgeschlagener Lauf erscheint in `systemctl --failed`.

**Siegel:** `belegbaum-host seal <name> --json > siegel-$(date +%F).json` hält den letzten Hash von Kette und
Belegarchiv jeder Firma fest. Zusammen mit der externen Sicherung aufbewahren. Später prüft
`belegbaum-host seal <name> --compare < siegel-….json`, ob alle Einträge bis zu diesem Stand unverändert sind –
auch dann, wenn jemand die Kette vollständig neu geschrieben hätte.

### Sichern

Jede Instanz liegt vollständig in `/srv/belegbaum/instanzen/<name>/`:

- `data/` – Anhänge und die täglichen Sicherungen der Anwendung (`data/backups/`),
- `sicherungen/` – Sicherungen von `belegbaum-host backup` und `update`,
- `pgdata/` – die laufende Datenbank (zum Sichern die Dateien aus `data/backups/` und `sicherungen/` nehmen, nicht
  diesen Ordner).

Kopiere `/srv/belegbaum` regelmäßig auf einen anderen Rechner oder Speicher, z. B. mit `borg` oder `restic`. Eine
Sicherung auf demselben Server schützt nicht vor einem Ausfall des Servers.

Zurückspielen: in der Oberfläche unter „Einstellungen → Datensicherung“, oder für eine Datei aus `sicherungen/`:

```bash
deploy/belegbaum-host rollback <name> [/srv/belegbaum/instanzen/<name>/sicherungen/<datei>.dump]
```

`rollback` fragt nach dem Namen, ersetzt die Datenbank vollständig durch die Sicherung (ohne Angabe: nach einem
angehaltenen Update die von davor, sonst die jüngste) und startet die Instanz mit dem Programmstand vor dem letzten
Update.

### Löschen

```bash
deploy/belegbaum-host delete <name>
```

Fragt nach dem Namen und löscht dann Instanz, Datenbank, Anhänge und Sicherungen. Das lässt sich nicht rückgängig
machen.

## Fehlersuche

| Beobachtung | Ursache und Abhilfe |
|---|---|
| Browser meldet ein Zertifikatsproblem | Der DNS-Eintrag zeigt noch nicht auf den Server, oder Port 80/443 ist gesperrt. Prüfen mit `getent hosts <adresse>`; Protokoll des Eingangs: `docker logs belegbaum-proxy`. |
| `No access to Docker` | Als root ausführen oder den Benutzer in die Gruppe `docker` aufnehmen (danach neu anmelden). |
| Ports 80/443 sind belegt | Ein anderer Webserver läuft. Entweder ihn als Eingang nutzen (Weiterleitung auf den Container `belegbaum-<name>:3000` im Netz `belegbaum-<name>-proxy`) oder `BELEGBAUM_HTTP_PORT`/`BELEGBAUM_HTTPS_PORT` setzen; Zertifikate von Let's Encrypt brauchen dann einen anderen Weg. |
| Instanz startet nicht | `deploy/belegbaum-host logs <name>`; häufig fehlt ein Wert in `instanz.env`. Steht dort „Update procedure aborted“, hat der Start ausstehende Migrationen gefunden und die Prüfung nicht bestanden: `deploy/belegbaum-host check <name>`. |
| `start` meldet „The last update of … was halted“ | Im Instanzordner liegt `UPDATE-ANGEHALTEN`; die Instanz läuft mit dem vorherigen Stand, bis ein `update` gelingt. |
| Datenordner anderswo | `BELEGBAUM_HOME=/pfad deploy/belegbaum-host …` (bei jedem Aufruf setzen). |

Mehr zu Einstellungen, Überwachung und Grenzen: [`betrieb.md`](betrieb.md).
