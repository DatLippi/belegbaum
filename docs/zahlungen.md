# Online-Zahlungen mit Stripe und PayPal (experimentell)

Belegbaum kann Rechnungen im Kundenportal über Stripe (Karte, SEPA-Lastschrift) und PayPal bezahlen lassen. Diese
Anbindung ist **experimentell**: Sie ist mit nachgebildeten Anbieterantworten getestet, aber nicht mit echten Konten
abgenommen. Diese Anleitung beschreibt den Test mit Sandbox-Zugängen auf einer eigenen Test-Instanz.

> Nur Test-Zugangsdaten der Anbieter und erfundene Kundendaten verwenden. `BELEGBAUM_SANDBOX_ONLY=1` gesetzt lassen.

## Voraussetzungen

- Öffentliche HTTPS-Adresse (`BELEGBAUM_PUBLIC_URL`) und ein langes `BELEGBAUM_SECRET`.
- `BELEGBAUM_SANDBOX_ONLY=1`: Damit lehnt Belegbaum Stripe-Live-Schlüssel und den PayPal-Livemodus ab.
- `BELEGBAUM_GATEWAYS` muss die Anbieter nennen oder leer sein. Beta-Instanzen von `belegbaum-host` setzen
  `bank_transfer`; dort fehlen Stripe und PayPal ganz.
- Die Anbieter stellen Webhooks an `POST /api/pay/webhook/<id>/<schlüssel>` zu, ohne Anmeldung. Belegbaum prüft den
  zufälligen Schlüssel in der URL und zusätzlich die Stripe-Signatur bzw. die PayPal-Webhook-Verifikation.
- Online-Zahlungen ziehen immer den vollen offenen Betrag ein, auch wenn auf der Rechnung Skonto vereinbart ist.
- Webhook-Adressen und Anbieter-Geheimnisse sind vertraulich. Sie erscheinen nur für Eigentümer und Admins unter
  *Einstellungen → Zahlungen & Bank → Zahlungsanbieter*, nicht in Logs oder Token-Antworten. Gespeichert werden sie
  verschlüsselt.

## Stripe (Testmodus)

1. Im Stripe-Testkonto einen Secret Key `sk_test_…` anlegen.
2. In der Stripe-Testumgebung einen Webhook-Endpunkt für die unter *Zahlungsanbieter → Stripe* angezeigte Adresse
   einrichten, mit den Ereignissen `checkout.session.completed`, `checkout.session.expired`,
   `checkout.session.async_payment_succeeded` und `checkout.session.async_payment_failed`. Das Signing Secret
   (`whsec_…`) dieses Endpunkts notieren.
3. Unter *Zahlungen & Bank → Stripe* den Testmodus einschalten, Secret Key und Webhook-Secret eintragen, Karte und auf
   Wunsch SEPA-Lastschrift aktivieren, speichern. Ohne Webhook-Secret lässt sich Stripe nicht aktivieren.
4. *Verbindung prüfen* meldet „Verbunden (Testmodus)“. Eine Testrechnung an einen Portal-Kunden senden, im Portal
   *Bezahlen* wählen und die offiziellen Stripe-Testdaten verwenden. SEPA (nur EUR) wird erst mit dem asynchronen
   Webhook gebucht; bis dahin bleibt die Zahlung „in Bearbeitung“.

## PayPal (Sandbox)

1. Im PayPal-Developer-Dashboard eine Sandbox-App (Client-ID und Secret) und einen Sandbox-Webhook für die unter
   *Zahlungsanbieter → PayPal* angezeigte Adresse anlegen, mit den Ereignissen `PAYMENT.CAPTURE.COMPLETED`,
   `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.DENIED` und `PAYMENT.CAPTURE.DECLINED`.
2. Testmodus einschalten, Client-ID, Secret und **Webhook-ID** eintragen, speichern. *Verbindung prüfen* meldet
   „Verbunden (Sandbox)“.
3. Mit einem Sandbox-Käuferkonto eine Testrechnung im Portal bezahlen. Erst ein bestätigter Capture bucht die Zahlung.

## Was zu prüfen ist

- Unter *Zahlungen* steht genau **eine** Zahlung je erfolgreicher Anbieter-Transaktion; `amount_paid` und `balance` der
  Rechnung stimmen. Doppelte Zustellungen und das Zusammentreffen von Rückkehr und Webhook werden in einer Transaktion
  und idempotent behandelt.
- Fehlende oder ungültige Signaturen lösen keine Buchung aus (HTTP 400); ein falscher Schlüssel in der Webhook-Adresse
  ergibt 404.
- `GET /api/audit/verify?deep=1` meldet `ok: true`.
- Test-Schlüssel gehören nicht in Tickets, Quellcode oder Screenshots und werden nach dem Test beim Anbieter widerrufen.

## Aufbau

Jeder Anbieter ist ein Modul in `src/integrations/`; `src/onlinePayments.js` führt jeden Bezahlversuch in
`payment_attempts` und bucht bei Rückkehr oder Webhook genau einmal (ADR-0004). Einen weiteren Anbieter ergänzen:
siehe [`architektur.md`](architektur.md#neuer-zahlungsanbieter).
