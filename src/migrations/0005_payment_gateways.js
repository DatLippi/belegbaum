'use strict';

/**
 * Zahlungsanbieter je Firma.
 *
 * - `company_gateways`: Konfiguration je Anbieter; `config` ist mit AES-256-GCM verschlüsselt
 *   (`src/secretBox.js`), `webhook_key` macht die Webhook-URL unerratbar.
 * - `payment_attempts`: serverseitiger Kontext eines Bezahlvorgangs (Rechnung, Betrag, Anbieter-
 *   Referenz, Status). Ausstehende SEPA-Lastschriften bleiben hier, bis der Anbieter sie bestätigt –
 *   `payments` enthält weiterhin nur tatsächlich eingegangenes Geld.
 * - `payments.gateway` + eindeutiger Teilindex: dieselbe Anbieter-Transaktion wird nie doppelt gebucht.
 */
module.exports = {
  id: '0005_payment_gateways',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS company_gateways (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        gateway TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT true,
        test_mode BOOLEAN NOT NULL DEFAULT false,
        config TEXT NOT NULL DEFAULT '',
        methods JSONB NOT NULL DEFAULT '[]',
        min_amount NUMERIC(14,2),
        max_amount NUMERIC(14,2),
        sort_order INTEGER NOT NULL DEFAULT 0,
        webhook_key TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        updated_at TIMESTAMP NOT NULL DEFAULT now(),
        UNIQUE (company_id, gateway)
      );

      CREATE TABLE IF NOT EXISTS payment_attempts (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
        invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
        gateway TEXT NOT NULL,
        method TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        provider_ref TEXT NOT NULL DEFAULT '',
        amount NUMERIC(14,2) NOT NULL,
        currency TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        failure_reason TEXT NOT NULL DEFAULT '',
        payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        updated_at TIMESTAMP NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_payment_attempts_ref ON payment_attempts (company_id, gateway, provider_ref);
      CREATE INDEX IF NOT EXISTS idx_payment_attempts_invoice ON payment_attempts (invoice_id, status);

      ALTER TABLE payments ADD COLUMN IF NOT EXISTS gateway TEXT NOT NULL DEFAULT '';
      CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_gateway_ref
        ON payments (company_id, gateway, transaction_reference) WHERE gateway <> '';
    `);
  },
};
