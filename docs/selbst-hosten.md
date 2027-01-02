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
| Offline-Betrieb | an (mit `--online`: [aus](#rechnungen-per-mail-verschicken)) | Belegbaum baut keine Verbindungen nach außen auf: kein Mailversand, kein Postfach-Abruf, keine Online-Zahlungen, keine Webhooks. Die Knöpfe dafür bleiben sichtbar und zeigen beim Klick ein Pop-up. Rechnungen, PDF, E-Rechnung, Exporte und Sicherungen arbeiten normal; Rechnungen verschickst du als PDF selbst. |
| Feedback | intern | Der Eintrag „Feedback“ steht im Hilfe-Menü (Fragezeichen oben rechts). Meldungen bleiben in der Instanz; lesen mit `belegbaum-host feedback`. |
| Netz | intern | Die Instanz erreicht nur ihre Datenbank und den HTTPS-Eingang. Selbst ein Fehler im Programm kann nichts ins Internet schicken. Mit `--online` kommt ein eigenes Netz mit Internetzugang dazu. |
| Sicherung | täglich | Belegbaum sichert seine Datenbank selbst täglich und behält 14 Stände, aber nur auf demselben Server. Den [zweiten Ort](#sicherung-an-einen-zweiten-ort) richtest du mit einem Befehl ein. |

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

## Rechnungen per Mail verschicken

Neue Instanzen sind offline. Mit `--online` darf eine Instanz Verbindungen nach außen aufbauen: Mails verschicken, das Postfach für
E-Rechnungen abrufen, Online-Zahlungen annehmen und Webhooks zustellen. Die Option gilt für `setup` und `new`:

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org --online
```

Danach trägst du in Belegbaum unter „Einstellungen → E-Mail / SMTP“ die Zugangsdaten deines Mailanbieters ein. Eine bestehende
Instanz schaltest du jederzeit um. Läuft sie, startet sie dabei neu:

```bash
deploy/belegbaum-host online <name>     # Verbindungen nach außen erlauben
deploy/belegbaum-host offline <name>    # wieder sperren
```

Die Wahl steht als `BELEGBAUM_OFFLINE` in `instanz.env` und gilt auch nach `start`, `update` und dem Zurückspielen vom zweiten Ort.
`belegbaum-host list` zeigt sie an.

Nur die Anwendung dieser einen Instanz bekommt Zugang zum Internet, und zwar über ein eigenes Netz. Ihre Datenbank und die anderen
Instanzen bleiben ohne. Ziele, die jemand in Belegbaum einträgt (Mailserver, Postfach, Webhook), dürfen nicht auf interne Adressen
zeigen: nicht auf andere Instanzen, nicht ins lokale Netz, nicht auf die Metadaten-Adresse des Cloud-Anbieters und nicht auf den
Server selbst. Diese Sperre sitzt im Programm, nicht in einer Firewall. Die Adressen des Servers liest `belegbaum-host` bei jedem
Start der Instanz; ändert sich die IP, ruf `belegbaum-host start <name>` auf. Hängt die öffentliche Adresse nicht am Server selbst,
sondern an einem Router oder am Netz des Anbieters (zum Beispiel bei AWS), findet der Befehl sie nicht. Trag sie dann in `instanz.env`
ein: `BELEGBAUM_OUTBOUND_BLOCK=<adresse>`.

Läuft dein Mailserver auf demselben Server oder im lokalen Netz, gib ihn in `instanz.env` frei und starte die Instanz neu:
`BELEGBAUM_OUTBOUND_ALLOW=mail.example.org`.

## Alltag

```bash
deploy/belegbaum-host list              # alle Instanzen mit Adresse und Zustand
deploy/belegbaum-host logs <name>       # Protokoll ansehen (Strg+C beendet)
deploy/belegbaum-host backup <name>     # Datenbank sofort sichern
deploy/belegbaum-host check [<name>]    # Datenbank und Nachweiskette prüfen, ändert nichts
deploy/belegbaum-host feedback [<name>] # Rückmeldungen aus dem Feedback-Knopf
deploy/belegbaum-host stop <name>       # anhalten
deploy/belegbaum-host start <name>      # starten
deploy/belegbaum-host online <name>     # Verbindungen nach außen erlauben, „offline“ sperrt sie wieder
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

Das alles liegt auf demselben Server und hilft nicht, wenn er ausfällt. Dafür gibt es den
[zweiten Ort](#sicherung-an-einen-zweiten-ort).

Zurückspielen: in der Oberfläche unter „Einstellungen → Datensicherung“, oder für eine Datei aus `sicherungen/`:

```bash
deploy/belegbaum-host rollback <name> [/srv/belegbaum/instanzen/<name>/sicherungen/<datei>.dump]
```

`rollback` fragt nach dem Namen, ersetzt die Datenbank vollständig durch die Sicherung (ohne Angabe: nach einem
angehaltenen Update die von davor, sonst die jüngste) und startet die Instanz mit dem Programmstand vor dem letzten
Update.

### Sicherung an einen zweiten Ort

```bash
deploy/belegbaum-host offsite setup <ort>
```

Der Befehl richtet eine verschlüsselte Sicherung aller Instanzen ein, macht gleich die erste und spielt sie zur Probe zurück.
Danach sichert der Server jede Nacht und probt jeden Sonntag das Zurückspielen. Die Arbeit macht [restic](https://restic.net)
(BSD-Lizenz) in einem Container; installieren musst du nichts.

| Ort | Beispiel | Was du brauchst |
|---|---|---|
| Server mit SSH, NAS, Storage Box | `sftp://sicherung@nas.example.org//belegbaum` | Der erste Aufruf zeigt eine Zeile für `~/.ssh/authorized_keys` des Benutzers dort und hält an. Trag sie ein und ruf denselben Befehl noch einmal auf. Anderer Port: `sftp://sicherung@nas.example.org:23//belegbaum` |
| S3-Speicher | `s3:https://s3.example.org/mein-bucket` | Der Befehl fragt nach Zugangskennung und Geheimnis |
| restic-REST-Server | `rest:https://sicherung.example.org/belegbaum` | Der Befehl fragt nach Benutzer und Passwort |
| eingehängtes Laufwerk | `/mnt/sicherung` | Ein Netzlaufwerk oder eine eigene Platte. Eine Platte im selben Server übersteht keinen Brand und keinen Einbruch |

Ein zweiter Ort in einem anderen Gebäude oder bei einem anderen Anbieter schützt am besten.

**Der Schlüssel muss auch außerhalb des Servers liegen.** `offsite setup` zeigt ihn beim Einrichten an. Trag ihn sofort in
einen Passwortmanager ein oder schreib ihn auf und leg ihn zu wichtigen Papieren. Ohne ihn kann niemand die Sicherung lesen, auch du
nicht: Geht der Server mit dem einzigen Exemplar verloren, ist die Sicherung wertlos. Wer Schlüssel und Zugang zum zweiten Ort hat,
kann alles lesen. Solange der Server läuft, zeigt `deploy/belegbaum-host offsite key` ihn wieder an.

**Was gesichert wird:** je Instanz die Datenbank, die Anhänge und `instanz.env` mit allen Passwörtern, dazu `systemmail.env`. Die
täglichen Sicherungen der Anwendung sind nicht dabei, weil sie dieselben Daten enthalten. Übertragen wird nur, was neu ist.
Während der Sicherung liegt ein unkomprimierter Auszug der Datenbank auf dem Server; er braucht bis zum Doppelten ihrer Größe.

**Was die Probe macht:** Sie holt die jüngste Sicherung vom zweiten Ort, spielt sie in eine Wegwerf-Datenbank ein und prüft dort
Hash-Kette, Belegarchiv, Schreibschutz und ob die Dateien der Anhänge da sind. Danach löscht sie alles wieder. Die laufende Instanz fasst sie nicht an.
Zusätzlich liest sie jede Woche ein zufälliges Zwanzigstel aller gespeicherten Daten nach, um Schäden in älteren Ständen zu finden.
Nur nach einer bestandenen Probe werden alte Stände gelöscht: Es bleiben 14 Tage, 8 Wochen und 12 Monate. Ändern kannst du das mit
`OFFSITE_KEEP` in `/srv/belegbaum/offsite/offsite.env`; `off` löscht nie etwas.

**Wenn etwas nicht klappt**, meldet Belegbaum das den Instanz-Admins: Sicherung gescheitert oder älter als zwei Tage, Schlüssel
passt nicht, Probe nicht bestanden oder älter als neun Tage. Mails kommen nur mit eingerichtetem Mailserver, sonst steht es auf dem
Dashboard ([Ausfälle melden](betrieb.md#ausfälle-melden)). Auf dem Server zeigen es diese Befehle:

```bash
deploy/belegbaum-host offsite status          # letzte Ergebnisse
deploy/belegbaum-host offsite backup          # jetzt sichern, nennt den Grund eines Fehlers
deploy/belegbaum-host offsite test            # jetzt proben
deploy/belegbaum-host offsite list [<name>]   # Stände am zweiten Ort
deploy/belegbaum-host offsite forget <name>   # alle Stände einer Instanz am zweiten Ort löschen
deploy/belegbaum-host offsite off             # Timer abschalten, Sicherungen und Schlüssel bleiben
```

Wer in den Server eindringt, kommt mit dessen Zugang auch an den zweiten Ort und kann dort löschen. Dagegen helfen Schnappschüsse
beim Anbieter oder ein Ziel, das nur Anfügen erlaubt (REST-Server mit `--append-only`, dann `OFFSITE_KEEP=off`).

### Ernstfall: neuer Server

Der alte Server ist weg, du hast nur die Sicherung am zweiten Ort und den Schlüssel. Auf einem neuen Server:

1. Docker, `git` und `openssl` [installieren](#was-du-brauchst) und den DNS-Eintrag der Adresse auf den neuen Server umstellen.
2. Programm und HTTPS-Eingang einrichten:

   ```bash
   git clone https://github.com/datlippi/belegbaum.git /opt/belegbaum
   cd /opt/belegbaum
   deploy/belegbaum-host build
   deploy/belegbaum-host proxy admin@example.org
   ```

3. Den zweiten Ort verbinden, mit derselben Angabe wie damals. Der Befehl erkennt die vorhandene Sicherung und fragt nach dem
   Schlüssel; beim Eintippen bleibt er unsichtbar. Bei SFTP zeigt er vorher eine neue Zeile für `authorized_keys`, denn der neue Server hat einen eigenen SSH-Schlüssel.

   Leg vorher keine neue Instanz mit dem alten Namen an, sonst steht die leere Instanz der Sicherung im Weg.

   ```bash
   deploy/belegbaum-host offsite setup sftp://sicherung@nas.example.org//belegbaum
   ```

4. Nachsehen, welche Instanzen dort liegen (Spalte `Host`), und jede zurückholen:

   ```bash
   deploy/belegbaum-host offsite list
   deploy/belegbaum-host offsite restore rechnungen
   ```

`restore` legt die Instanz neu an, prüft Hash-Kette und Archiv und startet sie. Konten, Passwörter und Einstellungen sind die der
Sicherung. Was nach der letzten Sicherung dazukam, fehlt; vergleiche deshalb die letzten Rechnungen mit deinen verschickten Mails.
Ein älterer Stand: `--snapshot <ID>` aus der Liste. Eine andere Adresse: `--address neu.example.org`. Eine vorhandene Instanz
überschreibt `restore` nie. Läuft der alte Server doch noch, halte die Instanz dort an, sonst verschicken beide wiederkehrende
Rechnungen und Mahnungen.

Probier diesen Weg einmal in Ruhe auf einem zweiten Rechner aus, bevor du ihn brauchst.

### Löschen

```bash
deploy/belegbaum-host delete <name>
```

Fragt nach dem Namen und löscht dann Instanz, Datenbank, Anhänge und die Sicherungen auf dem Server. Das lässt sich nicht
rückgängig machen. Am zweiten Ort bleiben die Sicherungen, bis du sie mit `offsite forget <name>` löschst.

## Fehlersuche

| Beobachtung | Ursache und Abhilfe |
|---|---|
| Browser meldet ein Zertifikatsproblem | Der DNS-Eintrag zeigt noch nicht auf den Server, oder Port 80/443 ist gesperrt. Prüfen mit `getent hosts <adresse>`; Protokoll des Eingangs: `docker logs belegbaum-proxy`. |
| `No access to Docker` | Als root ausführen oder den Benutzer in die Gruppe `docker` aufnehmen (danach neu anmelden). |
| Ports 80/443 sind belegt | Ein anderer Webserver läuft. Entweder ihn als Eingang nutzen (Weiterleitung auf den Container `belegbaum-<name>:3000` im Netz `belegbaum-<name>-proxy`) oder `BELEGBAUM_HTTP_PORT`/`BELEGBAUM_HTTPS_PORT` setzen; Zertifikate von Let's Encrypt brauchen dann einen anderen Weg. |
| Instanz startet nicht | `deploy/belegbaum-host logs <name>`; häufig fehlt ein Wert in `instanz.env`. Steht dort „Update procedure aborted“, hat der Start ausstehende Migrationen gefunden und die Prüfung nicht bestanden: `deploy/belegbaum-host check <name>`. |
| `start` meldet „The last update of … was halted“ | Im Instanzordner liegt `UPDATE-ANGEHALTEN`; die Instanz läuft mit dem vorherigen Stand, bis ein `update` gelingt. |
| `offsite` meldet „Not enough space“ | Der Auszug der Datenbank oder die Probe passt nicht auf die Platte. Platz schaffen, die Zahl steht in der Meldung. |
| Probe meldet „The program image is older than this script“ | Nach `git pull` fehlt noch `deploy/belegbaum-host update`. |
| Datenordner anderswo | `BELEGBAUM_HOME=/pfad deploy/belegbaum-host …` (bei jedem Aufruf setzen). |

Mehr zu Einstellungen, Überwachung und Grenzen: [`betrieb.md`](betrieb.md).
