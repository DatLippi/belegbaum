# ADR-0004: Online-Zahlungen als Anbieter-Plugins mit Zahlungsvorgängen

- **Status:** Angenommen
- **Datum:** 2026-09-29

## Kontext

Online-Zahlungen waren direkt in `payments.js`/`routes/portal.js` auf Stripe zugeschnitten
(Altspalten `companies.stripe_*`, Session im Kundenportal bestätigt). Weitere Anbieter
(PayPal, SEPA-Lastschrift) und asynchrone Zahlarten ließen sich damit nicht sauber ergänzen:
Es fehlte ein serverseitiger Vorgang, der eine noch nicht bestätigte Zahlung abbildet, und
Webhooks waren nicht vorgesehen.

## Entscheidung

- **Plugin-Registry** `src/integrations/`: je Anbieter ein Modul mit
  `{ id, label, methods, defaultMethods, configFields, isConfigured(cfg), createCheckout,
  confirmReturn, parseWebhook, testConnection, instructions }`. Registrierung in
  `src/integrations/index.js`.
- **Bezahlablauf** `src/onlinePayments.js`: `payment_attempts` hält den serverseitigen Kontext
  (Rechnung, Betrag, Anbieter-Referenz, Status). `payments` enthält weiterhin nur tatsächlich
  eingegangenes Geld; ausstehende SEPA-Lastschriften bleiben am Vorgang.
- **Idempotente Buchung:** Erfolg wird unter `SELECT … FOR UPDATE` genau einmal gebucht;
  der eindeutige Teilindex `uq_payments_gateway_ref` verhindert doppelte Anbieter-Transaktionen.
- **Webhooks** `POST /api/pay/webhook/:id/:key`: zufälliger Pfadschlüssel plus verpflichtende
  Signaturprüfung (Stripe HMAC, PayPal `verify-webhook-signature`). Rückkehr/Abbruch laufen
  über `GET /api/pay/return|cancel/:token`; der Status wird stets beim Anbieter abgefragt.
- **Konfiguration** `src/gatewayConfig.js` + `src/secretBox.js`: Zugangsdaten je Firma,
  AES-256-GCM verschlüsselt mit `BELEGBAUM_SECRET`; Ausgaben enthalten nur `set`-Flags,
  die Webhook-URL nur für Owner/Admin.
- **Betriebsmodus** `BELEGBAUM_SANDBOX_ONLY=1`: nur Testschlüssel/Testmodus, Webhook-Secret
  bzw. Webhook-ID beim Aktivieren Pflicht (für öffentliche Demos).

## Konsequenzen

- Neue Anbieter brauchen kein Eingreifen in Portal- oder Buchungslogik (Anleitung in `docs/architektur.md`, „Neuer Zahlungsanbieter“).
- `BELEGBAUM_SECRET` wird auch für die Verschlüsselung der Anbieter-Konfiguration verwendet:
  Ein Wechsel macht gespeicherte Zugangsdaten unlesbar (`config_error` → neu eintragen).
- Rückkehr-/Webhook-Adressen erfordern eine feste öffentliche HTTPS-URL (`BELEGBAUM_PUBLIC_URL`);
  in Produktion wird der Start bzw. die Konfiguration sonst mit 503 abgelehnt.
- Webhook-Endpunkt ist öffentlich erreichbar und deshalb auf exakte Pfadform begrenzt; die
  Instanz muss den geheimen Pfadschlüssel wie ein Geheimnis behandeln (nicht in Logs).
- Echte Anbieter-Abnahme (Sandbox) ist Voraussetzung für den Live-Betrieb; siehe
  `docs/zahlungen.md`.
