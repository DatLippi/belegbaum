# ADR-0012: Push-Benachrichtigungen für die Begleit-App

- **Status:** Angenommen
- **Datum:** 2026-10-07

## Kontext

Die Begleit-App für Mobilgeräte soll Ereignisse melden, die Menschen sonst erst beim Öffnen sehen: eine Zahlung ist eingegangen, ein Kunde hat
ein Angebot angenommen, eine Rechnung ist überfällig, eine E-Rechnung wurde aus dem Postfach erfasst. Der Versand läuft über
Firebase Cloud Messaging (FCM, HTTP v1). Offen waren: Wer darf was bekommen? Was steht in der Nachricht? Was passiert ohne
FCM-Zugang?

## Entscheidung

- **Geräte hängen an App-Sitzungen, nicht an Firmen.** `push_devices` (Migration `0040_push_devices`) hat je Gerät ein
  FCM-Token, die App-Sitzung (ADR-0010) und deren Benutzer. Verwaltung über `/api/devices` (anmelden, Liste der eigenen
  Sitzung, Ereignisse/Sprache ändern, abmelden) **nur mit App-Sitzung**, nie per API-Token oder Browser-Cookie. Das Token wird
  nie ausgeliefert. Eine Sitzung hat höchstens ein Token (FCM wechselt es gelegentlich), ein Token gehört immer nur einer Zeile:
  Meldet sich dasselbe Gerät mit einem anderen Konto an, wechselt die Zeile den Besitzer; höchstens 10 Geräte je Konto.
- **Empfänger entscheidet der Versand, nicht der Auslöser** (`src/push.js`, `recipients()`): Gerät einer **aktiven** Sitzung
  (nicht widerrufen, nicht abgelaufen) **und** aktuelle Mitgliedschaft der Firma (oder Altdaten-Eigentümer) **und** Leserecht auf
  das Modul des Ereignisses (`permissions.resolve/can`) **und** das Ereignis ist am Gerät eingeschaltet. Dadurch wirken
  Rechteänderungen, entfernte Mitglieder und beendete Sitzungen sofort, ohne dass irgendwo Registrierungen nachgezogen werden
  müssen. Ein Benutzer in mehreren Firmen bekommt die Ereignisse aller seiner Firmen; `company_id` in der Nachricht sagt der App,
  welche Firma sie vor dem Öffnen wählen muss.
- **Ereignisse und ihre Module:** `payment_received` → Zahlungen, `quote_accepted` → Angebote, `invoice_overdue` → Rechnungen,
  `einvoice_received` → Ausgaben. Ausgelöst nach dem Festschreiben in `routes/payments.js` (manuell gebucht),
  `onlinePayments.js` (Online-Zahlung), `documents.acceptQuote()` (jede Annahme: Link, Portal, vor Ort), `einvoiceInbox.js` und
  täglich im Scheduler (`notifyOverdue`).
- **Die Nachricht enthält nur Ereignis, Firma und IDs** (`event`, `company_id`, `entity`, `id`) und einen allgemeinen Text
  („Zahlung eingegangen“) in der Sprache des Geräts – nie Beträge, Kundennamen oder Belegnummern. Der Sperrbildschirm und Googles
  Server sehen damit nichts Geschäftliches; die App lädt die Einzelheiten nach dem Tippen mit den Rechten des Benutzers.
- **Überfällig meldet höchstens einmal je Rechnung.** `push_sent` (Firma, Ereignis, ID) wird vor dem Versand per
  `INSERT … ON CONFLICT DO NOTHING RETURNING` beansprucht; auch parallele Läufe oder mehrere Instanzen melden eine Rechnung nur
  einmal. Eine neue überfällige Rechnung hat einen Verweis, mehrere eine Liste (`entity: invoices`). Einträge älter als 400 Tage
  räumt der Scheduler ab.
- **Ohne `BELEGBAUM_FCM_CREDENTIALS` ist Push aus** und alles ein stilles No-op – Registrierungen laufen trotzdem, damit die App
  nichts Besonderes tun muss. Der Wert ist der Service-Account als JSON-Text oder Pfad zu einer JSON-Datei; ein gesetzter, aber
  unbrauchbarer Wert erscheint als Startwarnung (`securityChecks.js`).
- **Feste Ziele, keine Zusatzbibliothek.** Zugriffs-Token über ein mit dem Service-Account signiertes JWT (RS256, `node:crypto`)
  bei `oauth2.googleapis.com`, Versand an `fcm.googleapis.com`; die Token-Adresse aus der Zugangsdatei wird **nicht** übernommen,
  Weiterleitungen folgt die Übertragung nicht. Da die Ziele fest sind, braucht es kein `netGuard`. Ein Zugriffs-Token wird bis
  kurz vor Ablauf wiederverwendet, bei 401 einmal erneuert.
- **Fehler blockieren nie das Geschäft.** `notifyAsync()` wartet nicht und fängt alles ab (nur Monitoring). FCM meldet ein
  Token als abgemeldet (404/`UNREGISTERED`, ungültiges Registrierungstoken): die Zeile wird gelöscht – aber nur, wenn das Token
  inzwischen nicht neu registriert wurde. Sonstige Fehler lassen das Gerät registriert.

## Konsequenzen

- Wer ein fremdes FCM-Token kennt, könnte es unter seinem Konto registrieren und so Ereignisse seiner eigenen Firma auf dieses
  Gerät lenken; fremde Daten erhält er dadurch nicht (Empfänger richten sich nach seinen Rechten, die Nachricht ist inhaltsleer).
  Das Token ist ein Geheimnis des Geräts und wird von der API nie ausgeliefert. Nebenwirkung: Wer ein fremdes Token registriert,
  entzieht dem eigentlichen Gerät die Nachrichten, bis dessen App es neu anmeldet.
- Die Auslöser prüfen selbst nichts: Wer ein neues Ereignis ergänzt, trägt es in `EVENTS` (`src/push.js`) mit seinem Modul ein
  und ruft `notifyAsync()` **nach** dem Festschreiben, nie innerhalb einer Transaktion.
- Das Mitglied, das ein Ereignis selbst ausgelöst hat, bekommt die Nachricht auf seinem eigenen Gerät mit. Das ist gewollt
  einfach; eine Ausnahme für den Auslöser wäre ein späterer Zusatz.
- „Beansprucht ist beansprucht“: Die Meldung „überfällig“ wird in `push_sent` vermerkt, bevor sie gesendet wird. Fällt FCM
  gerade aus, geht diese eine Meldung verloren; das ist gewollt, damit nichts täglich wiederholt wird. Der Scheduler wartet nicht
  auf FCM (Versand im Hintergrund), ein Versand bricht nach fünf Übertragungsfehlern ab und meldet einen einzigen Fehler.
- Als „aktiv“ gilt eine Sitzung wie in `appSessions`: nicht widerrufen, nicht abgelaufen, jünger als die Höchstdauer und mit
  zur Benutzerversion passender `token_version` (nach Passwortwechsel oder Restore endet sie auch für Push).
- Ein 404 von FCM löscht ein Gerät nur mit dem Fehlercode `UNREGISTERED`, nicht pauschal.
- Der Versand läuft im Prozess des Servers. Bei sehr vielen Geräten je Firma wäre eine Warteschlange nötig (Grenze heute: 200
  Geräte je Ereignis).
