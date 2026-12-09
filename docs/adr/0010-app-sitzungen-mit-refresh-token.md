# ADR-0010: App-Sitzungen mit kurzlebigem Zugriffs-Token und rotierendem Refresh-Token

- **Status:** Angenommen
- **Datum:** 2026-10-06

## Kontext

Die Begleit-App für Mobilgeräte (nicht Teil dieses Repositorys) braucht eine Anmeldung, die auf einem Telefon dauerhaft
angemeldet bleibt, ohne ein langlebiges Geheimnis offen mitzuschicken. Bisher gab es zwei Wege:

- **Login-JWT** (`POST /api/auth/login`): 30 Tage gültig, gedacht als HttpOnly-Cookie. Das zusätzlich ausgelieferte Feld
  `token` ist veraltet. Ein abgegriffenes Token wäre bis zu 30 Tage nutzbar, und es gibt keine Geräteübersicht.
- **API-Tokens** (`blb_…`): für Integrationen, unbefristet, ohne Konto-Aktionen (`denyApiToken`) und nur mit Passwort
  (bei 2FA zusätzlich Code) anzulegen. Für einen Menschen am Telefon ungeeignet.

## Entscheidung

- **Eigene App-Anmeldung** `POST /api/auth/app/login` mit derselben Prüfung wie der Browser-Login (`checkCredentials` in
  `src/routes/auth.js`: Login-Sperre, Mail-Bestätigung, 2FA mit Einmal-Codes). Es wird **kein Cookie** gesetzt.
- Die Antwort enthält ein **Zugriffs-Token** (JWT, 15 Minuten, mit `tv`, `jti` und `sid` = App-Sitzung) und ein
  **Refresh-Token** (`blr_` + 32 Zufallsbytes). In der Tabelle `app_sessions` steht nur dessen SHA-256.
- **Rotation:** `POST /api/auth/app/refresh` ersetzt das Refresh-Token bei jedem Aufruf in einem einzigen `UPDATE`.
  Das ersetzte Token bleibt als `prev_hash` gespeichert. Wird es erneut vorgelegt, gilt es als abgegriffen, und die
  ganze Sitzung wird gesperrt. Eine Kulanzfrist für doppelt gesendete Erneuerungen gibt es bewusst nicht: Die App
  erneuert nacheinander. Geht die Antwort verloren, meldet sich der Benutzer neu an.
- **Laufzeit:** Ohne Nutzung läuft eine Sitzung nach 30 Tagen ab, spätestens 180 Tage nach der Anmeldung.
- **Widerruf:**
  - `bumpTokenVersion()` beendet zusätzlich alle App-Sitzungen. Das betrifft Passwort- und E-Mail-Wechsel, 2FA an/aus
    und „überall abmelden“.
  - Der Refresh prüft außerdem `token_version`.
  - `sessionUser()` lehnt Zugriffs-Tokens ab, deren App-Sitzung beendet ist. Ein abgemeldetes Gerät verliert den
    Zugriff also sofort und nicht erst nach 15 Minuten.
  - `POST /api/auth/logout` mit einem App-Zugriffs-Token beendet auch die App-Sitzung.
  - Ändert jemand aus der App heraus Passwort, E-Mail oder 2FA, setzt `renewSession()` **kein** Browser-Cookie. Sonst
    entstünde eine 30-Tage-Sitzung außerhalb der Geräteliste. Die App meldet sich danach neu an.
- **Geräteliste:** `GET/DELETE /api/auth/app/sessions[/:id]`, nur für eigene Sitzungen und nicht per API-Token. Sitzungen
  mit veralteter Token-Version erscheinen nicht, etwa nach einer Wiederherstellung.
- App-Sitzungen gelten als **Benutzer-Sitzung**, nicht als API-Token. Konto-Aktionen sind damit möglich wie im Browser.
- Die Firma wählt die App je Anfrage mit `X-Company-Id`. Fremde Firmen-IDs ignoriert `resolveCompany()` wie bisher.

## Konsequenzen

- Mit dem Zugriffs-Token kommt eine Datenbankabfrage je Anfrage hinzu (`app_sessions` nach Primärschlüssel). Sie gilt nur
  für App-Anfragen.
- Ein gestohlenes Zugriffs-Token ist höchstens 15 Minuten nutzbar. Ein gestohlenes Refresh-Token fällt bei der nächsten
  Erneuerung durch das echte Gerät auf.
- Das Refresh-Token muss in der App im sicheren Speicher liegen des Betriebssystems.
- `/api/auth/app/*` liegt unter dem Auth-Rate-Limit (Standard 30/min) – bei 15 Minuten Token-Laufzeit unkritisch.
- Das veraltete Feld `token` beim Browser-Login bleibt vorerst bestehen. Die App nutzt es nicht.
