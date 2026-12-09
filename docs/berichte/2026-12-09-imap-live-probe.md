# IMAP-Abruf gegen ein echtes Postfach (2026-12-09)

Anlass: Das Update von imapflow 1.7.8 auf 2.12.2 (Dependabot-PR #7) sollte vor dem Merge mit einem echten Postfach
geprüft werden. Die Integrationstests ersetzen `ImapFlow` durch eine Attrappe und sehen das Protokoll nicht.

## Vorgehen

- Postfach: eigener Mailserver (IMAP über TLS, Port 993), ein Konto für Systemmails.
- Probe: eigener, frisch angelegter Ordner; drei Mails per IMAP `APPEND` (XRechnung als XML-Anhang, reine Textmail,
  kaputter XML-Anhang). Dann über die echte API: Postfach speichern, `POST /api/einvoice-inbox/test`, zweimal
  `POST /api/einvoice-inbox/run`. Danach Flags der Mails lesen und den Ordner löschen. Vorhandene Mails bleiben
  unberührt.
- Beides mit imapflow 1.7.8 (Stand `main`) und 2.12.2 (PR #7).

## Befund

| Stand | Verbindungstest | Abruf |
|---|---|---|
| vorher, imapflow 1.7.8 | ok | **scheitert:** 502 „Connection not available“ |
| vorher, imapflow 2.12.2 | ok | **scheitert** genauso |
| nachher, imapflow 1.7.8 | ok | 1 erfasst, 1 übersprungen, 1 Fehlschlag; zweiter Lauf 0 neu |
| nachher, imapflow 2.12.2 | ok | 1 erfasst, 1 übersprungen, 1 Fehlschlag; zweiter Lauf 0 neu |

Ursache: `checkInbox()` rief `client.download()` innerhalb der Schleife über `client.fetch()` auf. Die Bibliothek
arbeitet Befehle auf einer Verbindung nacheinander ab; der zweite `UID FETCH` während des offenen ersten bricht die
Verbindung ab (Log: `NoConnection`, `rejectedFrom: pendingRequest`, `command: UID FETCH`). Der Fehler bestand also
unabhängig vom Update.

Behebung: erst die Kopfdaten aller neuen Nachrichten einsammeln, dann die Anhänge laden (`src/einvoiceInbox.js`).
Die Attrappe in `test/integration/http-einvoice-inbox.integration.test.js` lässt `download()` jetzt scheitern,
solange `fetch()` läuft; gegen den alten Stand ist der Test rot (3 von 12), mit der Behebung grün.

Weitere Beobachtungen: Die Mails bleiben ungelesen (keine Flags gesetzt) und im Postfach. Die imapflow-2-Änderungen
(Node ≥ 20, kein `lib/` mehr im Paket) betreffen Belegbaum nicht; Typprüfung und alle Tests laufen mit 2.12.2.
