# Belegbaum auf Synology, Unraid oder Coolify installieren

Für diese drei Systeme gibt es fertige Vorlagen. Sie laden das veröffentlichte Image, du musst nichts bauen und das
Projekt nicht herunterladen. Hast du stattdessen einen gewöhnlichen Linux-Server, nimm
[Belegbaum selbst hosten](selbst-hosten.md); dort erledigt ein Befehl alles.

**Was geprüft ist:** Unsere automatischen Tests starten jede Vorlage mit gewöhnlichem Docker auf einem leeren Linux-System,
legen das erste Konto an, schreiben eine Rechnung, erzeugen das PDF und eine Sicherung und starten neu.

**Was nicht geprüft ist:** Wir haben keine dieser Vorlagen auf einem echten Synology-NAS, einem Unraid-Server oder in Coolify
ausprobiert. Die Klickwege stammen aus Dokumentation und Quellcode der Hersteller und aus Anleitungen Dritter; Menüs können
bei dir anders heißen. Klappt etwas nicht oder klappt alles, schreib es uns bitte als
[Issue](https://github.com/DatLippi/belegbaum/issues).

## Vorher lesen

- **Du brauchst eine Adresse mit HTTPS.** Über `http://192.168.…:3000` öffnet sich zwar die Seite, aber anmelden kannst du
  dich nicht. Das HTTPS übernimmt der Reverse-Proxy deines Systems.
- **64-Bit-Prozessor** (Intel, AMD oder ARM64). Ältere NAS-Modelle mit 32-Bit-ARM gehen nicht.
- **Passwörter** erzeugst du am besten mit einem Passwortmanager: nur Buchstaben und Ziffern, für jedes Feld ein anderes.
- **`BELEGBAUM_SECRET`** verschlüsselt gespeicherte Zugangsdaten. Bewahre eine Kopie außerhalb des Geräts auf und ändere den
  Wert später nicht. Ohne ihn lassen sich diese Zugangsdaten auch aus einer Sicherung nicht mehr lesen.
- **Einrichtungscode:** Die Registrierung ist geschlossen. Das erste Konto legst du mit dem Code an, den du selbst festlegst
  (bei Coolify wird er erzeugt). Alle weiteren Personen lädst du unter *Einstellungen → Team* ein.
- **Nur im Heimnetz** ist sicherer als eine Adresse, die das ganze Internet erreicht. Für unterwegs reicht oft ein VPN.

## Synology

Voraussetzung: DSM 7.2 oder neuer mit dem Paket **Container Manager**.

1. Lege in der File Station den Ordner `docker/belegbaum` an, darin zwei leere Ordner: `data` und `pgdata`. Fehlen sie, startet
   das Projekt nicht.
2. Lade [`compose.yml`](../deploy/synology/compose.yml) und [`example.env`](../deploy/synology/example.env) herunter (auf der
   Seite der Datei: „Download raw file“).
3. Öffne `example.env` in einem Texteditor, fülle die leeren Zeilen aus und trage deine Adresse ein. Speichere die Datei als
   `.env` (mit Punkt am Anfang, ohne `.txt` am Ende).
4. Lade `compose.yml` und `.env` in den Ordner `docker/belegbaum` hoch.
5. Container Manager → **Projekt** → **Erstellen**: Name `belegbaum`, als Pfad den Ordner `docker/belegbaum`, vorhandene
   `compose.yml` verwenden. Das Web-Portal der Web Station brauchst du nicht. Der Container `db-role` beendet sich nach wenigen
   Sekunden, das ist richtig so.
6. Systemsteuerung → **Anmeldeportal** → **Erweitert** → **Reverse Proxy** → **Erstellen**: Quelle HTTPS, deine Adresse, Port
   443. Ziel HTTP, `localhost`, Port 3000 (oder dein `BELEGBAUM_HOST_PORT`).
7. Unter Systemsteuerung → **Sicherheit** → **Zertifikat** ein Zertifikat für die Adresse holen und ihr zuordnen.
8. Öffne deine Adresse und lege mit dem Einrichtungscode das erste Konto an.

**Aktualisieren:** Zuerst eine Sicherung unter *Einstellungen → Datensicherung* anlegen. Dann in `.env` bei
`BELEGBAUM_VERSION` die neue Versionsnummer eintragen und im Projekt **Stoppen**, **Aktion → Bereinigen** und
**Aktion → Erstellen** wählen. Deine Daten liegen in `data` und `pgdata` und bleiben dabei erhalten.

## Unraid

Unraid verwaltet jeden Container einzeln, deshalb gibt es zwei Vorlagen: eine für die Datenbank und eine für Belegbaum. In den
Community Applications stehen sie nicht.

### 1. Netz und Vorlagen

Im Unraid-Terminal:

```bash
docker network create belegbaum
cd /boot/config/plugins/dockerMan/templates-user
wget -O my-belegbaum-db.xml https://raw.githubusercontent.com/DatLippi/belegbaum/main/deploy/unraid/belegbaum-db.xml
wget -O my-belegbaum.xml https://raw.githubusercontent.com/DatLippi/belegbaum/main/deploy/unraid/belegbaum.xml
```

Damit Unraid das Netz nach einem Neustart behält, stelle unter **Settings → Docker** (erweiterte Ansicht) „Preserve user defined
networks“ auf **Yes**. Dafür muss der Docker-Dienst kurz angehalten sein.

### 2. Datenbank

**Docker → Add Container**, bei **Template** `belegbaum-db` wählen. Trage zwei verschiedene Passwörter ein und bestätige mit
**Apply**. Das zweite („Application password“) brauchst du gleich noch einmal.

### 3. Datenbank-Rolle

Belegbaum meldet sich an der Datenbank mit einer eigenen Rolle ohne Sonderrechte an. Dieser Befehl legt sie an; das Passwort
liest er aus dem Container, du musst nichts anpassen:

```bash
docker run --rm --entrypoint cat ghcr.io/datlippi/belegbaum:latest /app/scripts/db-app-role.sql |
  docker exec -i belegbaum-db sh -c '
    { printf "\\\\set app_password %s\n" "${PGPASSWORD_APP:?}"; cat; } |
      psql -q -U belegbaum -d belegbaum -v app_role=belegbaum_app'
```

In der Ausgabe steht eine Zeile, die mit `Done: belegbaum_app` beginnt.

### 4. Belegbaum

**Docker → Add Container**, Vorlage `belegbaum`. Trage deine Adresse mit `https://`, das „Application password“ von eben, das
Secret und einen Einrichtungscode ein, dann **Apply**.

Leite in deinem Reverse-Proxy (zum Beispiel Nginx Proxy Manager oder SWAG) die Adresse auf `http://<IP des Servers>:3000`
weiter. Öffne die Adresse und lege mit dem Einrichtungscode das erste Konto an. In der Docker-Liste muss `belegbaum-db` über
`belegbaum` stehen, damit die Datenbank zuerst startet.

Hinter dem Proxy sieht Belegbaum alle Besucher unter derselben IP-Adresse. Die Bremse gegen massenhafte Anmeldeversuche gilt dann
für alle gemeinsam. Setze „Trust the proxy“ (unter **Show more settings**) auf `1`, wenn niemand außer dem Proxy den Port 3000
erreicht. Am einfachsten geht das, wenn der Proxy-Container ebenfalls im Netz `belegbaum` hängt
(`docker network connect belegbaum <Name des Proxy-Containers>`) und auf `http://belegbaum:3000` weiterleitet; den Eintrag „Port“
entfernst du dann aus der Vorlage. Ist der Port weiter offen, lass das Feld leer, sonst lassen sich IP-Adressen fälschen.

**Aktualisieren:** Zuerst eine Sicherung unter *Einstellungen → Datensicherung* anlegen, dann in der Docker-Liste
**Check for Updates** und bei `belegbaum` **apply update**.

## Coolify

1. Im Projekt **Create New Resource** → **Docker Compose Empty** wählen, den Inhalt von
   [`compose.yml`](../deploy/coolify/compose.yml) einfügen und speichern.
2. Beim Dienst `belegbaum` deine Domain mit `https://` eintragen. Der Port 3000 im Container ist in der Vorlage schon angegeben.
3. Unter **Environment Variables** stehen die erzeugten Passwörter. Prüfe, dass `SERVICE_URL_BELEGBAUM` deine Adresse mit
   `https://` zeigt. Kopiere `SERVICE_PASSWORD_64_SECRET` an einen sicheren Ort und notiere `SERVICE_PASSWORD_SETUPCODE`, das ist
   dein Einrichtungscode.
4. **Deploy**. Der Container `db-role` beendet sich nach wenigen Sekunden, das ist richtig so.
5. Öffne deine Adresse und lege mit dem Einrichtungscode das erste Konto an.

**Aktualisieren:** Zuerst eine Sicherung unter *Einstellungen → Datensicherung* anlegen, dann **Pull latest and restart**.

## Weitere Einstellungen

Alle Einstellungen stehen unter [Betrieb](betrieb.md#umgebungsvariablen), zum Beispiel der Mailserver für „Passwort vergessen“.
Auf Synology trägst du sie zusätzlich in `.env` ein und erstellst das Projekt neu. Auf Unraid stehen die Felder für den Mailserver
unter den erweiterten Einstellungen, alles andere fügst du mit **Add another Path, Port, Variable** hinzu. In Coolify füllst du
die Werte `BELEGBAUM_SMTP_…` unter **Environment Variables** aus; für alles andere ergänzt du beim Dienst `belegbaum` in der
`compose.yml` je eine Zeile unter `environment`. Wer Belegbaum mit einer älteren Vorlage eingerichtet hat, fügt auch die Werte für
den Mailserver so hinzu.

## Sicherung

Belegbaum sichert sich jeden Tag selbst und behält 14 Stände. Sie liegen auf demselben Gerät und helfen nicht, wenn es ausfällt.
Kopiere sie regelmäßig woandershin:

| System | Ordner mit den Sicherungen |
|---|---|
| Synology | `docker/belegbaum/data/backups` |
| Unraid | `/mnt/user/appdata/belegbaum/data/backups` |
| Coolify | Volume `belegbaum-data`, darin `backups` |

Den Ordner `pgdata` im laufenden Betrieb zu kopieren ergibt keine brauchbare Sicherung. Zum Wiederherstellen auf einem neuen Gerät
brauchst du die Sicherungsdatei und dasselbe `BELEGBAUM_SECRET`.

## Wenn ein Update scheitert

Notiere vor jedem Update die laufende Version. Vor einer Änderung an der Datenbank legt Belegbaum selbst eine Sicherung an. Geht
danach etwas schief, startet der Container nicht mehr, und das Protokoll nennt die Ursache und den Namen der Sicherung
(`belegbaum-…-update.tar.gz`). Steht dort, dass die Datenbank unverändert ist, genügt es, die vorherige Version einzutragen: bei
Synology und Coolify als `BELEGBAUM_VERSION`, bei Unraid im Feld **Repository** statt `latest`.

Sonst gibt es zwei Wege, beide im Terminal: das Update fortsetzen oder zur Sicherung zurückkehren. Die Befehle, die das Protokoll
nennt, passen für Synology (per SSH im Projektordner, mit `sudo`). In Coolify heißen die Container anders; suche dort mit
`docker ps -a` den Namen und nimm die folgenden Befehle mit diesem Namen statt `belegbaum` und dem Netz aus
`docker inspect`.

Auf Unraid setzt du das Update so fort:

```bash
docker stop belegbaum
docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' belegbaum > /tmp/belegbaum.env
docker run --rm --network belegbaum --env-file /tmp/belegbaum.env --volumes-from belegbaum \
  ghcr.io/datlippi/belegbaum:latest npm run db:update
rm /tmp/belegbaum.env
docker start belegbaum
```

Für den Rückweg ersetzt du `npm run db:update` durch
`node scripts/maintenance.js rollback <Name der Sicherung> --yes` und trägst vor dem Start die vorherige Version ein. Der
Befehl ersetzt die ganze Datenbank durch die Sicherung und nennt vorher, was dabei verloren geht. Mehr dazu:
[Updates](betrieb.md#updates).

## Wenn etwas nicht klappt

| Beobachtung | Ursache und Abhilfe |
|---|---|
| Die Anmeldeseite verlangt HTTPS | Du hast die Seite über `http://` geöffnet. Nimm die Adresse deines Reverse-Proxys. |
| Der Einrichtungscode wird nicht angenommen | Er gilt nur, solange es kein Konto gibt. Achte auf Leerzeichen beim Kopieren. |
| `db-role` meldet `may only contain letters and digits` | Im Passwort der Anwendung steht ein Sonderzeichen. Ändere es und starte neu. |
| `password authentication failed for user "belegbaum"` | Die Datenbank merkt sich `PGPASSWORD` vom ersten Start. Trage den alten Wert wieder ein. |
| `password authentication failed for user "belegbaum_app"` (Unraid) | Schritt 3 fehlt, oder das Passwort ist in beiden Vorlagen verschieden. |
| Synology: Projekt startet nicht, „Bind mount failed“ | Die Ordner `data` und `pgdata` fehlen. |
| Synology: Belegbaum erreicht die Datenbank nicht | Die DSM-Firewall blockiert eventuell das Docker-Netz. Erlaube dessen Adressbereich. |
| Port 3000 ist belegt | Synology: `BELEGBAUM_HOST_PORT` in `.env` ändern. Unraid: das Feld „Port“. Danach den Reverse-Proxy anpassen. |

Grenzen des Programms und alles Weitere: [Betrieb](betrieb.md).
